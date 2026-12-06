import logging
import time
from datetime import datetime
from typing import Any, Protocol
from uuid import UUID

from app.application.error_sanitizer import sanitize_execution_error
from app.application.principal import Principal
from app.domain.exceptions import (
    CourseNotFoundError,
    PlanNotFoundError,
    ValidationError,
)
from app.domain.models import AvailabilityWindow, PlanningExecution, StudyPlan
from app.domain.planning_rules import PlanningActivity, StudyWindow, remaining_study_windows
from app.domain.ports import CourseRepository, PlanningRepository

logger = logging.getLogger(__name__)


def _validate_availability(intervals: list[tuple[datetime, datetime]]) -> list[StudyWindow]:
    try:
        return [StudyWindow(start=start, end=end) for start, end in intervals]
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


class StudyPlannerPipeline(Protocol):
    def run(
        self,
        *,
        activities: list[PlanningActivity],
        availability: list[StudyWindow],
        horizon: StudyWindow,
    ) -> dict[str, Any]: ...


class PlanningService:
    """Application service for availability windows, async planning runs, and study plans."""

    def __init__(
        self,
        planning_repository: PlanningRepository,
        course_repository: CourseRepository,
        pipeline: StudyPlannerPipeline,
        model_name: str,
        principal: Principal | None = None,
    ) -> None:
        self._planning_repository = planning_repository
        self._course_repository = course_repository
        self._pipeline = pipeline
        self._model_name = model_name
        self._principal = principal

    def replace_availability(
        self,
        owner_id: UUID,
        intervals: list[tuple[datetime, datetime]],
    ) -> list[AvailabilityWindow]:
        """Validate timezone-aware intervals and replace owner's availability."""
        return self._planning_repository.replace_availability_for_owner(
            owner_id=owner_id,
            windows=_validate_availability(intervals),
        )

    def update_availability(
        self, owner_id: UUID, remove_id: UUID | None, intervals: list[tuple[datetime, datetime]]
    ) -> list[AvailabilityWindow]:
        return self._planning_repository.update_availability_for_owner(
            owner_id, remove_id, _validate_availability(intervals)
        )

    def list_availability(self, owner_id: UUID) -> list[AvailabilityWindow]:
        """Return all saved availability windows for owner_id."""
        return self._planning_repository.list_availability_for_owner(owner_id)

    def remove_availability(self, owner_id: UUID, ids: list[UUID]) -> list[AvailabilityWindow]:
        if not ids or len(ids) != len(set(ids)):
            raise ValidationError("Selecciona horarios distintos para quitar.")
        return self._planning_repository.remove_availability_for_owner(owner_id, ids)

    def start_planning_run(
        self,
        owner_id: UUID,
        course_id: UUID | None,
        horizon_start: datetime,
        horizon_end: datetime,
    ) -> PlanningExecution:
        """Validate course ownership and horizon, then enqueue a pending planning execution."""
        course = self._course_repository.get_by_id_for_owner(course_id, owner_id)
        if course is None:
            raise CourseNotFoundError("Curso no encontrado.")

        try:
            horizon = StudyWindow(start=horizon_start, end=horizon_end)
        except ValueError as exc:
            raise ValidationError(str(exc)) from exc

        saved_windows = [
            StudyWindow(start=row.start_at, end=row.end_at)
            for row in self._planning_repository.list_availability_for_owner(owner_id)
        ]
        if not self._has_availability_in_horizon(saved_windows, horizon):
            raise ValidationError(
                "Registra al menos un horario de disponibilidad dentro del período elegido antes de generar el cronograma."
            )

        return self._planning_repository.create_planning_execution(
            owner_id=owner_id,
            course_id=course.id,
            horizon_start=horizon.start,
            horizon_end=horizon.end,
            model_name=self._model_name,
        )

    def run_planning_job(
        self,
        execution_id: UUID,
        owner_id: UUID,
        course_id: UUID,
        horizon_start: datetime,
        horizon_end: datetime,
        worker_id: str | None = None,
        is_global: bool = False,
    ) -> None:
        """Durable worker job that runs LangGraph + Groq planner and persists blocks/pending."""
        job_start = time.monotonic()
        stage_timings: dict[str, float] = {}

        def _record_stage(stage: str) -> None:
            self._planning_repository.update_planning_stage(
                execution_id=execution_id,
                owner_id=owner_id,
                stage=stage,
                stage_timings=stage_timings,
                worker_id=worker_id,
            )

        try:
            if worker_id is None:
                self._planning_repository.mark_planning_execution_running(
                    execution_id, owner_id
                )

            t0 = time.monotonic()
            _record_stage("load_inputs")
            course = None if is_global else self._course_repository.get_by_id_for_owner(course_id, owner_id)
            if not is_global and course is None:
                raise CourseNotFoundError("Curso no encontrado.")

            horizon = StudyWindow(start=horizon_start, end=horizon_end)
            availability_rows = self._planning_repository.list_availability_for_owner(
                owner_id
            )
            availability_windows = [
                StudyWindow(start=row.start_at, end=row.end_at)
                for row in availability_rows
            ]
            if not self._has_availability_in_horizon(availability_windows, horizon):
                raise ValidationError(
                    "Ya no hay horarios de disponibilidad dentro del período elegido. Actualiza tu disponibilidad y vuelve a generar el cronograma."
                )

            if is_global:
                eligible_activities = self._planning_repository.list_global_activities(owner_id, horizon.start)
            else:
                eligible_activities = self._planning_repository.list_plannable_activities_for_owner(
                    owner_id=owner_id,
                    course_id=course.id,
                    horizon_start=horizon.start,
                )
            eligible_ids = {activity.id for activity in eligible_activities}
            completed_minutes: dict[UUID, int] = {}
            completed_windows: list[StudyWindow] = []
            if eligible_ids:
                completed_blocks = (
                    self._planning_repository.list_all_completed_blocks(owner_id)
                    if is_global else self._planning_repository.list_completed_blocks(owner_id, course_id)
                )
                for block in completed_blocks:
                    if block.activity_id in eligible_ids:
                        completed_minutes[block.activity_id] = (
                            completed_minutes.get(block.activity_id, 0) + block.duration_minutes
                        )
                        completed_windows.append(StudyWindow(start=block.start_at, end=block.end_at))
            exam_windows = list(self._planning_repository.list_exam_windows_for_owner(owner_id))
            availability_windows = remaining_study_windows(availability_windows, horizon, completed_windows + exam_windows)
            stage_timings["load_inputs_ms"] = round((time.monotonic() - t0) * 1000, 2)

            planning_activities: list[PlanningActivity] = []
            activities_snapshot: list[dict[str, Any]] = []

            for act in eligible_activities:
                if act.due_at is None or act.estimated_minutes is None:
                    continue
                remaining = act.estimated_minutes - completed_minutes.get(act.id, 0)
                if remaining > 0:
                    planning_activities.append(
                        PlanningActivity(
                            activity_id=act.id,
                            due_at=act.due_at,
                            estimated_minutes=remaining,
                            title=act.title,
                            activity_type=getattr(act, "activity_type", "other"),
                            course_code=getattr(act, "course_code", None) or "",
                        )
                    )
                activities_snapshot.append(
                    {
                        "id": str(act.id),
                        "course_id": str(act.course_id),
                        "course_code": getattr(act, "course_code", None),
                        "course_name": getattr(act, "course_name", None),
                        "title": act.title,
                        "review_status": act.review_status,
                        "estimated_minutes": act.estimated_minutes,
                        "due_at": act.due_at.isoformat(),
                        "exam_end_at": act.exam_end_at.isoformat() if getattr(act, "exam_end_at", None) else None,
                    }
                )

            availability_snapshot = [
                {
                    "start_at": slot.start.isoformat(),
                    "end_at": slot.end.isoformat(),
                }
                for slot in availability_windows
            ]

            t0 = time.monotonic()
            if self._principal is not None:
                _record_stage("principal_delegate")
                delegation_start = time.monotonic()
                try:
                    self._principal.delegate("planificador")
                finally:
                    stage_timings["principal_delegate_ms"] = round(
                        (time.monotonic() - delegation_start) * 1000, 2
                    )
            _record_stage("plan_schedule")
            result = self._pipeline.run(
                activities=planning_activities,
                availability=availability_windows,
                horizon=horizon,
            )
            stage_timings["plan_schedule_ms"] = round((time.monotonic() - t0) * 1000, 2)

            accepted_blocks = result["accepted_blocks"]
            pending_map = result["pending"]
            planner_summary = result.get("planner_summary")

            t0 = time.monotonic()
            _record_stage("persist_plan")
            create_plan = self._planning_repository.create_global_study_plan if is_global else self._planning_repository.create_study_plan
            plan = create_plan(
                owner_id=owner_id,
                course_id=None if is_global else course.id,
                execution_id=execution_id,
                horizon=horizon,
                model_name=self._model_name,
                planner_summary=planner_summary,
                availability_snapshot=availability_snapshot,
                activities_snapshot=activities_snapshot,
                blocks=accepted_blocks,
                pending=pending_map,
            )
            stage_timings["persist_plan_ms"] = round((time.monotonic() - t0) * 1000, 2)
            stage_timings["total_ms"] = round((time.monotonic() - job_start) * 1000, 2)

            self._planning_repository.mark_planning_execution_completed(
                execution_id=execution_id,
                owner_id=owner_id,
                plan_id=plan.id,
                activities_count=len(planning_activities),
                blocks_count=len(accepted_blocks),
                pending_count=len(pending_map),
                stage_timings=stage_timings,
                worker_id=worker_id,
            )
        except Exception as exc:
            logger.error(
                "Planning job %s failed (%s)", execution_id, type(exc).__name__
            )
            stage_timings["total_ms"] = round((time.monotonic() - job_start) * 1000, 2)
            self._planning_repository.mark_planning_execution_failed(
                execution_id=execution_id,
                owner_id=owner_id,
                error_message=sanitize_execution_error(exc),
                stage_timings=stage_timings,
                worker_id=worker_id,
            )

    def get_execution_if_exists(
        self, execution_id: UUID, owner_id: UUID
    ) -> PlanningExecution | None:
        """Return a planning execution for owner_id if it exists."""
        return self._planning_repository.get_planning_execution_for_owner(
            execution_id=execution_id,
            owner_id=owner_id,
        )

    def get_plan(
        self, plan_id: UUID, owner_id: UUID, course_id: UUID | None = None
    ) -> StudyPlan:
        """Return a persisted study plan for owner_id (optionally scoped by course_id) or raise 404."""
        if course_id is not None:
            course = self._course_repository.get_by_id_for_owner(course_id, owner_id)
            if course is None:
                raise CourseNotFoundError("Curso no encontrado.")

        plan = self._planning_repository.get_study_plan_for_owner(
            plan_id=plan_id,
            owner_id=owner_id,
            course_id=course_id,
        )
        if plan is None:
            raise PlanNotFoundError("Plan de estudio no encontrado.")
        return plan

    def get_latest_plan(self, course_id: UUID, owner_id: UUID) -> StudyPlan | None:
        if self._course_repository.get_by_id_for_owner(course_id, owner_id) is None:
            raise CourseNotFoundError("Curso no encontrado.")
        return self._planning_repository.get_study_plan_for_owner(
            plan_id=None, owner_id=owner_id, course_id=course_id
        )

    def start_global_planning_run(self, owner_id: UUID, horizon_start: datetime, horizon_end: datetime) -> PlanningExecution:
        try:
            horizon = StudyWindow(start=horizon_start, end=horizon_end)
        except ValueError as exc:
            raise ValidationError(str(exc)) from exc
        windows = [StudyWindow(row.start_at, row.end_at)
                   for row in self._planning_repository.list_availability_for_owner(owner_id)]
        if not self._has_availability_in_horizon(windows, horizon):
            raise ValidationError("Registra al menos un horario de disponibilidad dentro del período elegido antes de generar el cronograma.")
        return self._planning_repository.create_global_planning_execution(
            owner_id, horizon.start, horizon.end, self._model_name
        )

    def get_latest_global_plan(self, owner_id: UUID) -> StudyPlan | None:
        return self._planning_repository.get_latest_global_plan(owner_id)

    @staticmethod
    def _has_availability_in_horizon(
        windows: list[StudyWindow], horizon: StudyWindow
    ) -> bool:
        return any(
            window.start < horizon.end and window.end > horizon.start
            for window in windows
        )

    def set_block_completion(
        self, owner_id: UUID, plan_id: UUID, block_id: UUID, completed: bool
    ) -> StudyPlan:
        self._planning_repository.set_block_completion(owner_id, plan_id, block_id, completed)
        return self.get_plan(plan_id, owner_id)
