import { useEffect, useState } from "react";
import { getCourseSyllabusStatus, getDocumentActivities } from "../api/client";
import { localDateValue, shiftLocalDay } from "../utils/studyDates";

export interface SuggestedStudyPeriod {
  courseId: string;
  start: string;
  first: string;
  end: string;
}

export function useSuggestedStudyPeriod(token: string | null, courseId: string | null, visible: boolean) {
  const [result, setResult] = useState<SuggestedStudyPeriod | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!token || !courseId || !visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    setResult(null);
    setError(null);
    setLoading(true);
    void (async () => {
      try {
        const status = await getCourseSyllabusStatus(token, courseId, signal);
        if (!status.document || !status.completed_execution_id) return;
        const data = await getDocumentActivities(token, status.document.id, signal);
        const dates = data.activities
          .filter((activity) => activity.execution_id === status.completed_execution_id
            && (activity.review_status === "approved" || activity.review_status === "edited")
            && activity.due_at && activity.estimated_minutes && activity.estimated_minutes > 0)
          .map((activity) => new Date(activity.due_at as string))
          .filter((date) => Number.isFinite(date.getTime()))
          .sort((a, b) => a.getTime() - b.getTime());
        if (!signal.aborted && dates.length) {
          const first = dates[0];
          setResult({
            courseId,
            start: localDateValue(shiftLocalDay(first, -7)),
            first: localDateValue(first),
            end: localDateValue(dates[dates.length - 1]),
          });
        }
      } catch (err) {
        if (!signal.aborted) setError(err instanceof Error ? err.message : "No se pudieron consultar las evaluaciones.");
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [token, courseId, visible]);

  return { suggestion: result?.courseId === courseId ? result : null, loading, error };
}
