import logging

from app.domain.exceptions import ExternalServiceError
from app.domain.ports import StorageGateway
from app.infrastructure.db import get_db_connection

logger = logging.getLogger(__name__)


class CourseStorageCleanup:
    def __init__(self, database_url: str, storage: StorageGateway) -> None:
        self._database_url = database_url
        self._storage = storage

    def run_once(self) -> bool:
        """Remove one queued object, retrying Storage failures later."""
        with get_db_connection(self._database_url) as conn, conn.cursor() as cur:
            cur.execute(
                """SELECT bucket, object_path FROM planner_internal.course_storage_cleanup
                   WHERE retry_at <= now() ORDER BY retry_at
                   LIMIT 1 FOR UPDATE SKIP LOCKED"""
            )
            row = cur.fetchone()
            if row is None:
                return False
            key = (row["bucket"], row["object_path"])
            try:
                self._storage.delete_private_file(*key)
            except ExternalServiceError:
                logger.warning("Storage no pudo eliminar un PDF de curso. Se reintentará.")
                cur.execute(
                    """UPDATE planner_internal.course_storage_cleanup
                       SET retry_at = now() + interval '1 minute'
                       WHERE bucket = %s AND object_path = %s""",
                    key,
                )
            else:
                cur.execute(
                    """DELETE FROM planner_internal.course_storage_cleanup
                       WHERE bucket = %s AND object_path = %s""",
                    key,
                )
            return True
