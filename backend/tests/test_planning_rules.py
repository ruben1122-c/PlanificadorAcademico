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
    def test_prefers_busy_nearby_days_to_empty_months_earlier(self):
        start = datetime(2026, 8, 1, 14, tzinfo=timezone.utc)
        due = datetime(2026, 12, 10, 20, tzinfo=timezone.utc)
        slots = [StudyWindow(start, start + timedelta(hours=3))]
        slots += [StudyWindow(due - timedelta(days=i, hours=4), due - timedelta(days=i, hours=1)) for i in (1, 2, 3)]
        activities = [PlanningActivity(uuid4(), due, 120, "Examen", "exam") for _ in range(3)]
        blocks, pending = allocate_study_time(activities, slots, StudyWindow(start, due))
        self.assertFalse(pending)
        self.assertTrue(all(block.window.start >= due - timedelta(days=7) for block in blocks))
        self.assertEqual(len({block.window.start.date() for block in blocks}), 3)

    def test_expands_earlier_when_nearby_slots_are_insufficient(self):
        start = datetime(2026, 8, 1, 14, tzinfo=timezone.utc)
        due = datetime(2026, 12, 10, 20, tzinfo=timezone.utc)
        slots = [StudyWindow(start, start + timedelta(hours=1)),
                 StudyWindow(due - timedelta(days=1, hours=1), due - timedelta(days=1))]
        activity = PlanningActivity(uuid4(), due, 120, "Proyecto", "project")
        blocks, pending = allocate_study_time([activity], slots, StudyWindow(start, due))
        self.assertFalse(pending)
        self.assertEqual(len(blocks), 2)
        self.assertEqual(blocks[0].window.start, start)

    def test_distributes_project_over_days_near_deadline(self):
        start = datetime(2026, 9, 1, 12, tzinfo=timezone.utc)
        slots = [StudyWindow(start + timedelta(days=i), start + timedelta(days=i, hours=3)) for i in range(10)]
        activity = PlanningActivity(uuid4(), start + timedelta(days=10), 180, "Proyecto", "project", "IF1")
        blocks, pending = allocate_study_time([activity], slots, StudyWindow(start, start + timedelta(days=11)))
        self.assertFalse(pending)
        self.assertEqual(len({item.window.start.date() for item in blocks}), 3)
        self.assertTrue(all(item.window.start >= start + timedelta(days=7) for item in blocks))
        self.assertTrue(all((item.window.end - item.window.start) <= timedelta(hours=1) for item in blocks))

    def test_relaxes_daily_preference_when_deadline_is_urgent(self):
        start = datetime(2026, 9, 1, 12, tzinfo=timezone.utc)
        slot = StudyWindow(start, start + timedelta(hours=3))
        activity = PlanningActivity(uuid4(), slot.end, 180, "Entrega", "assignment")
        blocks, pending = allocate_study_time([activity], [slot], slot)
        self.assertFalse(pending)
        self.assertEqual(sum((item.window.end - item.window.start).total_seconds() for item in blocks), 3 * 3600)

    def test_multiple_activities_prefer_less_busy_days(self):
        start = datetime(2026, 9, 1, 14, tzinfo=timezone.utc)
        slots = [StudyWindow(start + timedelta(days=i), start + timedelta(days=i, hours=2)) for i in range(3)]
        activities = [PlanningActivity(uuid4(), start + timedelta(days=4), 60, f"Trabajo {i}", "assignment") for i in range(3)]
        blocks, pending = allocate_study_time(activities, slots, StudyWindow(start, start + timedelta(days=5)))
        self.assertFalse(pending)
        self.assertEqual(len({item.window.start.date() for item in blocks}), 3)

    def test_lima_day_is_used_for_evening_slots(self):
        start = datetime(2026, 9, 2, 1, tzinfo=timezone.utc)
        slots = [StudyWindow(start - timedelta(hours=3), start - timedelta(hours=2)),
                 StudyWindow(start, start + timedelta(hours=1)),
                 StudyWindow(start + timedelta(days=1), start + timedelta(days=1, hours=1))]
        activity = PlanningActivity(uuid4(), start + timedelta(days=2), 120)
        blocks, pending = allocate_study_time([activity], slots, StudyWindow(slots[0].start, start + timedelta(days=2)))
        self.assertFalse(pending)
        from app.domain.planning_rules import study_day
        self.assertEqual(len({study_day(item.window.start) for item in blocks}), 2)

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
