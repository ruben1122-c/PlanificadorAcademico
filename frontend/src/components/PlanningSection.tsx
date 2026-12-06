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
import { formatDuration, localDateFromValue, localDateValue, shiftLocalDay, weekStart } from "../utils/studyDates";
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

function periodForWeek(offset: number) {
  const start = shiftLocalDay(weekStart(new Date()), offset * 7);
  return { start: localDateValue(start), end: localDateValue(shiftLocalDay(start, 6)) };
}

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
  const [periodByCourse, setPeriodByCourse] = useState<Record<string, { start: string; end: string }>>({});
  const [customPeriodByCourse, setCustomPeriodByCourse] = useState<Record<string, boolean>>({});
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
  const deadlines = requirements.dates.map((date) => new Date(date))
    .filter((date) => Number.isFinite(date.getTime())).sort((a, b) => a.getTime() - b.getTime());
  const first = deadlines[0];
  const last = deadlines[deadlines.length - 1];
  const suggestion = first && last ? {
    start: localDateValue(shiftLocalDay(first, -7)), first: localDateValue(first), end: localDateValue(last),
  } : null;
  const studyPlan = courseId ? (plansByCourse[courseId] ?? null) : null;
  const defaultPeriod = studyPlan
    ? {
      start: localDateValue(new Date(studyPlan.horizon_start)),
      end: localDateValue(new Date(Date.parse(studyPlan.horizon_end) - 1)),
  } : suggestion
    ? { start: suggestion.start, end: suggestion.end }
    : periodForWeek(0);
  const period = (courseId && periodByCourse[courseId]) || defaultPeriod;
  const startDate = localDateFromValue(period.start);
  const endDate = shiftLocalDay(localDateFromValue(period.end), 1);
  const rangeValid = startDate < endDate;
  const selectedAvailability = availability ?? loadedAvailability;
  const overlappingAvailability = rangeValid && selectedAvailability
    ? selectedAvailability.flatMap((item) => {
      const start = Math.max(Date.parse(item.start_at), startDate.getTime());
      const end = Math.min(Date.parse(item.end_at), endDate.getTime());
      return end > start ? [{ start, end }] : [];
    }) : [];
  const availableCount = overlappingAvailability.length;
  const availableMinutes = overlappingAvailability.reduce((total, window) => total + (window.end - window.start) / 60_000, 0);
  const availabilityReady = availabilityStatus === "loaded" && selectedAvailability !== null;
  const presets = [
    { label: "Esta semana", value: periodForWeek(0) },
    { label: "Próxima semana", value: periodForWeek(1) },
  ];
  const isPreset = presets.some(({ value }) => value.start === period.start && value.end === period.end);
  const showCustomDates = courseId ? (customPeriodByCourse[courseId] ?? !isPreset) : false;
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

    if (!rangeValid) {
      setErrorByCourse((prev) => ({
        ...prev,
        [courseId]: "Elige una fecha de fin igual o posterior al inicio.",
      }));
      return;
    }

    if (!availabilityReady || availableCount === 0) {
      setErrorByCourse((prev) => ({
        ...prev,
        [courseId]: "No hay horarios de disponibilidad dentro del período elegido. Ajusta el período o registra tu disponibilidad.",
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

  function setPeriod(next: { start: string; end: string }, custom = false) {
    if (!courseId) return;
    setPeriodByCourse((previous) => ({ ...previous, [courseId]: next }));
    setCustomPeriodByCourse((previous) => ({ ...previous, [courseId]: custom }));
    setErrorByCourse((previous) => ({ ...previous, [courseId]: null }));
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
        onGoToEditor={(period) => {
          if (period) setPeriod({ start: localDateValue(period.from), end: localDateValue(period.until) }, true);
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
    <div className="panel-grid">
      {studyPlan && planPanel}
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
        <summary className="section-title">{studyPlan ? "Configurar o recalcular cronograma" : "Configurar cronograma"}</summary>
        <form
          ref={planEditor}
          tabIndex={-1}
          aria-label="Configurar cronograma"
          className="form-stack"
          onSubmit={(e) => void handleStartPlanning(e)}
        >
          <fieldset className="study-fields form-stack" disabled={generating}>
            <legend className="section-title">Período de estudio</legend>
            {requirements.requirements === null && !requirements.error && <p role="status">Consultando fechas de las evaluaciones…</p>}
            {requirements.error && <div role="status">
              <p>No se pudieron consultar las fechas sugeridas. Puedes elegir el período manualmente.</p>
              <button type="button" className="btn btn-secondary btn-sm" onClick={requirements.retry}>Reintentar</button>
            </div>}
            {suggestion && <div className="study-period-check">
              <p>Primera evaluación: {localDateFromValue(suggestion.first).toLocaleDateString("es-PE")}.
                Período sugerido: {localDateFromValue(suggestion.start).toLocaleDateString("es-PE")} al {localDateFromValue(suggestion.end).toLocaleDateString("es-PE")}.</p>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
                if (suggestion) setPeriod({ start: suggestion.start, end: suggestion.end }, true);
              }}>Usar período sugerido</button>
            </div>}
            <div className="btn-row">
              {[
                ...presets,
                { label: "Elegir fechas", value: period },
              ].map(({ label, value }) => {
                const selected = label === "Elegir fechas"
                  ? showCustomDates
                  : !showCustomDates && period.start === value.start && period.end === value.end;
                return (
                  <button key={label} type="button"
                    className={`btn btn-sm ${selected ? "btn-navy" : "btn-secondary"}`}
                    aria-pressed={selected} onClick={() => label === "Elegir fechas"
                      ? setPeriod(period, true) : setPeriod(value)}>
                    {label}
                  </button>
                );
              })}
            </div>
            {showCustomDates && <div className="study-range-grid">
              <label className="form-field">
                <span className="form-label">Desde (incluido)</span>
                <input className="form-input" type="date" required value={period.start}
                  onChange={(event) => setPeriod({ ...period, start: event.target.value }, true)} />
              </label>
              <label className="form-field">
                <span className="form-label">Hasta (incluido)</span>
                <input className="form-input" type="date" min={period.start} required value={period.end}
                  onChange={(event) => setPeriod({ ...period, end: event.target.value }, true)} />
              </label>
            </div>}
          </fieldset>

          <div className="study-period-check">
            {!availabilityReady && availabilityStatus === "loading" && <p role="status">Cargando disponibilidad…</p>}
            {availabilityStatus === "error" && <div className="study-period-status" role="alert">
              <p>No se pudo cargar tu disponibilidad. {availabilityError}</p>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAvailabilityRetry((value) => value + 1)}>Reintentar</button>
            </div>}
            {availabilityReady && selectedAvailability?.length === 0 && <p role="status">Registra tu disponibilidad para generar un cronograma</p>}
            {availabilityReady && (selectedAvailability?.length ?? 0) > 0 && availableCount === 0 && (
              <p role="status">No tienes horas disponibles para estas fechas</p>
            )}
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
              disabled={generating || savingBlock !== null || !availabilityReady || availableCount === 0}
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

      {!studyPlan && planPanel}
    </div>
  );
}
