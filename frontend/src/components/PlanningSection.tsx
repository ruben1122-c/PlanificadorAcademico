import { useExecutionPolling } from "../hooks/useExecutionPolling";
import { ExecutionStage } from "./ExecutionStage";
import { StudyCalendar } from "./StudyCalendar";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  getAvailability,
  getLatestGlobalStudyPlan,
  getStudyPlan,
  setStudyBlockCompletion,
  startGlobalPlanningRun,
} from "../api/client";
import type {
  AvailabilityWindow,
  Course,
  ExecutionStatus,
  ExtractionExecution,
  StudyPlan,
} from "../types/api";
import { formatDuration } from "../utils/studyDates";
import "./StudyWorkflow.css";
import type { StudyRequirement } from "../hooks/useStudyRequirements";

interface PlanningSectionProps {
  token: string;
  course: Course | null;
  visible: boolean;
  availability: AvailabilityWindow[] | null;
  requirements: { requirements: StudyRequirement[] | null; dates: string[]; error: boolean; retry: () => void };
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

export function PlanningSection({
  token,
  course,
  visible,
  availability,
  requirements,
  onGoToCourses,
  onGoToAvailability,
  onGoToSyllabus,
}: PlanningSectionProps) {
  const [calendarViewByCourse, setCalendarViewByCourse] = useState<Record<string, "day" | "week" | "month">>({});
  const [loadedAvailability, setLoadedAvailability] = useState<AvailabilityWindow[] | null>(availability);
  const [availabilityStatus, setAvailabilityStatus] = useState<"loading" | "loaded" | "error">(availability === null ? "loading" : "loaded");
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);
  const [availabilityRetry, setAvailabilityRetry] = useState(0);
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
  const [editorOpen, setEditorOpen] = useState(false);
  const [progressError, setProgressError] = useState<{ courseId: string; message: string } | null>(null);

  const courseId = "global";
  const studyPlan = plansByCourse[courseId] ?? null;
  const selectedAvailability = availability ?? loadedAvailability;
  const validWindows = (selectedAvailability ?? []).flatMap((item) => {
    const start = Date.parse(item.start_at);
    const end = Date.parse(item.end_at);
    return Number.isFinite(start) && Number.isFinite(end) && end > start ? [{ start, end }] : [];
  });
  const availableCount = validWindows.length;
  const availableMinutes = validWindows.reduce((total, window) => total + (window.end - window.start) / 60_000, 0);
  // Include every confirmed deadline, even when no availability precedes it.
  const deadlines = requirements.dates.map((value) => Date.parse(value)).filter(Number.isFinite);
  const startDate = availableCount ? new Date(Math.min(...validWindows.map((window) => window.start), ...deadlines.map((deadline) => deadline - 1))) : null;
  const endDate = availableCount ? new Date(Math.max(...validWindows.map((window) => window.end), ...deadlines.map((deadline) => deadline + 1))) : null;
  const availabilityReady = availabilityStatus === "loaded" && selectedAvailability !== null;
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
    void getLatestGlobalStudyPlan(token, controller.signal)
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

  useEffect(() => {
    if (availability !== null) {
      setLoadedAvailability(availability);
      setAvailabilityStatus("loaded");
      setAvailabilityError(null);
      return;
    }
    if (loadedAvailability !== null) {
      setAvailabilityStatus("loaded");
      return;
    }
    if (!visible) return;
    const controller = new AbortController();
    setAvailabilityStatus("loading");
    setAvailabilityError(null);
    void getAvailability(token, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setLoadedAvailability(result);
      setAvailabilityStatus("loaded");
    }).catch((err: unknown) => {
      if (controller.signal.aborted) return;
      setAvailabilityError(err instanceof Error ? err.message : "No se pudo cargar tu disponibilidad.");
      setAvailabilityStatus("error");
    });
    return () => controller.abort();
  }, [availability, availabilityRetry, loadedAvailability, token, visible]);

  useExecutionPolling(token, visible ? planningExecution : null, async (updated, signal) => {
    if (!courseId) return;
    try {
      if (updated.status === "completed" && updated.plan_id) {
        const plan = await getStudyPlan(token, updated.plan_id);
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

  if (!course) {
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

    if (!availabilityReady || !startDate || !endDate || requirements.requirements === null || requirements.error) {
      setErrorByCourse((prev) => ({
        ...prev,
        [courseId]: "Registra tu disponibilidad para generar un cronograma.",
      }));
      return;
    }

    setStartingByCourse((prev) => ({ ...prev, [courseId]: true }));

    try {
      const execution = await startGlobalPlanningRun(token, {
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

  const planPanel = (
    <div key="plan" ref={planView} tabIndex={-1} aria-label="Plan de estudio">
      <StudyCalendar key={courseId} plan={studyPlan} loading={canLoadLatest}
        initialView={courseId ? calendarViewByCourse[courseId] : undefined}
        onViewChange={(view) => {
          if (courseId) setCalendarViewByCourse((previous) => ({ ...previous, [courseId]: view }));
        }}
        savingBlock={savingBlock} completionDisabled={generating}
        completionError={progressError?.courseId === courseId ? progressError.message : null}
        onCompletion={(blockId, completed) => void handleCompletion(blockId, completed)}
        onGoToAvailability={onGoToAvailability}
        onGoToEditor={() => {
          setEditorOpen(true);
          window.setTimeout(() => {
            planEditor.current?.focus({ preventScroll: true });
            planEditor.current?.scrollIntoView();
          }, 0);
        }}
      />
    </div>
  );

  return (
    <div className="panel-grid planning-workspace">
      {studyPlan && !editorOpen && planPanel}
      <div className="card study-workflow">
        <div className="card-header">
          <div>
            <h2 className="card-title card-title--spaced">
              Cronograma general de estudio
            </h2>
            <p className="card-subtitle">
              Planifica las actividades confirmadas de todos tus cursos con tus horarios guardados.
            </p>
          </div>
        </div>

        {error && (
          <div className="alert alert--error alert--mb" role="alert">
            {error}
          </div>
        )}

        <details open={!studyPlan || editorOpen} onToggle={(event) => {
          if (studyPlan) setEditorOpen(event.currentTarget.open);
        }}>
        <summary className="section-title">{studyPlan ? "Recalcular cronograma" : "Generar cronograma"}</summary>
        <form
          ref={planEditor}
          tabIndex={-1}
          aria-label="Configurar cronograma"
          className="form-stack"
          onSubmit={(e) => void handleStartPlanning(e)}
        >
          {requirements.requirements === null && !requirements.error && <p role="status">Cargando actividades confirmadas…</p>}
          {requirements.error && <div role="status">
            <p>No se pudieron consultar las actividades confirmadas.</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={requirements.retry}>Reintentar</button>
          </div>}
          <p>Usaremos todas tus franjas guardadas para distribuir el estudio antes de cada evaluación.</p>

          <div className="study-period-check">
            {!availabilityReady && availabilityStatus === "loading" && <p role="status">Cargando disponibilidad…</p>}
            {availabilityStatus === "error" && <div className="study-period-status" role="alert">
              <p>No se pudo cargar tu disponibilidad. {availabilityError}</p>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAvailabilityRetry((value) => value + 1)}>Reintentar</button>
            </div>}
            {availabilityReady && selectedAvailability?.length === 0 && <p role="status">Registra tu disponibilidad para generar un cronograma</p>}
            {availabilityReady && availableCount > 0 && (
              <p role="status">{availableCount} {availableCount === 1 ? "franja disponible" : "franjas disponibles"} · {formatDuration(availableMinutes)} en total</p>
            )}
            <div className="btn-row">
              <button type="button" className="btn btn-secondary btn-sm" onClick={onGoToAvailability}>
                {availabilityReady && selectedAvailability?.length === 0 ? "Ir a Disponibilidad" : "Editar disponibilidad"}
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
              disabled={generating || savingBlock !== null || !availabilityReady || availableCount === 0 || requirements.requirements === null || requirements.error}
            >
              {generating ? "Generando…" : studyPlan ? "Recalcular cronograma" : "Generar cronograma"}
            </button>
            {studyPlan && (
              <button type="button" className="btn btn-secondary"
                onClick={() => {
                  setEditorOpen(false);
                  window.setTimeout(() => {
                    planView.current?.focus({ preventScroll: true });
                    planView.current?.scrollIntoView();
                  }, 0);
                }}>
                Ver plan
              </button>
            )}
          </div>
        </form>
        </details>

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

      {(!studyPlan || editorOpen) && planPanel}
    </div>
  );
}
