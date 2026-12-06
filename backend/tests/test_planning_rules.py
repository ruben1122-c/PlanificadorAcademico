import unittest
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from app.domain.planning_rules import (
    PlanningActivity,
    StudyBlock,
    StudyWindow,
    allocate_study_time,
    validate_study_plan,
)


class PlanningRulesTest(unittest.TestCase):
    def test_fallback_distributes_across_deadlines_without_overlap(self):
        start = datetime(2026, 9, 12, 16, tzinfo=timezone.utc)
        hour = timedelta(hours=1)
        horizon = StudyWindow(start, start + 20 * hour)
        first = PlanningActivity(uuid4(), start + 4 * hour, 120)
        second = PlanningActivity(uuid4(), start + 10 * hour, 120)
        availability = [
            StudyWindow(start, start + hour),
            StudyWindow(start + hour, start + 3 * hour),
            StudyWindow(start + 5 * hour, start + 6 * hour),
        ]
        blocks, pending = allocate_study_time([second, first], availability, horizon)
        self.assertFalse(pending)
        self.assertEqual(sum((b.window.end-b.window.start).total_seconds() for b in blocks), 4 * 3600)
        self.assertTrue(all(a.window.end <= b.window.start for a, b in zip(blocks, blocks[1:])))
        self.assertTrue(all(b.window.end <= first.due_at for b in blocks if b.activity_id == first.activity_id))

    def test_fallback_reports_minutes_that_cannot_fit_before_deadline(self):
        start = datetime(2026, 9, 12, 16, tzinfo=timezone.utc)
        horizon = StudyWindow(start, start + timedelta(hours=5))
        activity = PlanningActivity(uuid4(), start + timedelta(hours=1), 120)
        slot = StudyWindow(start, start + timedelta(hours=3))
        blocks, pending = allocate_study_time([activity], [slot], horizon)
        self.assertEqual(sum((b.window.end-b.window.start).total_seconds() for b in blocks), 3600)
        self.assertIn(activity.activity_id, pending)

    def test_rejects_overlap_and_after_deadline_and_reports_pending(self):
        start = datetime(2026, 11, 26, 14, tzinfo=timezone.utc)
        hour = timedelta(hours=1)
        activity = PlanningActivity(uuid4(), start + 2 * hour, 120)
        slot = StudyWindow(start, start + 3 * hour)
        valid = StudyBlock(activity.activity_id, StudyWindow(start, start + hour))
        overlapping = StudyBlock(
            activity.activity_id, StudyWindow(start + hour / 2, start + 2 * hour)
        )
        late = StudyBlock(
            activity.activity_id, StudyWindow(start + 2 * hour, start + 3 * hour)
        )
        blocks, pending = validate_study_plan([activity], [slot], slot, [late, overlapping, valid])
        self.assertEqual(blocks, [valid])
        self.assertEqual(pending, {activity.activity_id: "INSUFFICIENT_AVAILABILITY"})

    def test_full_assignment_has_no_pending_activity(self):
        start = datetime(2026, 11, 26, 14, tzinfo=timezone.utc)
        end = start + timedelta(minutes=30)
        activity = PlanningActivity(uuid4(), end, 30)
        slot = StudyWindow(start, end)
        block = StudyBlock(activity.activity_id, slot)
        self.assertEqual(validate_study_plan([activity], [slot], slot, [block]), ([block], {}))
