from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID


@dataclass(frozen=True)
class StudyWindow:
    start: datetime
    end: datetime

    def __post_init__(self) -> None:
        if self.start.utcoffset() is None or self.end.utcoffset() is None:
            raise ValueError("El intervalo requiere zona horaria.")
        if self.start >= self.end:
            raise ValueError("El inicio debe ser anterior al fin.")

    def contains(self, other: "StudyWindow") -> bool:
        return self.start <= other.start and other.end <= self.end


@dataclass(frozen=True)
class PlanningActivity:
    activity_id: UUID
    due_at: datetime
    estimated_minutes: int


@dataclass(frozen=True)
class StudyBlock:
    activity_id: UUID
    window: StudyWindow


def remaining_study_windows(
    availability: list[StudyWindow],
    horizon: StudyWindow,
    completed: list[StudyWindow],
) -> list[StudyWindow]:
    """Keep the time inside the horizon and reserve previously completed blocks."""
    remaining: list[StudyWindow] = []
    completed = sorted(completed, key=lambda window: window.start)
    for slot in availability:
        cursor = max(slot.start, horizon.start)
        end = min(slot.end, horizon.end)
        for block in completed:
            if block.end <= cursor:
                continue
            if block.start >= end or cursor >= end:
                break
            if cursor < block.start:
                remaining.append(StudyWindow(start=cursor, end=block.start))
            cursor = max(cursor, block.end)
        if cursor < end:
            remaining.append(StudyWindow(start=cursor, end=end))
    return remaining


def validate_study_plan(
    activities: list[PlanningActivity],
    availability: list[StudyWindow],
    horizon: StudyWindow,
    proposed_blocks: list[StudyBlock],
) -> tuple[list[StudyBlock], dict[UUID, str]]:
    """Accept only valid blocks and identify activities still needing study time."""
    by_id = {activity.activity_id: activity for activity in activities}
    assigned = dict.fromkeys(by_id, 0.0)
    accepted: list[StudyBlock] = []
    for block in sorted(proposed_blocks, key=lambda item: item.window.start):
        activity = by_id.get(block.activity_id)
        window = block.window
        if activity is None or window.end > activity.due_at or not horizon.contains(window):
            continue
        if not any(slot.contains(window) for slot in availability):
            continue
        if accepted and window.start < accepted[-1].window.end:
            continue
        minutes = (window.end - window.start).total_seconds() / 60
        if assigned[block.activity_id] + minutes > activity.estimated_minutes:
            continue
        accepted.append(block)
        assigned[block.activity_id] += minutes

    pending = {
        activity.activity_id: "INSUFFICIENT_AVAILABILITY"
        for activity in activities
        if assigned[activity.activity_id] < activity.estimated_minutes
    }
    return accepted, pending


def allocate_study_time(
    activities: list[PlanningActivity],
    availability: list[StudyWindow],
    horizon: StudyWindow,
) -> tuple[list[StudyBlock], dict[UUID, str]]:
    """Allocate available minutes in deadline order, using each interval only once."""
    windows = remaining_study_windows(availability, horizon, [])
    windows.sort(key=lambda window: window.start)
    merged: list[StudyWindow] = []
    for window in windows:
        if merged and window.start <= merged[-1].end:
            previous = merged.pop()
            merged.append(StudyWindow(previous.start, max(previous.end, window.end)))
        else:
            merged.append(window)

    normalized_availability = list(merged)
    blocks: list[StudyBlock] = []
    for activity in sorted(activities, key=lambda item: (item.due_at, str(item.activity_id))):
        remaining = activity.estimated_minutes
        next_windows: list[StudyWindow] = []
        for window in merged:
            end = min(window.end, activity.due_at)
            minutes = min(remaining, int((end - window.start).total_seconds() // 60))
            if minutes <= 0:
                next_windows.append(window)
                continue
            block_end = window.start + timedelta(minutes=minutes)
            blocks.append(StudyBlock(activity.activity_id, StudyWindow(window.start, block_end)))
            remaining -= minutes
            if block_end < window.end:
                next_windows.append(StudyWindow(block_end, window.end))
        merged = next_windows
    return validate_study_plan(activities, normalized_availability, horizon, blocks)
