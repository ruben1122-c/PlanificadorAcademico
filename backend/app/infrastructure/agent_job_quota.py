from uuid import UUID

from app.domain.exceptions import AgentQuotaError

MAX_JOBS_PER_HOUR = 10


def consume_agent_job(cur, owner_id: UUID) -> None:
    """Reserve quota atomically with the job insertion."""
    cur.execute(
        """
        INSERT INTO planner_internal.agent_job_quota AS quota
            (owner_id, window_started_at, job_count)
        VALUES (%s, statement_timestamp(), 1)
        ON CONFLICT (owner_id) DO UPDATE
        SET window_started_at = CASE
                WHEN quota.window_started_at <= statement_timestamp() - interval '1 hour'
                THEN statement_timestamp() ELSE quota.window_started_at END,
            job_count = CASE
                WHEN quota.window_started_at <= statement_timestamp() - interval '1 hour'
                THEN 1 ELSE quota.job_count + 1 END
        WHERE quota.job_count < %s
           OR quota.window_started_at <= statement_timestamp() - interval '1 hour'
        RETURNING job_count
        """,
        (owner_id, MAX_JOBS_PER_HOUR),
    )
    if cur.fetchone() is None:
        raise AgentQuotaError("Llegaste al límite de análisis y planes de esta hora. Intenta más tarde.")
