import { useExecutionPolling } from "../hooks/useExecutionPolling";
import { ExecutionStage } from "./ExecutionStage";
import { StudyCalendar } from "./StudyCalendar";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  getLatestStudyPlan,
  getStudyPlan,
  setStudyBlockCompletion,
  startPlanningRun,
} from "../api/client";
import type {
  AvailabilityWindow,
  Course,
  ExecutionStatus,
  ExtractionExecution,
  StudyPlan,
} from "../types/api";
import { localDateValue, shiftLocalDay } from "../utils/studyDates";
import "./StudyWorkflow.css";

interface PlanningSectionProps {
  token: string;
  course: Course | null;
  visible: boolean;
  availability: AvailabilityWindow[] | null;
  onGoToCourses: () => void;
  onGoToAvailability: () => void;
  onGoToSyllabus: () => void;
}

const EXECUTION_STATUS_LABELS: Record<ExecutionStatus, string> = {
  pending: "En cola",
  running: "Generando cronograma",
  completed: "Completado",
  failed: "Con error",
};

function periodFromToday(days: number) {
  const today = new Date();
  return { start: localDateValue(today), end: localDateValue(shiftLocalDay(today, days - 1)) };
}

export function PlanningSection({
  token,
  course,
  visible,
  availability,
  onGoToCourses,
  onGoToAvailability,
  onGoToSyllabus,
}: PlanningSectionProps) {
  const [periodByCourse, setPeriodByCourse] = useState<Record<string, { start: string; end: string }>>({});
  const [executionsByCourse, setExecutionsByCourse] = useState<
    Record<string, ExtractionExecution>
  >({});
  const [plansByCourse, setPlansByCourse] = useState<
    Record<string, StudyPlan>
  >({});
  const [loadedCourses, setLoadedCourses] = useState<Record<string, boolean>>({});
  const [startingByCourse, setStartingByCourse] = useState<
    Record<string, boolean>
  >({});
  const [errorByCourse, setErrorByCourse] = useState<
    Record<string, string | null>
  >({});
  const planView = useRef<HTMLDivElement>(null);
  const planEditor = useRef<HTMLFormElement>(null);
  const [savingBlock, setSavingBlock] = useState<string | null>(null);
  const [progressError, setProgressError] = useState<{ courseId: string; message: string } | null>(null);

  const courseId = course?.id ?? null;
  const studyPlan = courseId ? (plansByCourse[courseId] ?? null) : null;
  const today = new Date();
  const defaultPeriod = studyPlan
    ? {
      start: localDateValue(new Date(studyPlan.horizon_start)),
      end: localDateValue(new Date(Date.parse(studyPlan.horizon_end) - 1)),
    } : periodFromToday(7);
  const period = (courseId && periodByCourse[courseId]) || defaultPeriod;
  const startDate = new Date(`${period.start}T00:00`);
  const endDate = shiftLocalDay(new Date(`${period.end}T00:00`), 1);
  const rangeValid = startDate < endDate;
  const availableCount = rangeValid && availability
    ? availability.filter((item) => Date.parse(item.start_at) < endDate.getTime()
      && Date.parse(item.end_at) > startDate.getTime()).length
    : null;
  const planningExecution = courseId
    ? (executionsByCourse[courseId] ?? null)
    : null;
  const startingPlan = courseId ? Boolean(startingByCourse[courseId]) : false;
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
          setPlansByCourse((previous) => ({ ...previous, [courseId]: plan }));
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
        setPlansByCourse((previous) => ({ ...previous, [courseId]: plan }));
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
      </div>
    );
  }

  async function handleStartPlanning(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!courseId || savingBlock) return;

    setErrorByCourse((prev) => ({ ...prev, [courseId]: null }));

    if (!rangeValid) {
      setErrorByCourse((prev) => ({
        ...prev,
        [courseId]: "Elige una fecha de fin igual o posterior al inicio.",
      }));
      return;
    }

    setStartingByCourse((prev) => ({ ...prev, [courseId]: true }));

    try {
      const execution = await startPlanningRun(token, {
        course_id: courseId,
        horizon_start: startDate.toISOString(),
        horizon_end: endDate.toISOString(),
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

  const generating = startingPlan || planningExecution?.status === "pending" || planningExecution?.status === "running";

  async function handleCompletion(blockId: string, completed: boolean) {
    if (!courseId || !studyPlan || savingBlock || generating) return;
    setSavingBlock(blockId);
    setProgressError(null);
    try {
      const updated = await setStudyBlockCompletion(token, studyPlan.id, blockId, completed);
      setPlansByCourse((previous) => ({ ...previous, [courseId]: updated }));
    } catch (err) {
      setProgressError({
        courseId, message: err instanceof Error ? err.message : "No se pudo guardar tu progreso.",
      });
    } finally {
      setSavingBlock(null);
    }
  }

  function setPeriod(next: { start: string; end: string }) {
    if (!courseId) return;
    setPeriodByCourse((previous) => ({ ...previous, [courseId]: next }));
    setErrorByCourse((previous) => ({ ...previous, [courseId]: null }));
  }

  const planPanel = (
    <div key="plan" ref={planView} tabIndex={-1} aria-label="Plan de estudio">
      <StudyCalendar key={courseId} plan={studyPlan} loading={canLoadLatest}
        savingBlock={savingBlock} completionDisabled={generating}
        completionError={progressError?.courseId === courseId ? progressError.message : null}
        onCompletion={(blockId, completed) => void handleCompletion(blockId, completed)}
        onGoToAvailability={onGoToAvailability}
        onGoToEditor={(period) => {
          if (period) setPeriod({ start: localDateValue(period.from), end: localDateValue(period.until) });
          planEditor.current?.focus({ preventScroll: true });
          planEditor.current?.scrollIntoView();
        }}
      />
    </div>
  );

  return (
    <div className="panel-grid">
      {studyPlan && planPanel}
      <div className="card study-workflow">
        <div className="card-header">
          <div>
            <span className="badge badge--teal">{course.code}</span>
            <h2 className="card-title card-title--spaced">
              Cronograma de estudio · {course.name}
            </h2>
            <p className="card-subtitle">
              Elige qué días quieres planificar. Usaremos tus horarios guardados y las actividades del curso que confirmaste.
            </p>
          </div>
        </div>

        {error && (
          <div className="alert alert--error alert--mb" role="alert">
            {error}
          </div>
        )}

        <form
          ref={planEditor}
          tabIndex={-1}
          aria-label="Configurar cronograma"
          className="form-stack"
          onSubmit={(e) => void handleStartPlanning(e)}
        >
          <fieldset className="study-fields form-stack" disabled={generating}>
            <legend className="section-title">Período de estudio</legend>
            <div className="btn-row">
              {[
                { label: "Hoy", preset: periodFromToday(1) },
                { label: "Próximos 7 días", preset: periodFromToday(7) },
                { label: "Próximos 14 días", preset: periodFromToday(14) },
                {
                  label: "Este mes",
                  preset: {
                    start: localDateValue(new Date(today.getFullYear(), today.getMonth(), 1)),
                    end: localDateValue(new Date(today.getFullYear(), today.getMonth() + 1, 0)),
                  },
                },
              ].map(({ label, preset }) => {
                const selected = period.start === preset.start && period.end === preset.end;
                return (
                  <button key={label} type="button"
                    className={`btn btn-sm ${selected ? "btn-navy" : "btn-secondary"}`}
                    aria-pressed={selected} onClick={() => setPeriod(preset)}>
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="study-range-grid">
              <label className="form-field">
                <span className="form-label">Desde el día</span>
                <input className="form-input" type="date" required value={period.start}
                  onChange={(event) => setPeriod({ ...period, start: event.target.value })} />
              </label>
              <label className="form-field">
                <span className="form-label">Hasta el día</span>
                <input className="form-input" type="date" min={period.start} required value={period.end}
                  onChange={(event) => setPeriod({ ...period, end: event.target.value })} />
              </label>
            </div>
          </fieldset>

          <div className="study-period-check">
            {availableCount !== null && (
              <p role="status">{availableCount === 0
                ? "No tienes horarios guardados en estas fechas."
                : `${availableCount} ${availableCount === 1 ? "horario disponible" : "horarios disponibles"} en estas fechas.`}</p>
            )}
            <div className="btn-row">
              <button type="button" className="btn btn-secondary btn-sm" onClick={onGoToAvailability}>
                {availableCount === 0 ? "Agregar horarios" : "Ver disponibilidad"}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onGoToSyllabus}>
                Revisar actividades
              </button>
            </div>
          </div>

          <div className="btn-row">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={generating || savingBlock !== null}
            >
              {generating ? "Generando…" : studyPlan ? "Recalcular cronograma" : "Generar cronograma"}
            </button>
            {studyPlan && (
              <button type="button" className="btn btn-secondary"
                onClick={() => {
                  planView.current?.focus({ preventScroll: true });
                  planView.current?.scrollIntoView();
                }}>
                Ver plan
              </button>
            )}
          </div>
        </form>

        {planningExecution && (
          <div
            className={`alert alert--mt ${
              planningExecution.status === "failed"
                ? "alert--error"
                : planningExecution.status === "completed"
                  ? "alert--success"
                  : "alert--info"
            }`}
            role="status"
          >
            <strong>Estado:</strong>{" "}
            {EXECUTION_STATUS_LABELS[planningExecution.status]}
            <ExecutionStage execution={planningExecution} />
            {planningExecution.error_message && (
              <p className="alert-detail">
                {planningExecution.error_message}
              </p>
            )}
          </div>
        )}
      </div>

      {!studyPlan && planPanel}
    </div>
  );
}
