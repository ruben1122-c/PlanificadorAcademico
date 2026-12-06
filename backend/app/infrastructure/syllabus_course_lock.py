from typing import Any
from uuid import UUID

from psycopg import Cursor

from app.domain.exceptions import CourseNotFoundError, SyllabusBusyError

ACTIVE_UPLOAD = "status IN ('reserved', 'receiving') AND expires_at > clock_timestamp()"
ACTIVE_EXTRACTION = "status IN ('pending', 'running')"

# Shared by the activity, conflict, review and planning queries using alias "a".
CURRENT_SYLLABUS_RESULTS = """
    a.execution_id = (
        SELECT e.id
        FROM public.documents AS d
        JOIN public.extraction_executions AS e
          ON e.document_id = d.id AND e.owner_id = d.owner_id AND e.course_id = d.course_id
        WHERE d.id = a.document_id AND d.owner_id = a.owner_id AND d.course_id = a.course_id
          AND d.is_active IS TRUE AND e.status = 'completed'
        ORDER BY e.created_at DESC, e.id DESC LIMIT 1
    )
"""


def latest_active_extraction(
    cur: Cursor[dict[str, Any]], owner_id: UUID, course_id: UUID
) -> UUID | None:
    cur.execute(
        """
        SELECT e.id
        FROM public.documents AS d
        JOIN public.extraction_executions AS e
          ON e.document_id = d.id AND e.owner_id = d.owner_id AND e.course_id = d.course_id
        WHERE d.owner_id = %s AND d.course_id = %s AND d.is_active IS TRUE
          AND e.status = 'completed'
        ORDER BY e.created_at DESC, e.id DESC LIMIT 1
        """,
        (owner_id, course_id),
    )
    row = cur.fetchone()
    return row["id"] if row else None


def require_course(
    cur: Cursor[dict[str, Any]], owner_id: UUID, course_id: UUID, *, lock: bool = False
) -> None:
    query = "SELECT id FROM public.courses WHERE id = %s AND owner_id = %s"
    if lock:
        query += " FOR UPDATE"
    cur.execute(query, (course_id, owner_id))
    if cur.fetchone() is None:
        raise CourseNotFoundError("Curso no encontrado.")


def require_idle_syllabus(
    cur: Cursor[dict[str, Any]], owner_id: UUID, course_id: UUID
) -> None:
    """Check the two operation types while the caller holds the course lock."""
    cur.execute(
        f"""
        SELECT EXISTS (
            SELECT 1 FROM public.syllabus_upload_reservations
            WHERE owner_id = %s AND course_id = %s AND {ACTIVE_UPLOAD}
        ) OR EXISTS (
            SELECT 1 FROM public.extraction_executions
            WHERE owner_id = %s AND course_id = %s AND {ACTIVE_EXTRACTION}
        ) OR EXISTS (
            SELECT 1 FROM public.planning_executions
            WHERE owner_id = %s AND is_global AND status IN ('pending', 'running')
        ) AS busy
        """,
        (owner_id, course_id, owner_id, course_id, owner_id),
    )
    if cur.fetchone()["busy"]:
        raise SyllabusBusyError("Ya hay una carga o un análisis activo en este curso.")
