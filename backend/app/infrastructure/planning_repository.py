import json
from dataclasses import replace
from datetime import datetime
from typing import Any
from uuid import UUID

import psycopg

from app.domain.exceptions import ExternalServiceError, PlanNotFoundError, ValidationError
from app.domain.models import (
    AvailabilityWindow,
    ExtractedActivity,
    PlanBlock,
    PlanPendingActivity,
    PlannedActivity,
    PlanningExecution,
    StudyPlan,
)
from app.domain.planning_rules import StudyBlock, StudyWindow
from app.infrastructure.db import get_db_connection
from app.infrastructure.extraction_repository import PostgresExtractionRepository
from app.infrastructure.syllabus_course_lock import (
    CURRENT_SYLLABUS_RESULTS,
    latest_active_extraction,
    require_course,
)
from app.infrastructure.agent_job_quota import consume_agent_job

_AVAILABILITY_COLUMNS = (
    "id, owner_id, start_at, end_at, created_at, updated_at"
)
_AVAILABILITY_FOR_OWNER = f"""
    SELECT {_AVAILABILITY_COLUMNS}
    FROM public.availability_windows
    WHERE owner_id = %s
    ORDER BY start_at, id
"""
_LOCK_AVAILABILITY = "SELECT pg_advisory_xact_lock(hashtextextended(%s, 371002))"
_LOCK_PLANNING_OWNER = "SELECT pg_advisory_xact_lock(hashtextextended(%s, 371003))"

_PLANNING_EXECUTION_COLUMNS = (
    "id, owner_id, course_id, is_global, status, model_name, horizon_start, horizon_end, plan_id, "
    "activities_count, blocks_count, pending_count, error_message, "
    "worker_id, lease_expires_at, attempt_count, stage, stage_timings, "
    "started_at, completed_at, created_at, updated_at"
)

_ACTIVITY_COLUMNS = (
    "id, owner_id, course_id, document_id, execution_id, title, activity_type, "
    "due_date, due_time, extracted_end_time, exam_end_at, weight_percentage, description, estimated_minutes, due_at, "
    "source_page, evidence_quote, evidence_valid, confidence, review_status, "
    "review_notes, reviewed_at, created_at, updated_at"
)

_COMPLETED_BLOCKS = """
    SELECT b.id, b.owner_id, b.plan_id, b.activity_id, a.title AS activity_title,
           b.start_at, b.end_at, b.duration_minutes, b.created_at, b.completed_at
    FROM public.study_plans p
    JOIN public.planning_executions e ON e.id = p.execution_id AND e.owner_id = p.owner_id
    JOIN public.study_blocks b ON b.plan_id = p.id AND b.owner_id = p.owner_id
    JOIN public.activities a ON a.id = b.activity_id AND a.owner_id = p.owner_id
                            AND a.course_id = p.course_id
    WHERE p.owner_id = %s AND p.course_id = %s AND e.status = 'completed'
      AND b.completed_at IS NOT NULL
    ORDER BY b.start_at, b.id
"""


class PostgresPlanningRepository:
    """Psycopg repository for owner-scoped availability, planning runs, and study plans."""

    def __init__(self, database_url: str) -> None:
        self._database_url = database_url

    @staticmethod
    def _row_to_availability(row: dict[str, Any]) -> AvailabilityWindow:
        return AvailabilityWindow(
            id=row["id"],
            owner_id=row["owner_id"],
            start_at=row["start_at"],
            end_at=row["end_at"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    @staticmethod
    def _row_to_execution(row: dict[str, Any]) -> PlanningExecution:
        raw_timings = row.get("stage_timings")
        return PlanningExecution(
            id=row["id"],
            owner_id=row["owner_id"],
            course_id=row.get("course_id"),
            is_global=row.get("is_global", False),
            status=row["status"],
            model_name=row["model_name"],
            horizon_start=row["horizon_start"],
            horizon_end=row["horizon_end"],
            plan_id=row["plan_id"],
            activities_count=row["activities_count"],
            blocks_count=row["blocks_count"],
            pending_count=row["pending_count"],
            error_message=row["error_message"],
            started_at=row["started_at"],
            completed_at=row["completed_at"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            worker_id=row.get("worker_id"),
            lease_expires_at=row.get("lease_expires_at"),
            attempt_count=row.get("attempt_count", 0) or 0,
            stage=row.get("stage"),
            stage_timings=raw_timings if isinstance(raw_timings, dict) else {},
        )

    @staticmethod
    def _row_to_block(row: dict[str, Any]) -> PlanBlock:
        return PlanBlock(
            id=row["id"],
            owner_id=row["owner_id"],
            plan_id=row["plan_id"],
            activity_id=row["activity_id"],
            activity_title=row.get("activity_title"),
            start_at=row["start_at"],
            end_at=row["end_at"],
            duration_minutes=row["duration_minutes"],
            created_at=row["created_at"],
            completed_at=row["completed_at"],
            course_code=row.get("course_code"),
            course_name=row.get("course_name"),
        )

    @staticmethod
    def _row_to_pending(row: dict[str, Any]) -> PlanPendingActivity:
        return PlanPendingActivity(
            id=row["id"],
            owner_id=row["owner_id"],
            plan_id=row["plan_id"],
            activity_id=row["activity_id"],
            activity_title=row.get("activity_title"),
            reason=row["reason"],
            created_at=row["created_at"],
            course_code=row.get("course_code"),
            course_name=row.get("course_name"),
        )

    def replace_availability_for_owner(
        self, owner_id: UUID, windows: list[StudyWindow]
    ) -> list[AvailabilityWindow]:
        """Atomically replace all availability windows for owner_id."""
        sorted_windows = sorted(windows, key=lambda w: w.start)
        saved: list[AvailabilityWindow] = []
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    cur.execute(_LOCK_AVAILABILITY, (str(owner_id),))
                    cur.execute(
                        "DELETE FROM public.availability_windows WHERE owner_id = %s",
                        (owner_id,),
                    )
                    for window in sorted_windows:
                        cur.execute(
                            f"""
                            INSERT INTO public.availability_windows (
                                owner_id,
                                start_at,
                                end_at
                            )
                            VALUES (%s, %s, %s)
                            RETURNING {_AVAILABILITY_COLUMNS}
                            """,
                            (owner_id, window.start, window.end),
                        )
                        row = cur.fetchone()
                        if row is not None:
                            saved.append(self._row_to_availability(row))
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al guardar la disponibilidad en la base de datos."
            ) from exc
        return saved

    def update_availability_for_owner(
        self, owner_id: UUID, remove_id: UUID | None, windows: list[StudyWindow]
    ) -> list[AvailabilityWindow]:
        try:
            with get_db_connection(self._database_url) as conn, conn.cursor() as cur:
                cur.execute(_LOCK_AVAILABILITY, (str(owner_id),))
                if remove_id is not None:
                    cur.execute(
                        "DELETE FROM public.availability_windows WHERE owner_id = %s AND id = %s",
                        (owner_id, remove_id),
                    )
                    if cur.rowcount != 1:
                        raise ValidationError("Ese horario cambió en otra sesión. Actualiza tu disponibilidad.")
                cur.execute(_AVAILABILITY_FOR_OWNER, (owner_id,))
                existing = [StudyWindow(start=row["start_at"], end=row["end_at"]) for row in cur.fetchall()]
                for window in windows:
                    if any(window.start < other.end and other.start < window.end for other in existing):
                        raise ValidationError("Un horario se cruza con otro guardado. Revisa las fechas y horas.")
                    existing.append(window)
                if windows:
                    cur.execute(
                        """
                        INSERT INTO public.availability_windows (owner_id, start_at, end_at)
                        SELECT %s, start_at, end_at
                        FROM unnest(%s::timestamptz[], %s::timestamptz[]) AS slots(start_at, end_at)
                        """,
                        (owner_id, [window.start for window in windows], [window.end for window in windows]),
                    )
                cur.execute(_AVAILABILITY_FOR_OWNER, (owner_id,))
                return [self._row_to_availability(row) for row in cur.fetchall()]
        except psycopg.Error as exc:
            raise ExternalServiceError("No se pudieron guardar tus horarios.") from exc

    def remove_availability_for_owner(self, owner_id: UUID, ids: list[UUID]) -> list[AvailabilityWindow]:
        try:
            with get_db_connection(self._database_url) as conn, conn.cursor() as cur:
                cur.execute(_LOCK_AVAILABILITY, (str(owner_id),))
                cur.execute(
                    "DELETE FROM public.availability_windows WHERE owner_id = %s AND id = ANY(%s::uuid[])",
                    (owner_id, ids),
                )
                if cur.rowcount != len(ids):
                    raise ValidationError("Algún horario ya cambió. Actualiza la disponibilidad y vuelve a seleccionar; no se quitó ninguno.")
                cur.execute(_AVAILABILITY_FOR_OWNER, (owner_id,))
                return [self._row_to_availability(row) for row in cur.fetchall()]
        except psycopg.Error as exc:
            raise ExternalServiceError("No se pudieron quitar los horarios.") from exc

    def list_availability_for_owner(
        self, owner_id: UUID
    ) -> list[AvailabilityWindow]:
        """List all study availability windows for owner_id ordered by start_at."""
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    cur.execute(_AVAILABILITY_FOR_OWNER, (owner_id,))
                    rows = cur.fetchall()
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al consultar la disponibilidad en la base de datos."
            ) from exc
        return [self._row_to_availability(row) for row in rows]

    def list_completed_blocks(self, owner_id: UUID, course_id: UUID) -> list[PlanBlock]:
        try:
            with get_db_connection(self._database_url) as conn, conn.cursor() as cur:
                cur.execute(_COMPLETED_BLOCKS, (owner_id, course_id))
                return [self._row_to_block(row) for row in cur.fetchall()]
        except psycopg.Error as exc:
            raise ExternalServiceError("No se pudo consultar tu progreso.") from exc

    def list_all_completed_blocks(self, owner_id: UUID) -> list[PlanBlock]:
        query = """
            SELECT b.id, b.owner_id, b.plan_id, b.activity_id, a.title AS activity_title,
                   b.start_at, b.end_at, b.duration_minutes, b.created_at, b.completed_at,
                   c.code AS course_code, c.name AS course_name
            FROM public.study_blocks b
            JOIN public.study_plans p ON p.id = b.plan_id AND p.owner_id = b.owner_id
            JOIN public.planning_executions e ON e.id = p.execution_id AND e.owner_id = p.owner_id
            JOIN public.activities a ON a.id = b.activity_id AND a.owner_id = b.owner_id
            JOIN public.courses c ON c.id = a.course_id AND c.owner_id = a.owner_id
            WHERE b.owner_id = %s AND e.status = 'completed' AND b.completed_at IS NOT NULL
              AND (p.is_global OR p.course_id = a.course_id)
            ORDER BY b.start_at, b.id
        """
        try:
            with get_db_connection(self._database_url) as conn, conn.cursor() as cur:
                cur.execute(query, (owner_id,))
                return [self._row_to_block(row) for row in cur.fetchall()]
        except psycopg.Error as exc:
            raise ExternalServiceError("No se pudo consultar tu progreso.") from exc

    def list_exam_windows_for_owner(self, owner_id: UUID) -> list[StudyWindow]:
        query = f"""
            SELECT a.due_at, a.exam_end_at FROM public.activities a
            WHERE a.owner_id = %s AND {CURRENT_SYLLABUS_RESULTS}
              AND a.review_status IN ('approved', 'edited') AND a.activity_type = 'exam'
              AND a.due_at IS NOT NULL AND a.exam_end_at > a.due_at
        """
        try:
            with get_db_connection(self._database_url) as conn, conn.cursor() as cur:
                cur.execute(query, (owner_id,))
                return [StudyWindow(row["due_at"], row["exam_end_at"]) for row in cur.fetchall()]
        except psycopg.Error as exc:
            raise ExternalServiceError("No se pudieron consultar los horarios de exámenes.") from exc

    def list_global_activities(self, owner_id: UUID, horizon_start: datetime) -> list[ExtractedActivity]:
        query = f"""
            SELECT {", ".join("a." + name.strip() for name in _ACTIVITY_COLUMNS.split(","))},
                   c.code AS course_code, c.name AS course_name
            FROM public.activities a
            JOIN public.courses c ON c.id = a.course_id AND c.owner_id = a.owner_id
            WHERE a.owner_id = %s AND {CURRENT_SYLLABUS_RESULTS}
              AND a.review_status IN ('approved', 'edited')
              AND a.estimated_minutes > 0 AND a.due_at IS NOT NULL AND a.due_at > %s
            ORDER BY a.due_at, a.id
        """
        try:
            with get_db_connection(self._database_url) as conn, conn.cursor() as cur:
                cur.execute(query, (owner_id, horizon_start))
                return [replace(PostgresExtractionRepository._row_to_activity(row),
                                course_code=row["course_code"], course_name=row["course_name"])
                        for row in cur.fetchall()]
        except psycopg.Error as exc:
            raise ExternalServiceError("No se pudieron consultar las actividades.") from exc

    def create_global_planning_execution(
        self, owner_id: UUID, horizon_start: datetime, horizon_end: datetime, model_name: str
    ) -> PlanningExecution:
        try:
            with get_db_connection(self._database_url) as conn, conn.cursor() as cur:
                cur.execute(_LOCK_PLANNING_OWNER, (str(owner_id),))
                cur.execute("""
                    SELECT EXISTS (SELECT 1 FROM public.planning_executions
                      WHERE owner_id = %s AND status IN ('pending', 'running')) AS busy
                """, (owner_id,))
                if cur.fetchone()["busy"]:
                    raise ValidationError("Ya hay una planificación en curso. Espera a que termine.")
                cur.execute("SELECT id FROM public.courses WHERE owner_id = %s ORDER BY id FOR UPDATE", (owner_id,))
                cur.fetchall()
                cur.execute("""
                    SELECT EXISTS (SELECT 1 FROM public.extraction_executions
                      WHERE owner_id = %s AND status IN ('pending', 'running'))
                    OR EXISTS (SELECT 1 FROM public.syllabus_upload_reservations
                      WHERE owner_id = %s AND status IN ('reserved', 'receiving')
                        AND expires_at > clock_timestamp()) AS busy
                """, (owner_id, owner_id))
                if cur.fetchone()["busy"]:
                    raise ValidationError("Espera a que termine la carga o extracción del sílabo.")
                cur.execute(_LOCK_AVAILABILITY, (str(owner_id),))
                cur.execute("""
                    SELECT EXISTS (SELECT 1 FROM public.availability_windows
                      WHERE owner_id = %s AND start_at < %s AND end_at > %s) AS available
                """, (owner_id, horizon_end, horizon_start))
                if not cur.fetchone()["available"]:
                    raise ValidationError("Registra disponibilidad dentro del período elegido.")
                consume_agent_job(cur, owner_id)
                cur.execute(f"""
                    INSERT INTO public.planning_executions
                      (owner_id, course_id, is_global, status, stage, model_name, horizon_start, horizon_end)
                    VALUES (%s, NULL, true, 'pending', 'queued', %s, %s, %s)
                    RETURNING {_PLANNING_EXECUTION_COLUMNS}
                """, (owner_id, model_name, horizon_start, horizon_end))
                row = cur.fetchone()
                return self._row_to_execution(row)
        except psycopg.Error as exc:
            raise ExternalServiceError("No se pudo iniciar el cronograma general.") from exc

    def set_block_completion(
        self, owner_id: UUID, plan_id: UUID, block_id: UUID, completed: bool
    ) -> None:
        try:
            with get_db_connection(self._database_url) as conn, conn.cursor() as cur:
                cur.execute(
                    "SELECT course_id, is_global FROM public.study_plans WHERE id = %s AND owner_id = %s",
                    (plan_id, owner_id),
                )
                plan = cur.fetchone()
                if not plan:
                    raise PlanNotFoundError("Cronograma no encontrado.")
                if plan["is_global"]:
                    cur.execute(_LOCK_PLANNING_OWNER, (str(owner_id),))
                    cur.execute("""
                        SELECT EXISTS (SELECT 1 FROM public.planning_executions
                          WHERE owner_id = %s AND status IN ('pending', 'running')) AS busy
                    """, (owner_id,))
                    if cur.fetchone()["busy"]:
                        raise ValidationError("Espera a que termine la generación para actualizar tu progreso.")
                    cur.execute("""
                        SELECT p.id FROM public.study_plans p
                        JOIN public.planning_executions e ON e.id = p.execution_id AND e.owner_id = p.owner_id
                        WHERE p.owner_id = %s AND p.is_global AND e.status = 'completed'
                        ORDER BY p.created_at DESC, p.id DESC LIMIT 1
                    """, (owner_id,))
                    latest = cur.fetchone()
                    if not latest or latest["id"] != plan_id:
                        raise ValidationError("Abre el último cronograma para actualizar tu progreso.")
                    cur.execute("""
                        UPDATE public.study_blocks
                        SET completed_at = CASE WHEN %s THEN COALESCE(completed_at, now()) ELSE NULL END
                        WHERE id = %s AND owner_id = %s AND plan_id = %s RETURNING id
                    """, (completed, block_id, owner_id, plan_id))
                    if cur.fetchone() is None:
                        raise PlanNotFoundError("Bloque de estudio no encontrado.")
                    return
                if plan["course_id"] is None:
                    raise PlanNotFoundError("Cronograma no encontrado.")
                course_id = plan["course_id"]
                cur.execute(_LOCK_PLANNING_OWNER, (str(owner_id),))
                require_course(cur, owner_id, course_id, lock=True)
                cur.execute(
                    """
                    SELECT EXISTS (
                        SELECT 1 FROM public.planning_executions
                        WHERE owner_id = %s AND (course_id = %s OR is_global) AND status IN ('pending', 'running')
                    ) AS busy
                    """,
                    (owner_id, course_id),
                )
                if cur.fetchone()["busy"]:
                    raise ValidationError("Espera a que termine la generación para actualizar tu progreso.")
                cur.execute(
                    """
                    SELECT p.id FROM public.study_plans p
                    JOIN public.planning_executions e ON e.id = p.execution_id AND e.owner_id = p.owner_id
                    WHERE p.owner_id = %s AND p.course_id = %s AND e.status = 'completed'
                    ORDER BY p.created_at DESC, p.id DESC LIMIT 1
                    """,
                    (owner_id, course_id),
                )
                latest = cur.fetchone()
                if not latest or latest["id"] != plan_id:
                    raise ValidationError("Abre el último cronograma para actualizar tu progreso.")
                cur.execute(
                    """
                    UPDATE public.study_blocks
                    SET completed_at = CASE WHEN %s THEN COALESCE(completed_at, now()) ELSE NULL END
                    WHERE id = %s AND owner_id = %s AND plan_id = %s
                    RETURNING id
                    """,
                    (completed, block_id, owner_id, plan_id),
                )
                if cur.fetchone() is None:
                    raise PlanNotFoundError("Bloque de estudio no encontrado.")
        except psycopg.Error as exc:
            raise ExternalServiceError("No se pudo actualizar tu progreso.") from exc

    def list_plannable_activities_for_owner(
        self, owner_id: UUID, course_id: UUID, horizon_start: datetime
    ) -> list[ExtractedActivity]:
        """List approved/edited activities for course_id with human estimate and timezone-aware due_at."""
        query = f"""
            SELECT {_ACTIVITY_COLUMNS}
            FROM public.activities AS a
            WHERE owner_id = %s
              AND course_id = %s
              AND {CURRENT_SYLLABUS_RESULTS}
              AND review_status IN ('approved', 'edited')
              AND estimated_minutes IS NOT NULL
              AND estimated_minutes > 0
              AND due_at IS NOT NULL
              AND due_at > %s
            ORDER BY due_at ASC, created_at ASC
        """
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    cur.execute(query, (owner_id, course_id, horizon_start))
                    rows = cur.fetchall()
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al consultar las actividades planificables."
            ) from exc
        return [PostgresExtractionRepository._row_to_activity(row) for row in rows]

    def create_planning_execution(
        self,
        owner_id: UUID,
        course_id: UUID,
        horizon_start: datetime,
        horizon_end: datetime,
        model_name: str,
    ) -> PlanningExecution:
        """Insert a pending planning execution row."""
        query = f"""
            INSERT INTO public.planning_executions (
                owner_id,
                course_id,
                status,
                stage,
                model_name,
                horizon_start,
                horizon_end
            )
            VALUES (%s, %s, 'pending', 'queued', %s, %s, %s)
            RETURNING {_PLANNING_EXECUTION_COLUMNS}
        """
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    cur.execute(_LOCK_PLANNING_OWNER, (str(owner_id),))
                    cur.execute("""
                        SELECT EXISTS (SELECT 1 FROM public.planning_executions
                          WHERE owner_id = %s AND is_global AND status IN ('pending', 'running')) AS busy
                    """, (owner_id,))
                    if cur.fetchone()["busy"]:
                        raise ValidationError("Ya hay un cronograma general en generación.")
                    require_course(cur, owner_id, course_id, lock=True)
                    if latest_active_extraction(cur, owner_id, course_id) is None:
                        raise ValidationError("Extrae el sílabo activo antes de generar un cronograma.")
                    consume_agent_job(cur, owner_id)
                    cur.execute(
                        query,
                        (owner_id, course_id, model_name, horizon_start, horizon_end),
                    )
                    row = cur.fetchone()
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al crear la ejecución de planificación."
            ) from exc

        if row is None:
            raise ExternalServiceError("No se obtuvo la ejecución de planificación creada.")
        return self._row_to_execution(row)

    def get_planning_execution_for_owner(
        self, execution_id: UUID, owner_id: UUID
    ) -> PlanningExecution | None:
        """Fetch a planning execution by id and owner_id."""
        query = f"""
            SELECT {_PLANNING_EXECUTION_COLUMNS}
            FROM public.planning_executions
            WHERE id = %s AND owner_id = %s
        """
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    cur.execute(query, (execution_id, owner_id))
                    row = cur.fetchone()
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al consultar la ejecución de planificación."
            ) from exc
        return self._row_to_execution(row) if row is not None else None

    def mark_planning_execution_running(
        self, execution_id: UUID, owner_id: UUID
    ) -> None:
        """Mark an owner-scoped planning execution as running."""
        query = """
            UPDATE public.planning_executions
            SET status = 'running',
                stage = COALESCE(stage, 'running'),
                started_at = COALESCE(started_at, now()),
                error_message = NULL,
                updated_at = now()
            WHERE id = %s AND owner_id = %s
        """
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    cur.execute(query, (execution_id, owner_id))
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al actualizar la planificación a running."
            ) from exc

    def claim_next_planning_execution(
        self,
        worker_id: str,
        lease_seconds: int,
        max_attempts: int = 3,
    ) -> PlanningExecution | None:
        """Atomically claim the next pending or expired planning execution."""
        query = """
            WITH candidate AS (
                SELECT id
                FROM public.planning_executions
                WHERE (
                    status = 'pending'
                    OR (
                        status = 'running'
                        AND lease_expires_at IS NOT NULL
                        AND lease_expires_at < now()
                    )
                )
                  AND attempt_count < %s
                ORDER BY created_at ASC
                FOR UPDATE SKIP LOCKED
                LIMIT 1
            )
            UPDATE public.planning_executions AS p
            SET status = 'running',
                worker_id = %s,
                lease_expires_at = now() + (%s * interval '1 second'),
                attempt_count = p.attempt_count + 1,
                stage = 'claimed',
                started_at = COALESCE(p.started_at, now()),
                error_message = NULL,
                updated_at = now()
            FROM candidate
            WHERE p.id = candidate.id
            RETURNING p.id, p.owner_id, p.course_id, p.is_global, p.status, p.model_name,
                      p.horizon_start, p.horizon_end, p.plan_id,
                      p.activities_count, p.blocks_count, p.pending_count,
                      p.error_message, p.worker_id, p.lease_expires_at,
                      p.attempt_count, p.stage, p.stage_timings,
                      p.started_at, p.completed_at, p.created_at, p.updated_at
        """
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    cur.execute(query, (max_attempts, worker_id, lease_seconds))
                    row = cur.fetchone()
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al reclamar la siguiente ejecución de planificación."
            ) from exc
        return self._row_to_execution(row) if row is not None else None

    def fail_exhausted_planning_executions(self, max_attempts: int = 3) -> int:
        """Mark expired planning executions that reached max_attempts as failed."""
        query = """
            UPDATE public.planning_executions
            SET status = 'failed',
                stage = 'failed',
                lease_expires_at = NULL,
                error_message = 'La ejecución superó el tiempo límite y el máximo de reintentos.',
                completed_at = now(),
                updated_at = now()
            WHERE status = 'running'
              AND lease_expires_at IS NOT NULL
              AND lease_expires_at < now()
              AND attempt_count >= %s
        """
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    cur.execute(query, (max_attempts,))
                    return cur.rowcount or 0
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al cerrar ejecuciones de planificación expiradas."
            ) from exc

    def update_planning_stage(
        self,
        execution_id: UUID,
        owner_id: UUID,
        stage: str,
        stage_timings: dict[str, Any],
        worker_id: str | None = None,
    ) -> None:
        """Update current stage and accumulated timings for a planning execution."""
        clauses = ["id = %s", "owner_id = %s"]
        params: list[Any] = [stage, json.dumps(stage_timings), execution_id, owner_id]
        if worker_id is not None:
            clauses.append("worker_id = %s")
            params.append(worker_id)

        query = f"""
            UPDATE public.planning_executions
            SET stage = %s,
                stage_timings = %s::jsonb,
                updated_at = now()
            WHERE {" AND ".join(clauses)}
        """
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    cur.execute(query, tuple(params))
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al registrar la etapa de la planificación."
            ) from exc

    def mark_planning_execution_completed(
        self,
        execution_id: UUID,
        owner_id: UUID,
        plan_id: UUID,
        activities_count: int,
        blocks_count: int,
        pending_count: int,
        stage_timings: dict[str, Any] | None = None,
        worker_id: str | None = None,
    ) -> None:
        """Mark an owner-scoped planning execution as completed."""
        set_clauses = [
            "status = 'completed'",
            "stage = 'completed'",
            "lease_expires_at = NULL",
            "plan_id = %s",
            "activities_count = %s",
            "blocks_count = %s",
            "pending_count = %s",
            "completed_at = now()",
            "updated_at = now()",
        ]
        params: list[Any] = [
            plan_id,
            activities_count,
            blocks_count,
            pending_count,
        ]
        if stage_timings is not None:
            set_clauses.append("stage_timings = %s::jsonb")
            params.append(json.dumps(stage_timings))

        where_clauses = ["id = %s", "owner_id = %s"]
        params.extend([execution_id, owner_id])
        if worker_id is not None:
            where_clauses.append("worker_id = %s")
            params.append(worker_id)

        query = f"""
            UPDATE public.planning_executions
            SET {", ".join(set_clauses)}
            WHERE {" AND ".join(where_clauses)}
        """
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    cur.execute(query, tuple(params))
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al marcar la planificación como completada."
            ) from exc

    def mark_planning_execution_failed(
        self,
        execution_id: UUID,
        owner_id: UUID,
        error_message: str,
        stage_timings: dict[str, Any] | None = None,
        worker_id: str | None = None,
    ) -> None:
        """Mark an owner-scoped planning execution as failed."""
        set_clauses = [
            "status = 'failed'",
            "stage = 'failed'",
            "lease_expires_at = NULL",
            "error_message = %s",
            "completed_at = now()",
            "updated_at = now()",
        ]
        params: list[Any] = [error_message[:2000]]
        if stage_timings is not None:
            set_clauses.append("stage_timings = %s::jsonb")
            params.append(json.dumps(stage_timings))

        where_clauses = ["id = %s", "owner_id = %s"]
        params.extend([execution_id, owner_id])
        if worker_id is not None:
            where_clauses.append("worker_id = %s")
            params.append(worker_id)

        query = f"""
            UPDATE public.planning_executions
            SET {", ".join(set_clauses)}
            WHERE {" AND ".join(where_clauses)}
        """
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    cur.execute(query, tuple(params))
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al marcar la planificación como fallida."
            ) from exc

    def create_study_plan(
        self,
        owner_id: UUID,
        course_id: UUID | None,
        execution_id: UUID,
        horizon: StudyWindow,
        model_name: str,
        planner_summary: str | None,
        availability_snapshot: list[dict[str, Any]],
        activities_snapshot: list[dict[str, Any]],
        blocks: list[StudyBlock],
        pending: dict[UUID, str],
        is_global: bool = False,
    ) -> StudyPlan:
        """Persist a traceable study plan, its accepted blocks, and pending activities."""
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    activity_ids = [UUID(item["id"]) for item in activities_snapshot]
                    if is_global:
                        cur.execute(_LOCK_PLANNING_OWNER, (str(owner_id),))
                        cur.execute("SELECT id FROM public.courses WHERE owner_id = %s ORDER BY id FOR UPDATE", (owner_id,))
                        cur.fetchall()
                        cur.execute(f"""
                            SELECT a.id FROM public.activities a
                            WHERE a.owner_id = %s AND {CURRENT_SYLLABUS_RESULTS}
                              AND a.review_status IN ('approved', 'edited')
                              AND a.estimated_minutes > 0 AND a.due_at IS NOT NULL AND a.due_at > %s
                        """, (owner_id, horizon.start))
                        if {row["id"] for row in cur.fetchall()} != set(activity_ids):
                            raise ValidationError("Las actividades o el sílabo cambiaron. Vuelve a generar el cronograma.")
                        if activity_ids:
                            cur.execute(f"""
                                SELECT a.id, a.due_at, a.exam_end_at, a.estimated_minutes, a.review_status, a.title, a.course_id
                                FROM public.activities a
                                WHERE a.owner_id = %s AND a.id = ANY(%s) AND {CURRENT_SYLLABUS_RESULTS}
                                ORDER BY a.id FOR UPDATE
                            """, (owner_id, activity_ids))
                            current = {str(row["id"]): row for row in cur.fetchall()}
                            for item in activities_snapshot:
                                row = current.get(item["id"])
                                if (not row or str(row["course_id"]) != item["course_id"]
                                    or row["due_at"] != datetime.fromisoformat(item["due_at"])
                                    or row["exam_end_at"] != (datetime.fromisoformat(item["exam_end_at"]) if item.get("exam_end_at") else None)
                                    or row["estimated_minutes"] != item["estimated_minutes"]
                                    or row["review_status"] != item["review_status"]
                                    or row["title"] != item["title"]):
                                    raise ValidationError("Las actividades o el sílabo cambiaron. Vuelve a generar el cronograma.")
                    else:
                        require_course(cur, owner_id, course_id, lock=True)
                        extraction_id = latest_active_extraction(cur, owner_id, course_id)
                        if extraction_id is None:
                            raise ValidationError("Extrae el sílabo activo antes de generar un cronograma.")
                    if activity_ids and not is_global:
                        cur.execute(
                            "SELECT count(*) AS total FROM public.activities "
                            "WHERE owner_id = %s AND course_id = %s AND execution_id = %s AND id = ANY(%s)",
                            (owner_id, course_id, extraction_id, activity_ids),
                        )
                        if cur.fetchone()["total"] != len(activity_ids):
                            raise ValidationError(
                                "El sílabo activo cambió. Vuelve a generar el cronograma."
                            )
                    # Idempotency on expired-lease recovery: replace any partial/prior plan for execution_id
                    cur.execute(
                        """
                        DELETE FROM public.study_plans
                        WHERE execution_id = %s AND owner_id = %s
                        """,
                        (execution_id, owner_id),
                    )
                    cur.execute(
                        """
                        INSERT INTO public.study_plans (
                            owner_id,
                            course_id,
                            is_global,
                            execution_id,
                            horizon_start,
                            horizon_end,
                            model_name,
                            planner_summary,
                            availability_snapshot,
                            activities_snapshot
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb)
                        RETURNING id, owner_id, course_id, execution_id, horizon_start, horizon_end,
                                  model_name, planner_summary, created_at
                        """,
                        (
                            owner_id,
                            course_id,
                            is_global,
                            execution_id,
                            horizon.start,
                            horizon.end,
                            model_name,
                            planner_summary,
                            json.dumps(availability_snapshot),
                            json.dumps(activities_snapshot),
                        ),
                    )
                    plan_row = cur.fetchone()
                    if plan_row is None:
                        raise ExternalServiceError("No se pudo crear el plan de estudio.")
                    plan_id = plan_row["id"]

                    for block in blocks:
                        duration_minutes = max(
                            1,
                            round((block.window.end - block.window.start).total_seconds() / 60),
                        )
                        cur.execute(
                            """
                            INSERT INTO public.study_blocks (
                                owner_id,
                                plan_id,
                                activity_id,
                                start_at,
                                end_at,
                                duration_minutes
                            )
                            VALUES (%s, %s, %s, %s, %s, %s)
                            """,
                            (
                                owner_id,
                                plan_id,
                                block.activity_id,
                                block.window.start,
                                block.window.end,
                                duration_minutes,
                            ),
                        )

                    for activity_id, reason in pending.items():
                        cur.execute(
                            """
                            INSERT INTO public.plan_pending_activities (
                                owner_id,
                                plan_id,
                                activity_id,
                                reason
                            )
                            VALUES (%s, %s, %s, %s)
                            """,
                            (owner_id, plan_id, activity_id, reason),
                        )
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al guardar el plan de estudio y sus bloques."
            ) from exc

        persisted = self.get_study_plan_for_owner(plan_id=plan_id, owner_id=owner_id)
        if persisted is None:
            raise ExternalServiceError("No se pudo recuperar el plan de estudio creado.")
        return persisted

    def create_global_study_plan(self, **kwargs) -> StudyPlan:
        return self.create_study_plan(**kwargs, is_global=True)

    def get_latest_global_plan(self, owner_id: UUID) -> StudyPlan | None:
        return self.get_study_plan_for_owner(None, owner_id, global_plan=True)

    def get_study_plan_for_owner(
        self, plan_id: UUID | None, owner_id: UUID, course_id: UUID | None = None,
        global_plan: bool = False,
    ) -> StudyPlan | None:
        """Fetch a study plan with its blocks and pending activities for owner_id."""
        try:
            with get_db_connection(self._database_url) as conn:
                with conn.cursor() as cur:
                    cur.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                    if plan_id is None and global_plan:
                        cur.execute("""
                            SELECT p.id, p.owner_id, p.course_id, p.execution_id, p.is_global,
                                   p.horizon_start, p.horizon_end, p.model_name,
                                   p.planner_summary, p.created_at, p.activities_snapshot
                            FROM public.study_plans p
                            JOIN public.planning_executions e ON e.id = p.execution_id AND e.owner_id = p.owner_id
                            WHERE p.owner_id = %s AND p.is_global AND e.status = 'completed'
                            ORDER BY p.created_at DESC, p.id DESC LIMIT 1
                        """, (owner_id,))
                    elif plan_id is None:
                        cur.execute(
                            """
                            SELECT p.id, p.owner_id, p.course_id, p.execution_id,
                                   p.horizon_start, p.horizon_end, p.model_name,
                                   p.planner_summary, p.created_at, p.activities_snapshot
                            FROM public.study_plans p
                            JOIN public.planning_executions e ON e.id = p.execution_id
                            WHERE p.owner_id = %s AND p.course_id = %s
                              AND e.owner_id = p.owner_id AND e.status = 'completed'
                            ORDER BY p.created_at DESC, p.id DESC
                            LIMIT 1
                            """,
                            (owner_id, course_id),
                        )
                    elif course_id is not None:
                        cur.execute(
                            """
                            SELECT id, owner_id, course_id, is_global, execution_id, horizon_start, horizon_end,
                                   model_name, planner_summary, created_at, activities_snapshot
                            FROM public.study_plans
                            WHERE id = %s AND owner_id = %s AND course_id = %s
                            """,
                            (plan_id, owner_id, course_id),
                        )
                    else:
                        cur.execute(
                            """
                            SELECT id, owner_id, course_id, is_global, execution_id, horizon_start, horizon_end,
                                   model_name, planner_summary, created_at, activities_snapshot
                            FROM public.study_plans
                            WHERE id = %s AND owner_id = %s
                            """,
                            (plan_id, owner_id),
                        )
                    plan_row = cur.fetchone()
                    if plan_row is None:
                        return None
                    selected_plan_id = plan_row["id"]

                    plan_course_id = plan_row.get("course_id")
                    if plan_course_id is not None:
                        cur.execute(
                            """
                            SELECT b.id, b.owner_id, b.plan_id, b.activity_id,
                                   a.title AS activity_title, c.code AS course_code, c.name AS course_name,
                                   b.start_at, b.end_at, b.duration_minutes, b.created_at, b.completed_at
                            FROM public.study_blocks b
                            JOIN public.activities a
                              ON a.id = b.activity_id
                             AND a.owner_id = b.owner_id
                             AND a.course_id = %s
                            JOIN public.courses c ON c.id = a.course_id AND c.owner_id = a.owner_id
                            WHERE b.plan_id = %s AND b.owner_id = %s
                            ORDER BY b.start_at ASC
                            """,
                            (plan_course_id, selected_plan_id, owner_id),
                        )
                    else:
                        cur.execute(
                            """
                            SELECT b.id, b.owner_id, b.plan_id, b.activity_id,
                                   a.title AS activity_title, c.code AS course_code, c.name AS course_name,
                                   b.start_at, b.end_at, b.duration_minutes, b.created_at, b.completed_at
                            FROM public.study_blocks b
                            LEFT JOIN public.activities a ON a.id = b.activity_id
                            LEFT JOIN public.courses c ON c.id = a.course_id AND c.owner_id = a.owner_id
                            WHERE b.plan_id = %s AND b.owner_id = %s
                            ORDER BY b.start_at ASC
                            """,
                            (selected_plan_id, owner_id),
                        )
                    block_rows = cur.fetchall()

                    if plan_course_id is not None:
                        cur.execute(
                            """
                            SELECT p.id, p.owner_id, p.plan_id, p.activity_id,
                                   a.title AS activity_title, c.code AS course_code, c.name AS course_name,
                                   p.reason, p.created_at
                            FROM public.plan_pending_activities p
                            JOIN public.activities a
                              ON a.id = p.activity_id
                             AND a.owner_id = p.owner_id
                             AND a.course_id = %s
                            JOIN public.courses c ON c.id = a.course_id AND c.owner_id = a.owner_id
                            WHERE p.plan_id = %s AND p.owner_id = %s
                            ORDER BY p.created_at ASC
                            """,
                            (plan_course_id, selected_plan_id, owner_id),
                        )
                    else:
                        cur.execute(
                            """
                            SELECT p.id, p.owner_id, p.plan_id, p.activity_id,
                                   a.title AS activity_title, c.code AS course_code, c.name AS course_name,
                                   p.reason, p.created_at
                            FROM public.plan_pending_activities p
                            LEFT JOIN public.activities a ON a.id = p.activity_id
                            LEFT JOIN public.courses c ON c.id = a.course_id AND c.owner_id = a.owner_id
                            WHERE p.plan_id = %s AND p.owner_id = %s
                            ORDER BY p.created_at ASC
                            """,
                            (selected_plan_id, owner_id),
                        )
                    pending_rows = cur.fetchall()
                    completed_rows = []
                    if plan_course_id is not None:
                        cur.execute(_COMPLETED_BLOCKS, (owner_id, plan_course_id))
                        completed_rows = cur.fetchall()
                    elif plan_row.get("is_global"):
                        cur.execute("""
                            SELECT b.id, b.owner_id, b.plan_id, b.activity_id, a.title AS activity_title,
                                   b.start_at, b.end_at, b.duration_minutes, b.created_at, b.completed_at,
                                   c.code AS course_code, c.name AS course_name
                            FROM public.study_blocks b
                            JOIN public.study_plans p ON p.id = b.plan_id AND p.owner_id = b.owner_id
                            JOIN public.planning_executions e ON e.id = p.execution_id AND e.owner_id = p.owner_id
                            JOIN public.activities a ON a.id = b.activity_id AND a.owner_id = b.owner_id
                            JOIN public.courses c ON c.id = a.course_id AND c.owner_id = a.owner_id
                            WHERE b.owner_id = %s AND e.status = 'completed'
                              AND b.completed_at IS NOT NULL AND (p.is_global OR p.course_id = a.course_id)
                        """, (owner_id,))
                        completed_rows = cur.fetchall()
        except psycopg.Error as exc:
            raise ExternalServiceError(
                "Error al consultar el plan de estudio."
            ) from exc

        completed_minutes: dict[UUID, int] = {}
        activity_ids = {UUID(item["id"]) for item in plan_row["activities_snapshot"] if "id" in item}
        previous_completed_blocks: list[PlanBlock] = []
        for row in completed_rows:
            activity_id = row["activity_id"]
            if activity_id not in activity_ids:
                continue
            completed_minutes[activity_id] = completed_minutes.get(activity_id, 0) + row["duration_minutes"]
            if (
                row["plan_id"] != selected_plan_id
                and row["start_at"] < plan_row["horizon_end"]
                and row["end_at"] > plan_row["horizon_start"]
            ):
                previous_completed_blocks.append(self._row_to_block(row))

        return StudyPlan(
            id=plan_row["id"],
            owner_id=plan_row["owner_id"],
            course_id=plan_row.get("course_id"),
            execution_id=plan_row["execution_id"],
            horizon_start=plan_row["horizon_start"],
            horizon_end=plan_row["horizon_end"],
            model_name=plan_row["model_name"],
            planner_summary=plan_row["planner_summary"],
            blocks=[self._row_to_block(row) for row in block_rows],
            pending_activities=[self._row_to_pending(row) for row in pending_rows],
            created_at=plan_row["created_at"],
            previous_completed_blocks=previous_completed_blocks,
            activities=[
                PlannedActivity(
                    id=UUID(item["id"]),
                    title=item["title"],
                    due_at=datetime.fromisoformat(item["due_at"]),
                    estimated_minutes=item["estimated_minutes"],
                    completed_minutes=completed_minutes.get(UUID(item["id"]), 0),
                    course_code=item.get("course_code"),
                    course_name=item.get("course_name"),
                    exam_end_at=datetime.fromisoformat(item["exam_end_at"]) if item.get("exam_end_at") else None,
                )
                for item in plan_row["activities_snapshot"]
                if {"id", "title", "due_at", "estimated_minutes"} <= item.keys()
                and item["due_at"] is not None
            ],
        )
