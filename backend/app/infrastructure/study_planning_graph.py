import logging
import time
from datetime import datetime, timedelta, timezone
from typing import Any, TypedDict
from uuid import UUID

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel, Field

from app.domain.exceptions import ExternalServiceError
from app.domain.planning_rules import (
    PlanningActivity,
    StudyBlock,
    StudyWindow,
    allocate_study_time,
    study_day,
    validate_study_plan,
)
from app.infrastructure.chat_model import build_chat_model
from app.infrastructure.config import LLMConfig

logger = logging.getLogger(__name__)
PLANNER_AI_BUDGET_SECONDS = 40
MAX_ACTIVITIES_PER_BATCH = 30


def _distribution_score(blocks: list[StudyBlock]) -> tuple[float, float]:
    """Prefer more assigned time, then a lower concentration across days."""
    daily: dict[object, float] = {}
    total = 0.0
    for block in blocks:
        minutes = (block.window.end - block.window.start).total_seconds() / 60
        day = study_day(block.window.start)
        daily[day] = daily.get(day, 0) + minutes
        total += minutes
    return total, -sum(value * value for value in daily.values())

_PLANNER_SYSTEM_PROMPT = (
    "Eres un subagente planificador académico experto. "
    "Tu tarea es asignar bloques de estudio concretos para las actividades aprobadas "
    "dentro de los intervalos de disponibilidad y el horizonte proporcionados. "
    "Reglas estrictas:\n"
    "1. Usa exclusivamente los activity_id exactos proporcionados.\n"
    "2. Cada bloque debe estar completamente contenido dentro de uno de los intervalos de disponibilidad "
    "y dentro del horizonte de planificación.\n"
    "3. El fin de cada bloque (end_at) debe ser anterior o igual al vencimiento (due_at) de la actividad.\n"
    "4. Los bloques no pueden solaparse entre sí.\n"
    "5. La suma de minutos asignados a cada actividad no debe superar su estimated_minutes.\n"
    "6. Todas las fechas deben estar en formato ISO-8601 con zona horaria explícita.\n"
    "7. Prioriza entregas próximas; reparte el estudio en sesiones cortas y días distintos, "
    "según el tipo y esfuerzo de cada actividad, y alterna cursos cuando sea posible. "
    "Evita saturar un día, pero aprovecha la disponibilidad si la fecha está próxima. "
    "No inventes etapas ni tareas."
)


class ProposedBlockSchema(BaseModel):
    """Structured LLM output for a proposed study block."""

    activity_id: str = Field(description="UUID exacto de la actividad académica.")
    start_at: str = Field(description="Inicio del bloque en formato ISO-8601 con zona horaria.")
    end_at: str = Field(description="Fin del bloque en formato ISO-8601 con zona horaria.")


class StudyPlanOutput(BaseModel):
    """Structured LLM output returned by the Groq Planner subagent."""

    summary: str = Field(
        description="Resumen breve en español de la estrategia de planificación aplicada."
    )
    blocks: list[ProposedBlockSchema] = Field(default_factory=list)


class PlanningGraphState(TypedDict):
    """State passed across LangGraph nodes during study planning."""

    activities: list[PlanningActivity]
    availability: list[StudyWindow]
    horizon: StudyWindow
    proposed_blocks: list[StudyBlock]
    accepted_blocks: list[StudyBlock]
    pending: dict[UUID, str]
    planner_summary: str | None


class StudyPlanningPipeline:
    """LangGraph workflow orchestrating Groq structured planning and deterministic validation."""

    def __init__(
        self, groq_api_key: str, model_name: str, provider: str = "groq",
        fallback: LLMConfig | None = None,
    ) -> None:
        self._model_name = model_name
        llm = build_chat_model(
            provider,
            groq_api_key,
            model_name,
            temperature=0.0,
            timeout=15,
            max_retries=0,
        )
        self._structured_llm = llm.with_structured_output(
            StudyPlanOutput, method="json_schema"
        )
        self._fallback_llm = None
        if provider == "groq" and fallback is not None:
            self._fallback_llm = build_chat_model(
                fallback.provider, fallback.api_key, fallback.model,
                temperature=0.0, timeout=15, max_retries=0,
            ).with_structured_output(StudyPlanOutput, method="json_schema")
        self._graph = self._build_graph()

    def _build_graph(self) -> Any:
        builder = StateGraph(PlanningGraphState)
        builder.add_node("propose_schedule", self._propose_schedule)
        builder.add_node("validate_rules", self._validate_rules)

        builder.add_edge(START, "propose_schedule")
        builder.add_edge("propose_schedule", "validate_rules")
        builder.add_edge("validate_rules", END)
        return builder.compile()

    def _propose_schedule(self, state: PlanningGraphState) -> dict[str, Any]:
        activities = state["activities"]
        availability = state["availability"]
        horizon = state["horizon"]

        if not activities or not availability:
            return {
                "proposed_blocks": [],
                "planner_summary": (
                    "No hay actividades aprobadas/editadas elegibles o no hay intervalos de disponibilidad."
                ),
            }

        availability_lines = [
            f"- {slot.start.isoformat()} -> {slot.end.isoformat()}"
            for slot in availability
        ]
        activity_lines = []
        for act in activities:
            activity_lines.append(
                f"- activity_id={act.activity_id} | "
                f"title={act.title} | type={act.activity_type} | course={act.course_code} | "
                f"due_at={act.due_at.isoformat()} | estimated_minutes={act.estimated_minutes}"
            )

        user_prompt = (
            f"Horizonte de planificación: {horizon.start.isoformat()} -> {horizon.end.isoformat()}\n\n"
            f"Intervalos de disponibilidad:\n" + "\n".join(availability_lines) + "\n\n"
            f"Actividades a planificar:\n" + "\n".join(activity_lines)
        )

        messages = [SystemMessage(content=_PLANNER_SYSTEM_PROMPT), HumanMessage(content=user_prompt)]
        try:
            result = self._structured_llm.invoke(messages)
        except Exception as exc:
            if self._fallback_llm is None:
                raise ExternalServiceError("Error al invocar el subagente planificador.") from exc
            logger.warning(
                "Planning provider failed (%s, HTTP status=%s); trying OpenAI fallback",
                type(exc).__name__, getattr(exc, "status_code", None),
            )
            try:
                result = self._fallback_llm.invoke(messages)
            except Exception as fallback_exc:
                logger.warning("OpenAI planning fallback failed (%s)", type(fallback_exc).__name__)
                raise ExternalServiceError("No se pudo generar el cronograma con los proveedores disponibles.") from fallback_exc

        proposed_blocks: list[StudyBlock] = []
        if isinstance(result, StudyPlanOutput):
            for item in result.blocks:
                try:
                    activity_id = UUID(item.activity_id.strip())
                    start_dt = datetime.fromisoformat(item.start_at.strip())
                    end_dt = datetime.fromisoformat(item.end_at.strip())
                    window = StudyWindow(start=start_dt, end=end_dt)
                    proposed_blocks.append(
                        StudyBlock(activity_id=activity_id, window=window)
                    )
                except ValueError:
                    continue
            summary = result.summary.strip() or None
        else:
            summary = None

        return {
            "proposed_blocks": proposed_blocks,
            "planner_summary": summary,
        }

    @staticmethod
    def _validate_rules(state: PlanningGraphState) -> dict[str, Any]:
        accepted_blocks, pending = validate_study_plan(
            activities=state["activities"],
            availability=state["availability"],
            horizon=state["horizon"],
            proposed_blocks=state.get("proposed_blocks", []),
        )
        if pending:
            fallback_blocks, fallback_pending = allocate_study_time(
                state["activities"], state["availability"], state["horizon"]
            )
            if _distribution_score(fallback_blocks) > _distribution_score(accepted_blocks):
                return {
                    "accepted_blocks": fallback_blocks,
                    "pending": fallback_pending,
                    "planner_summary": "Se distribuyeron los bloques disponibles por fecha de evaluación.",
                }
        return {
            "accepted_blocks": accepted_blocks,
            "pending": pending,
        }

    def run(
        self,
        *,
        activities: list[PlanningActivity],
        availability: list[StudyWindow],
        horizon: StudyWindow,
    ) -> dict[str, Any]:
        """Plan in bounded weekly batches, retaining remaining minutes between batches."""
        weeks: dict[datetime, list[StudyWindow]] = {}
        for slot in availability:
            cursor, end = max(slot.start, horizon.start), min(slot.end, horizon.end)
            while cursor < end:
                utc_cursor = cursor.astimezone(timezone.utc)
                monday = (utc_cursor - timedelta(days=utc_cursor.weekday())).replace(
                    hour=0, minute=0, second=0, microsecond=0
                )
                boundary = monday + timedelta(days=7)
                segment_end = min(end, boundary)
                weeks.setdefault(monday, []).append(StudyWindow(cursor, segment_end))
                cursor = segment_end

        remaining = {activity.activity_id: activity.estimated_minutes for activity in activities}
        reference_blocks, _ = allocate_study_time(activities, availability, horizon)
        all_blocks: list[StudyBlock] = []
        local_used = False
        ai_available = True
        started = time.monotonic()
        for week, slots in sorted(weeks.items()):
            week_end = week + timedelta(days=7)
            weekly_minutes: dict[UUID, float] = {}
            for block in reference_blocks:
                start = max(block.window.start, week)
                end = min(block.window.end, week_end)
                if start < end:
                    weekly_minutes[block.activity_id] = weekly_minutes.get(block.activity_id, 0) + (end - start).total_seconds() / 60
            candidates = [
                PlanningActivity(item.activity_id, item.due_at, min(remaining[item.activity_id], int(weekly_minutes[item.activity_id])),
                                 item.title, item.activity_type, item.course_code)
                for item in sorted(activities, key=lambda item: (item.due_at, str(item.activity_id)))
                if remaining[item.activity_id] > 0 and weekly_minutes.get(item.activity_id, 0) >= 1
            ]
            if not candidates:
                continue
            weekly_horizon = StudyWindow(max(horizon.start, week), min(horizon.end, week + timedelta(days=7)))
            batch = candidates[:MAX_ACTIVITIES_PER_BATCH]
            blocks: list[StudyBlock] = []
            if ai_available and time.monotonic() - started < PLANNER_AI_BUDGET_SECONDS:
                try:
                    state: PlanningGraphState = {
                        "activities": batch, "availability": slots, "horizon": weekly_horizon,
                        "proposed_blocks": [], "accepted_blocks": [], "pending": {}, "planner_summary": None,
                    }
                    blocks = self._graph.invoke(state).get("accepted_blocks", [])
                except ExternalServiceError:
                    logger.warning("Planning providers unavailable; using local allocation for remaining weeks")
                    ai_available = False

            # Compare against a complete local allocation, including activities beyond the AI batch.
            local_blocks, _ = allocate_study_time(candidates, slots, weekly_horizon)
            if _distribution_score(local_blocks) > _distribution_score(blocks):
                blocks = local_blocks
                local_used = True
            all_blocks.extend(blocks)
            for block in blocks:
                remaining[block.activity_id] -= (block.window.end - block.window.start).total_seconds() / 60
            if not any(value > 0 for value in remaining.values()):
                break

        accepted, pending = validate_study_plan(activities, availability, horizon, all_blocks)
        return {
            "accepted_blocks": accepted,
            "pending": pending,
            "planner_summary": (
                "Se utilizó distribución local para completar parte del cronograma."
                if local_used else "Cronograma distribuido por semanas."
            ),
            "model_name": self._model_name,
        }
