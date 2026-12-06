import os
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

from app.application.extraction_service import ExtractionService
from app.application.planning_service import PlanningService
from app.domain.exceptions import (
    ConfigurationError,
    CourseNotFoundError,
    ExternalServiceError,
    PlanNotFoundError,
    ValidationError,
)
from app.domain.models import Course, ExtractionExecution, PlanningExecution, StudyPlan
from app.domain.planning_rules import PlanningActivity, StudyWindow
from app.infrastructure.config import get_worker_config
from app.worker import DurableWorker


class CoursePlanningAndWorkerTest(unittest.TestCase):
    def test_review_rejects_exam_end_before_start(self):
        start = datetime(2026, 12, 12, 18, tzinfo=timezone.utc)
        repo = MagicMock()
        repo.get_activity_for_owner.return_value = SimpleNamespace(due_at=start, exam_end_at=None)
        service = ExtractionService(MagicMock(), MagicMock(), repo, MagicMock(), MagicMock(), "test", lambda _: None)
        with self.assertRaises(ValidationError):
            service.review_activity(uuid4(), uuid4(), "edited", exam_end_at=start - timedelta(minutes=1))
        repo.update_activity_review_for_owner.assert_not_called()

    def test_worker_excludes_other_course_activities_from_availability(self):
        start = datetime(2026, 12, 12, 17, tzinfo=timezone.utc)
        end = start + timedelta(hours=3)
        repo = MagicMock()
        repo.list_availability_for_owner.return_value = [SimpleNamespace(start_at=start, end_at=end)]
        repo.list_exam_windows_for_owner.return_value = [StudyWindow(start + timedelta(hours=1), start + timedelta(hours=2))]
        repo.list_global_activities.return_value = []
        repo.create_global_study_plan.return_value = SimpleNamespace(id=uuid4())
        pipeline = MagicMock()
        pipeline.run.return_value = {"accepted_blocks": [], "pending": {}}
        PlanningService(repo, MagicMock(), pipeline, "test").run_planning_job(
            uuid4(), uuid4(), None, start, end, is_global=True,
        )
        self.assertEqual(pipeline.run.call_args.kwargs["availability"], [
            StudyWindow(start, start + timedelta(hours=1)),
            StudyWindow(start + timedelta(hours=2), end),
        ])

    def test_remove_availability_rejects_duplicate_ids_before_repository(self):
        repo = MagicMock()
        service = PlanningService(repo, MagicMock(), MagicMock(), "test")
        item = uuid4()
        with self.assertRaises(ValidationError):
            service.remove_availability(uuid4(), [item, item])
        repo.remove_availability_for_owner.assert_not_called()

    def test_global_replanning_uses_all_courses_and_completed_progress(self):
        owner_id, execution_id = uuid4(), uuid4()
        first_id, second_id = uuid4(), uuid4()
        start = datetime(2026, 9, 12, 16, tzinfo=timezone.utc)
        end = start + timedelta(days=30)
        repo = MagicMock()
        repo.list_availability_for_owner.return_value = [SimpleNamespace(start_at=start, end_at=start + timedelta(hours=4))]
        repo.list_global_activities.return_value = [
            SimpleNamespace(id=first_id, course_id=uuid4(), course_code="IF1", course_name="Uno",
                            due_at=end, title="Examen", review_status="approved", estimated_minutes=120),
            SimpleNamespace(id=second_id, course_id=uuid4(), course_code="IF2", course_name="Dos",
                            due_at=end, title="Proyecto", review_status="edited", estimated_minutes=60),
        ]
        repo.list_all_completed_blocks.return_value = [
            SimpleNamespace(activity_id=first_id, start_at=start, end_at=start + timedelta(minutes=30), duration_minutes=30)
        ]
        repo.create_global_study_plan.return_value = SimpleNamespace(id=uuid4())
        pipeline = MagicMock()
        pipeline.run.return_value = {"accepted_blocks": [], "pending": {}}
        service = PlanningService(repo, MagicMock(), pipeline, "test-model")
        service.run_planning_job(execution_id, owner_id, None, start, end, is_global=True)
        self.assertEqual(pipeline.run.call_args.kwargs["activities"], [
            PlanningActivity(first_id, end, 90, "Examen", "other", "IF1"),
            PlanningActivity(second_id, end, 60, "Proyecto", "other", "IF2"),
        ])
        self.assertEqual(pipeline.run.call_args.kwargs["availability"], [
            StudyWindow(start + timedelta(minutes=30), start + timedelta(hours=4)),
        ])
        self.assertEqual([item["course_code"] for item in repo.create_global_study_plan.call_args.kwargs["activities_snapshot"]],
                         ["IF1", "IF2"])
        repo.mark_planning_execution_completed.assert_called_once()
        repo.mark_planning_execution_failed.assert_not_called()

    def test_global_request_without_availability_never_enqueues(self):
        repo = MagicMock()
        repo.list_availability_for_owner.return_value = []
        service = PlanningService(repo, MagicMock(), MagicMock(), "test-model")
        start = datetime(2026, 9, 12, tzinfo=timezone.utc)
        with self.assertRaises(ValidationError):
            service.start_global_planning_run(uuid4(), start, start + timedelta(days=7))
        repo.create_global_planning_execution.assert_not_called()

    def test_planning_run_requires_availability_with_positive_overlap_before_enqueue(self):
        owner_id, course_id = uuid4(), uuid4()
        start = datetime(2026, 12, 4, 16, tzinfo=timezone.utc)
        end = start + timedelta(days=7)
        repo = MagicMock()
        repo.list_availability_for_owner.return_value = [
            SimpleNamespace(start_at=start - timedelta(hours=1), end_at=start),
            SimpleNamespace(start_at=end, end_at=end + timedelta(hours=1)),
        ]
        courses = MagicMock()
        courses.get_by_id_for_owner.return_value = SimpleNamespace(id=course_id)
        service = PlanningService(repo, courses, MagicMock(), "test-model")

        with self.assertRaisesRegex(ValidationError, "disponibilidad dentro del período"):
            service.start_planning_run(owner_id, course_id, start, end)

        repo.create_planning_execution.assert_not_called()

    def test_planning_run_accepts_availability_partially_inside_horizon(self):
        owner_id, course_id = uuid4(), uuid4()
        start = datetime(2026, 12, 4, 16, tzinfo=timezone.utc)
        end = start + timedelta(days=7)
        repo = MagicMock()
        repo.list_availability_for_owner.return_value = [
            SimpleNamespace(start_at=start - timedelta(minutes=30), end_at=start + timedelta(minutes=30)),
        ]
        repo.create_planning_execution.return_value = SimpleNamespace(id=uuid4())
        courses = MagicMock()
        courses.get_by_id_for_owner.return_value = SimpleNamespace(id=course_id)
        service = PlanningService(repo, courses, MagicMock(), "test-model")

        service.start_planning_run(owner_id, course_id, start, end)

        repo.create_planning_execution.assert_called_once()

    def test_worker_fails_queued_run_if_availability_was_removed(self):
        owner_id, course_id, execution_id = uuid4(), uuid4(), uuid4()
        start = datetime(2026, 12, 4, 16, tzinfo=timezone.utc)
        end = start + timedelta(days=7)
        repo = MagicMock()
        repo.list_availability_for_owner.return_value = []
        courses = MagicMock()
        courses.get_by_id_for_owner.return_value = SimpleNamespace(id=course_id)
        pipeline = MagicMock()
        service = PlanningService(repo, courses, pipeline, "test-model")

        service.run_planning_job(execution_id, owner_id, course_id, start, end, "worker-1")

        pipeline.run.assert_not_called()
        repo.list_plannable_activities_for_owner.assert_not_called()
        failed = repo.mark_planning_execution_failed.call_args.kwargs
        self.assertIn("Ya no hay horarios de disponibilidad", failed["error_message"])

    def test_replanning_reserves_completed_blocks_and_schedules_only_remaining_minutes(self):
        owner_id, course_id, execution_id = uuid4(), uuid4(), uuid4()
        partial_id, done_id, archived_id = uuid4(), uuid4(), uuid4()
        start = datetime(2026, 12, 4, 16, tzinfo=timezone.utc)
        end = start + timedelta(hours=5)
        planned = SimpleNamespace(id=uuid4())
        planning_repo = MagicMock()
        planning_repo.list_availability_for_owner.return_value = [
            SimpleNamespace(start_at=start - timedelta(hours=1), end_at=end)
        ]
        planning_repo.list_plannable_activities_for_owner.return_value = [
            SimpleNamespace(id=activity_id, course_id=course_id, due_at=end, title=title,
                            review_status="approved", estimated_minutes=estimate)
            for activity_id, title, estimate in [(partial_id, "Parcial", 90), (done_id, "Proyecto", 30)]
        ]

        def completed_block(activity_id, from_minute, to_minute):
            return SimpleNamespace(
                activity_id=activity_id,
                start_at=start + timedelta(minutes=from_minute),
                end_at=start + timedelta(minutes=to_minute),
                duration_minutes=to_minute - from_minute,
            )

        planning_repo.list_completed_blocks.return_value = [
            completed_block(partial_id, 30, 90),
            completed_block(done_id, 90, 120),
            completed_block(archived_id, 120, 150),
        ]
        planning_repo.create_study_plan.return_value = planned
        course_repo = MagicMock()
        course_repo.get_by_id_for_owner.return_value = SimpleNamespace(id=course_id)
        pipeline = MagicMock()
        pipeline.run.return_value = {"accepted_blocks": [], "pending": {partial_id: "INSUFFICIENT_AVAILABILITY"}}
        service = PlanningService(planning_repo, course_repo, pipeline, "test-model")

        service.run_planning_job(execution_id, owner_id, course_id, start, end)

        kwargs = pipeline.run.call_args.kwargs
        self.assertEqual(kwargs["activities"], [PlanningActivity(partial_id, end, 30, "Parcial")])
        self.assertEqual(kwargs["availability"], [
            StudyWindow(start, start + timedelta(minutes=30)),
            StudyWindow(start + timedelta(minutes=120), end),
        ])
        snapshots = planning_repo.create_study_plan.call_args.kwargs["activities_snapshot"]
        self.assertEqual([item["id"] for item in snapshots], [str(partial_id), str(done_id)])
        self.assertEqual([item["estimated_minutes"] for item in snapshots], [90, 30])
        planning_repo.mark_planning_execution_completed.assert_called_once()
        planning_repo.mark_planning_execution_failed.assert_not_called()

    def test_start_planning_run_rejects_foreign_course_with_404_error(self):
        planning_repo = MagicMock()
        course_repo = MagicMock()
        course_repo.get_by_id_for_owner.return_value = None
        pipeline = MagicMock()

        service = PlanningService(
            planning_repository=planning_repo,
            course_repository=course_repo,
            pipeline=pipeline,
            model_name="test-model",
        )
        now = datetime(2026, 11, 26, 10, tzinfo=timezone.utc)
        with self.assertRaises(CourseNotFoundError):
            service.start_planning_run(
                owner_id=uuid4(),
                course_id=uuid4(),
                horizon_start=now,
                horizon_end=now + timedelta(days=3),
            )
        planning_repo.create_planning_execution.assert_not_called()

    def test_get_plan_rejects_foreign_course_or_missing_plan(self):
        planning_repo = MagicMock()
        course_repo = MagicMock()
        course_repo.get_by_id_for_owner.return_value = None
        service = PlanningService(
            planning_repository=planning_repo,
            course_repository=course_repo,
            pipeline=MagicMock(),
            model_name="test-model",
        )

        with self.assertRaises(CourseNotFoundError):
            service.get_plan(plan_id=uuid4(), owner_id=uuid4(), course_id=uuid4())

        owner_id = uuid4()
        course_id = uuid4()
        course_repo.get_by_id_for_owner.return_value = Course(
            id=course_id,
            owner_id=owner_id,
            code="CS101",
            name="Arquitectura",
            term=None,
            credits=None,
            description=None,
            created_at=datetime.now(timezone.utc),
            updated_at=datetime.now(timezone.utc),
        )
        planning_repo.get_study_plan_for_owner.return_value = None
        with self.assertRaises(PlanNotFoundError):
            service.get_plan(plan_id=uuid4(), owner_id=owner_id, course_id=course_id)

    def test_planning_job_sanitizes_provider_errors_and_records_timings(self):
        owner_id = uuid4()
        course_id = uuid4()
        execution_id = uuid4()
        now = datetime(2026, 11, 26, 10, tzinfo=timezone.utc)

        planning_repo = MagicMock()
        planning_repo.list_availability_for_owner.return_value = []
        planning_repo.list_availability_for_owner.return_value = [
            SimpleNamespace(start_at=now, end_at=now + timedelta(hours=2))
        ]
        planning_repo.list_plannable_activities_for_owner.return_value = []

        course_repo = MagicMock()
        course_repo.get_by_id_for_owner.return_value = Course(
            id=course_id,
            owner_id=owner_id,
            code="CS101",
            name="Arquitectura",
            term=None,
            credits=None,
            description=None,
            created_at=now,
            updated_at=now,
        )

        pipeline = MagicMock()
        pipeline.run.side_effect = ExternalServiceError(
            "Groq API error 502: sk-secret-provider-trace"
        )

        service = PlanningService(
            planning_repository=planning_repo,
            course_repository=course_repo,
            pipeline=pipeline,
            model_name="test-model",
        )
        service.run_planning_job(
            execution_id=execution_id,
            owner_id=owner_id,
            course_id=course_id,
            horizon_start=now,
            horizon_end=now + timedelta(days=2),
            worker_id="worker-1",
        )

        planning_repo.list_plannable_activities_for_owner.assert_called_once_with(
            owner_id=owner_id,
            course_id=course_id,
            horizon_start=now,
        )
        failed_call = planning_repo.mark_planning_execution_failed.call_args.kwargs
        self.assertNotIn("sk-secret-provider-trace", failed_call["error_message"])
        self.assertNotIn("Groq API error", failed_call["error_message"])
        self.assertIn("total_ms", failed_call["stage_timings"])
        self.assertEqual(failed_call["worker_id"], "worker-1")

    def test_extraction_job_sanitizes_provider_errors(self):
        extraction_repo = MagicMock()
        course_repo = MagicMock()
        document_repo = MagicMock()
        document_repo.get_by_id_for_owner.side_effect = RuntimeError(
            "psycopg://user:secret@host/db connection failed"
        )

        service = ExtractionService(
            course_repository=course_repo,
            document_repository=document_repo,
            extraction_repository=extraction_repo,
            storage_gateway=MagicMock(),
            pipeline=MagicMock(),
            model_name="test-model",
            pdf_validator=MagicMock(),
        )
        service.run_extraction_job(
            execution_id=uuid4(),
            document_id=uuid4(),
            owner_id=uuid4(),
            worker_id="worker-1",
        )

        failed_call = extraction_repo.mark_execution_failed.call_args.kwargs
        self.assertNotIn("secret@host", failed_call["error_message"])
        self.assertIn("error interno", failed_call["error_message"].lower())

    def test_durable_worker_claims_and_runs_extraction_and_planning(self):
        owner_id = uuid4()
        course_id = uuid4()
        doc_id = uuid4()
        now = datetime.now(timezone.utc)

        ext_exec = ExtractionExecution(
            id=uuid4(),
            owner_id=owner_id,
            document_id=doc_id,
            course_id=course_id,
            status="running",
            model_name="test",
            total_pages=None,
            processed_pages=0,
            activities_count=0,
            conflicts_count=0,
            error_message=None,
            started_at=now,
            completed_at=None,
            created_at=now,
            updated_at=now,
            worker_id="w1",
            attempt_count=1,
        )
        plan_exec = PlanningExecution(
            id=uuid4(),
            owner_id=owner_id,
            course_id=course_id,
            status="running",
            model_name="test",
            horizon_start=now,
            horizon_end=now + timedelta(days=1),
            plan_id=None,
            activities_count=0,
            blocks_count=0,
            pending_count=0,
            error_message=None,
            started_at=now,
            completed_at=None,
            created_at=now,
            updated_at=now,
            worker_id="w1",
            attempt_count=1,
        )

        ext_repo = MagicMock()
        plan_repo = MagicMock()
        ext_service = MagicMock()
        plan_service = MagicMock()

        ext_repo.claim_next_extraction_execution.side_effect = [ext_exec, None, None]
        plan_repo.claim_next_planning_execution.side_effect = [plan_exec, None]

        worker = DurableWorker(
            worker_id="w1",
            lease_seconds=180,
            max_attempts=3,
            extraction_repository=ext_repo,
            planning_repository=plan_repo,
            extraction_service=ext_service,
            planning_service=plan_service,
        )

        self.assertTrue(worker.run_once())
        ext_service.run_extraction_job.assert_called_once_with(
            execution_id=ext_exec.id,
            document_id=doc_id,
            owner_id=owner_id,
            worker_id="w1",
        )

        self.assertTrue(worker.run_once())
        plan_service.run_planning_job.assert_called_once_with(
            execution_id=plan_exec.id,
            owner_id=owner_id,
            course_id=course_id,
            horizon_start=plan_exec.horizon_start,
            horizon_end=plan_exec.horizon_end,
            worker_id="w1",
        )

        self.assertFalse(worker.run_once())

    def test_worker_config_requires_lease_greater_than_timeout(self):
        with patch.dict(
            os.environ,
            {
                "WORKER_JOB_TIMEOUT_SECONDS": "120",
                "WORKER_LEASE_SECONDS": "120",
            },
            clear=False,
        ):
            with self.assertRaises(ConfigurationError):
                get_worker_config()
