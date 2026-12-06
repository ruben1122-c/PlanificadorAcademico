from uuid import UUID

from app.infrastructure.db import get_db_connection


class PostgresAccessRepository:
    def __init__(self, database_url: str) -> None:
        self.database_url = database_url

    def get(self, user_id: UUID):
        with get_db_connection(self.database_url) as conn:
            return conn.execute(
                "SELECT status, role FROM public.user_access WHERE user_id = %s", (user_id,)
            ).fetchone()

    def pending(self):
        with get_db_connection(self.database_url) as conn:
            return conn.execute(
                "SELECT a.user_id, u.email, a.requested_at FROM public.user_access a "
                "JOIN auth.users u ON u.id = a.user_id WHERE a.status = 'pending' "
                "ORDER BY a.requested_at, a.user_id"
            ).fetchall()

    def review(self, user_id: UUID, admin_id: UUID, status: str):
        with get_db_connection(self.database_url) as conn:
            return conn.execute(
                "UPDATE public.user_access SET status = %s, reviewed_by = %s, reviewed_at = now() "
                "WHERE user_id = %s AND status = 'pending' AND role = 'student' RETURNING user_id",
                (status, admin_id, user_id),
            ).fetchone() is not None
