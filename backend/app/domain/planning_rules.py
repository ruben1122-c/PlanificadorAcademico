from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from uuid import UUID

STUDY_TIMEZONE = timezone(timedelta(hours=-5), "America/Lima")


def study_day(value: datetime) -> date:
    return value.astimezone(STUDY_TIMEZONE).date()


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
    title: str = ""
    activity_type: str = "other"
    course_code: str = ""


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


def _allocate_earliest(
    activities: list[PlanningActivity],
    availability: list[StudyWindow],
    horizon: StudyWindow,
) -> tuple[list[StudyBlock], dict[UUID, str]]:
    """Allocate available minutes in deadline order, using each interval only once."""
    windows = remaining_study_windows(availability, horizon, [])
    windows.sort(key=lambda window: window.start)
    merged: list[StudyWindow] = []
    for window in windows:
        if merged and window.start < merged[-1].end:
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


def allocate_study_time(
    activities: list[PlanningActivity],
    availability: list[StudyWindow],
    horizon: StudyWindow,
) -> tuple[list[StudyBlock], dict[UUID, str]]:
    """Prefer short sessions across days near deadlines, relaxing limits if needed."""
    windows: list[StudyWindow] = []
    for window in remaining_study_windows(availability, horizon, []):
        cursor = window.start
        while cursor < window.end:
            local = cursor.astimezone(STUDY_TIMEZONE)
            midnight = (local + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
            end = min(window.end, midnight)
            windows.append(StudyWindow(cursor, end))
            cursor = end
    windows.sort(key=lambda item: item.start)
    remaining = {activity.activity_id: activity.estimated_minutes for activity in activities}
    daily_total: dict[date, float] = {}
    activity_days: dict[tuple[UUID, date], float] = {}
    blocks: list[StudyBlock] = []
    ordered = sorted(activities, key=lambda item: (item.due_at, str(item.activity_id)))

    # Preferences are soft: if necessary, a second pass can use more time per day.
    for daily_limit, activity_limit in ((180, 60), (None, None)):
        for activity in ordered:
            preferred_days = max(7, min(28, ((activity.estimated_minutes + 59) // 60) * 2))
            due_day = study_day(activity.due_at)
            while remaining[activity.activity_id] > 0:
                choices = []
                for index in range(len(windows) - 1, -1, -1):
                    window = windows[index]
                    end = min(window.end, activity.due_at)
                    if end <= window.start:
                        continue
                    day = study_day(end - timedelta(microseconds=1))
                    allowed_day = float("inf") if daily_limit is None else daily_limit - daily_total.get(day, 0)
                    allowed_activity = float("inf") if activity_limit is None else activity_limit - activity_days.get((activity.activity_id, day), 0)
                    minutes = min(remaining[activity.activity_id], 60, allowed_day, allowed_activity,
                                  int((end - window.start).total_seconds() // 60))
                    if minutes > 0:
                        days_before = max(0, (due_day - day).days)
                        band = 0 if days_before < preferred_days else 1 + (days_before - preferred_days) // 7
                        choices.append((band, daily_total.get(day, 0), activity_days.get((activity.activity_id, day), 0),
                                        -end.timestamp(), index, end, day, int(minutes)))
                if not choices:
                    break
                _, _, _, _, index, end, day, minutes = min(choices)
                window = windows.pop(index)
                start = end - timedelta(minutes=minutes)
                if window.start < start:
                    windows.insert(index, StudyWindow(window.start, start))
                    index += 1
                if end < window.end:
                    windows.insert(index, StudyWindow(end, window.end))
                blocks.append(StudyBlock(activity.activity_id, StudyWindow(start, end)))
                remaining[activity.activity_id] -= minutes
                daily_total[day] = daily_total.get(day, 0) + minutes
                activity_days[(activity.activity_id, day)] = activity_days.get((activity.activity_id, day), 0) + minutes

    balanced, pending = validate_study_plan(activities, availability, horizon, blocks)
    earliest, earliest_pending = _allocate_earliest(activities, availability, horizon)
    duration = lambda items: sum((item.window.end - item.window.start).total_seconds() for item in items)
    return (earliest, earliest_pending) if duration(earliest) > duration(balanced) else (balanced, pending)
