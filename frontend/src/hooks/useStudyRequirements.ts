import { useEffect, useState } from "react";
import { getCourseSyllabusStatus, getDocumentActivities, getLatestStudyPlan } from "../api/client";
import type { Course } from "../types/api";

export interface StudyRequirement {
  id: string;
  title: string;
  course: string;
  dueAt: string;
  minutes: number;
}

export function useStudyRequirements(token: string | null, courses: Course[], visible: boolean) {
  const [requirements, setRequirements] = useState<StudyRequirement[] | null>(null);
  const [completedWindows, setCompletedWindows] = useState<{ start: string; end: string }[]>([]);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!token || !visible) return;
    const controller = new AbortController();
    setRequirements(null);
    setError(false);
    void Promise.all(courses.map(async (course) => {
      const [status, plan] = await Promise.all([
        getCourseSyllabusStatus(token, course.id, controller.signal),
        getLatestStudyPlan(token, course.id, controller.signal),
      ]);
      if (!status.document || !status.completed_execution_id) return { activities: [], completed: [] };
      const result = await getDocumentActivities(token, status.document.id, controller.signal);
      const completed = new Map((plan?.activities ?? []).map((item) => [item.id, item.completed_minutes ?? 0]));
      const activities = result.activities.flatMap((activity) => {
        if (activity.execution_id !== status.completed_execution_id
          || !["approved", "edited"].includes(activity.review_status)
          || !activity.due_at || !activity.estimated_minutes
          || !Number.isFinite(Date.parse(activity.due_at))) return [];
        const minutes = Math.max(0, activity.estimated_minutes - (completed.get(activity.id) ?? 0));
        return minutes ? [{ id: activity.id, title: activity.title, course: course.code,
          dueAt: activity.due_at, minutes }] : [];
      });
      const eligibleIds = new Set(result.activities.filter((item) => item.execution_id === status.completed_execution_id
        && ["approved", "edited"].includes(item.review_status)).map((item) => item.id));
      const completedBlocks = [...(plan?.blocks ?? []), ...(plan?.previous_completed_blocks ?? [])]
        .filter((block) => block.completed_at && eligibleIds.has(block.activity_id))
        .map((block) => ({ id: block.id, start: block.start_at, end: block.end_at }));
      return { activities, completed: completedBlocks };
    })).then((items) => {
      if (!controller.signal.aborted) {
        setRequirements(items.flatMap((item) => item.activities));
        setCompletedWindows(Array.from(new Map(items.flatMap((item) => item.completed).map((item) => [item.id, item])).values()));
      }
    }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [token, courses, visible, retry]);

  return { requirements, completedWindows, error, retry: () => setRetry((value) => value + 1) };
}
