import { useExecutionPolling } from "../hooks/useExecutionPolling";
import { ExecutionStage } from "./ExecutionStage";
import { StudyCalendar } from "./StudyCalendar";
import { useEffect, useState, type FormEvent } from "react";
import {
  getLatestStudyPlan,
  getStudyPlan,
  startPlanningRun,
} from "../api/client";
import type {
  Course,
  ExecutionStatus,
  ExtractionExecution,
  StudyPlan,
} from "../types/api";

interface PlanningSectionProps {
  token: string;
  course: Course | null;
  visible: boolean;
  onGoToCourses: () => void;
  onGoToAvailability: () => void;
}

const EXECUTION_STATUS_LABELS: Record<ExecutionStatus, string> = {
  pending: "En cola",
  running: "Generando cronograma",
  completed: "Completado",
  failed: "Con error",
};

function toIsoWithLocalOffset(localValue: string): string | null {
  const trimmed = localValue.trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${trimmed}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function PlanningSection({
  token,
  course,
  visible,
  onGoToCourses,
  onGoToAvailability,
}: PlanningSectionProps) {
  const [horizonStartByCourse, setHorizonStartByCourse] = useState<
    Record<string, string>
  >({});
  const [horizonEndByCourse, setHorizonEndByCourse] = useState<
    Record<string, string>
  >({});
  const [executionsByCourse, setExecutionsByCourse] = useState<
    Record<string, ExtractionExecution>
  >({});
  const [plansByCourse, setPlansByCourse] = useState<
    Record<string, { plan: StudyPlan; generated: boolean }>
  >({});
  const [loadedCourses, setLoadedCourses] = useState<Record<string, boolean>>({});
  const [startingByCourse, setStartingByCourse] = useState<
    Record<string, boolean>
  >({});
  const [errorByCourse, setErrorByCourse] = useState<
    Record<string, string | null>
  >({});

  const courseId = course?.id ?? null;
  const horizonStart = courseId ? (horizonStartByCourse[courseId] ?? "") : "";
  const horizonEnd = courseId ? (horizonEndByCourse[courseId] ?? "") : "";
  const planningExecution = courseId
    ? (executionsByCourse[courseId] ?? null)
    : null;
  const calendarPlan = courseId ? plansByCourse[courseId] : undefined;
  const studyPlan = calendarPlan?.plan ?? null;
  const startingPlan = courseId ? Boolean(startingByCourse[courseId]) : false;
  const generatedPlan = calendarPlan?.generated ? studyPlan : null;
  const error = courseId ? (errorByCourse[courseId] ?? null) : null;
  const latestLoaded = courseId ? Boolean(loadedCourses[courseId]) : false;
  const canLoadLatest = visible && !latestLoaded && !studyPlan && !startingPlan
    && planningExecution?.status !== "pending" && planningExecution?.status !== "running";

  useEffect(() => {
    if (!canLoadLatest || !courseId) return;
    const controller = new AbortController();
    void getLatestStudyPlan(token, courseId, controller.signal)
      .then((plan) => {
        if (!controller.signal.aborted && plan) {
          setPlansByCourse((previous) => ({ ...previous, [courseId]: { plan, generated: false } }));
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setErrorByCourse((previous) => ({
            ...previous,
            [courseId]: err instanceof Error ? err.message : "No se pudo cargar el último cronograma.",
          }));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadedCourses((previous) => ({ ...previous, [courseId]: true }));
        }
      });
    return () => controller.abort();
  }, [canLoadLatest, courseId, token]);

  useExecutionPolling(token, visible ? planningExecution : null, async (updated, signal) => {
    if (!courseId) return;
    try {
      if (updated.status === "completed" && updated.plan_id) {
        const plan = await getStudyPlan(token, updated.plan_id, courseId);
        if (signal.aborted) return;
        setPlansByCourse((previous) => ({ ...previous, [courseId]: { plan, generated: true } }));
      }
      setErrorByCourse((previous) => ({ ...previous, [courseId]: null }));
    } finally {
      if (!signal.aborted) {
        setExecutionsByCourse((previous) => ({ ...previous, [courseId]: updated }));
      }
    }
  }, (message) => {
    if (courseId) setErrorByCourse((previous) => ({ ...previous, [courseId]: message }));
  });

  if (!course || !courseId) {
    return (
      <div className="panel-grid">
        <div className="card">
          <div className="empty-state">
            <p className="empty-state-title">No hay un curso activo</p>
            <p className="empty-state-text">
              Selecciona o crea un curso para generar su cronograma de estudio.
            </p>
            <button type="button" className="btn btn-primary" onClick={onGoToCourses}>
              Ir a Mis cursos
            </button>
          </div>
        </div>
        <StudyCalendar plan={null} loading={false} />
      </div>
    );
  }

  async function handleStartPlanning(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!courseId) return;

    setErrorByCourse((prev) => ({ ...prev, [courseId]: null }));

    const startIso = toIsoWithLocalOffset(horizonStart);
    const endIso = toIsoWithLocalOffset(horizonEnd);
    if (!startIso || !endIso || Date.parse(startIso) >= Date.parse(endIso)) {
      setErrorByCourse((prev) => ({
        ...prev,
        [courseId]: "Elige un inicio válido y un fin posterior.",
      }));
      return;
    }

    setStartingByCourse((prev) => ({ ...prev, [courseId]: true }));

    try {
      const execution = await startPlanningRun(token, {
        course_id: courseId,
        horizon_start: startIso,
        horizon_end: endIso,
      });
      setExecutionsByCourse((prev) => ({
        ...prev,
        [courseId]: execution,
      }));
    } catch (err) {
      setErrorByCourse((prev) => ({
        ...prev,
        [courseId]:
          err instanceof Error
            ? err.message
            : "Error iniciando la generación del plan",
      }));
    } finally {
      setStartingByCourse((prev) => ({ ...prev, [courseId]: false }));
    }
  }

  return (
    <div className="panel-grid">
      <div className="card">
        <div className="card-header">
          <div>
            <span className="badge badge--teal">{course.code}</span>
            <h2 className="card-title" style={{ marginTop: "0.35rem" }}>
              Cronograma de estudio — {course.name}
            </h2>
            <p className="card-subtitle">
              Genera bloques de estudio según tus actividades aprobadas y tu
              disponibilidad registrada.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onGoToAvailability}
          >
            Editar disponibilidad
          </button>
        </div>

        {error && (
          <div className="alert alert--error" role="alert" style={{ marginBottom: "1rem" }}>
            {error}
          </div>
        )}

        <form
          className="form-stack"
          onSubmit={(e) => void handleStartPlanning(e)}
        >
          <div className="form-grid-2">
            <div className="form-field">
              <label className="form-label" htmlFor="horizon-start">
                Inicio del horizonte
              </label>
              <input
                id="horizon-start"
                className="form-input"
                type="datetime-local"
                value={horizonStart}
                onChange={(e) =>
                  setHorizonStartByCourse((prev) => ({
                    ...prev,
                    [courseId]: e.target.value,
                  }))
                }
              />
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor="horizon-end">
                Fin del horizonte
              </label>
              <input
                id="horizon-end"
                className="form-input"
                type="datetime-local"
                value={horizonEnd}
                onChange={(e) =>
                  setHorizonEndByCourse((prev) => ({
                    ...prev,
                    [courseId]: e.target.value,
                  }))
                }
              />
            </div>
          </div>

          <div className="btn-row">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={startingPlan || planningExecution?.status === "pending" || planningExecution?.status === "running"}
            >
              {startingPlan ? "Iniciando..." : "Planificar estudio"}
            </button>
          </div>
        </form>

        {planningExecution && (
          <div
            className={`alert ${
              planningExecution.status === "failed"
                ? "alert--error"
                : planningExecution.status === "completed"
                  ? "alert--success"
                  : "alert--info"
            }`}
            role="status"
            style={{ marginTop: "1rem" }}
          >
            <strong>Estado:</strong>{" "}
            {EXECUTION_STATUS_LABELS[planningExecution.status]}
            <ExecutionStage execution={planningExecution} />
            {planningExecution.error_message && (
              <p style={{ margin: "0.4rem 0 0" }}>
                {planningExecution.error_message}
              </p>
            )}
          </div>
        )}
      </div>

      <StudyCalendar
        key={generatedPlan?.id ?? courseId}
        plan={studyPlan}
        loading={canLoadLatest}
        initialDate={generatedPlan?.horizon_start}
      />
    </div>
  );
}
