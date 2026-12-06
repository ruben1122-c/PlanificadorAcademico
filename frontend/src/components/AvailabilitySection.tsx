import { useEffect, useRef, useState, type FormEvent } from "react";
import { getAvailability, removeAvailability, updateAvailability } from "../api/client";
import type { AvailabilityIntervalPayload, AvailabilityWindow } from "../types/api";
import {
  clockMinutes, clockValue, formatDuration, localDateFromValue, localDateValue, localDayFormat,
  localTimeFormat, shiftLocalDay, weekStart,
} from "../utils/studyDates";
import { StudyTimePicker } from "./StudyTimePicker";
import { AvailabilityCalendar } from "./AvailabilityCalendar";
import { StudyWeek } from "./StudyWeek";
import type { StudyRequirement } from "../hooks/useStudyRequirements";
import "./StudyWorkflow.css";

interface AvailabilitySectionProps {
  token: string;
  windows: AvailabilityWindow[] | null;
  onAvailabilityChange: (windows: AvailabilityWindow[]) => void;
  onGoToSchedule?: () => void;
  studyRequirements: { requirements: StudyRequirement[] | null; dates: string[]; completedWindows: { start: string; end: string }[]; error: boolean; retry: () => void };
}

interface HourDraft {
  day: string;
  start: string;
  end: string;
  endDay: string;
}

function freshDraft(day = localDateValue(new Date())): HourDraft {
  return { day, start: "", end: "", endDay: "" };
}

const WEEKDAYS = [
  { id: 1, name: "Lunes" }, { id: 2, name: "Martes" }, { id: 3, name: "Miércoles" },
  { id: 4, name: "Jueves" }, { id: 5, name: "Viernes" }, { id: 6, name: "Sábado" },
  { id: 0, name: "Domingo" },
];
const DAY_MS = 86_400_000;

function dayDifference(start: string, end: string): number {
  return (Date.parse(end) - Date.parse(start)) / DAY_MS;
}

function dayWindows(windows: AvailabilityWindow[], date: Date) {
  const next = shiftLocalDay(date, 1);
  return windows.filter((window) => Date.parse(window.start_at) < next.getTime() && Date.parse(window.end_at) > date.getTime());
}

function repeatDates(start: Date, end: string, weekdays: number[]) {
  const dates: Date[] = [];
  if (!weekdays.length) return dates;
  const last = localDateFromValue(end);
  for (let day = start; day <= last; day = shiftLocalDay(day, 1)) {
    if (weekdays.includes(day.getDay())) dates.push(day);
  }
  return dates;
}

function groupByDay(windows: AvailabilityWindow[]) {
  const days = new Map<string, { date: Date; windows: AvailabilityWindow[] }>();
  for (const window of windows) {
    const date = new Date(window.start_at);
    const key = localDateValue(date);
    const day = days.get(key);
    if (day) day.windows.push(window);
    else days.set(key, { date, windows: [window] });
  }
  return Array.from(days.values());
}

function SavedHours({ windows, busy, onEdit, onRemove }: {
  windows: AvailabilityWindow[];
  busy: boolean;
  onEdit: (window: AvailabilityWindow) => void;
  onRemove: (window: AvailabilityWindow) => void;
}) {
  return (
    <div className="study-day-list">
      {groupByDay(windows).map(({ date, windows: dayWindows }) => (
        <section className="study-day" key={localDateValue(date)}>
          <h4>{localDayFormat.format(date)}</h4>
          <ul className="study-hours">
            {dayWindows.map((window) => {
              const start = new Date(window.start_at);
              const end = new Date(window.end_at);
              const sameDay = localDateValue(start) === localDateValue(end);
              const timeRange = `${localTimeFormat.format(start)} – ${sameDay ? "" : localDayFormat.format(end) + ", "}${localTimeFormat.format(end)}`;
              return (
                <li key={window.id}>
                  <div>
                    <strong>{timeRange}</strong>
                    <span>{formatDuration((end.getTime() - start.getTime()) / 60_000)}</span>
                  </div>
                  <div className="btn-row">
                    <button type="button" className="btn btn-secondary btn-sm" disabled={busy}
                      aria-label={`Editar horario de ${localDayFormat.format(start)}, ${timeRange}`}
                      onClick={() => onEdit(window)}>Editar</button>
                    <button type="button" className="btn btn-danger-outline btn-sm" disabled={busy}
                      aria-label={`Quitar horario de ${localDayFormat.format(start)}, ${timeRange}`}
                      onClick={() => onRemove(window)}>Quitar</button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function AvailabilitySection({ token, windows, onAvailabilityChange, onGoToSchedule, studyRequirements }: AvailabilitySectionProps) {
  const [draft, setDraft] = useState<HourDraft>(freshDraft);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [repeat, setRepeat] = useState(false);
  const [repeatDays, setRepeatDays] = useState<number[]>([]);
  const [repeatUntil, setRepeatUntil] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const startInput = useRef<HTMLInputElement>(null);
  const endWasChosen = useRef(false);
  const initializedSuggestion = useRef(false);
  const userSelectedDay = useRef(false);

  useEffect(() => {
    const dates = studyRequirements.dates.map((value) => new Date(value))
      .filter((date) => Number.isFinite(date.getTime())).sort((a, b) => a.getTime() - b.getTime());
    if (!dates.length || userSelectedDay.current || initializedSuggestion.current || editingId || draft.start || draft.end) return;
    initializedSuggestion.current = true;
    setDraft(freshDraft(localDateValue(shiftLocalDay(dates[0], -7))));
  }, [studyRequirements.dates, editingId, draft.start, draft.end]);

  useEffect(() => {
    const controller = new AbortController();
    void getAvailability(token, controller.signal).then((result) => {
      if (!controller.signal.aborted) onAvailabilityChange(result);
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) {
        setLoadError(err instanceof Error ? err.message : "No se pudieron cargar tus horarios.");
      }
    });
    return () => controller.abort();
  }, [loadAttempt, onAvailabilityChange, token]);

  function updateDraft(field: keyof HourDraft, value: string) {
    setDraft((previous) => {
      if (field === "start") {
        const startMinutes = value ? clockMinutes(value) : 0;
        const suggestedEnd = clockValue((startMinutes + 60) % 1440);
        const endDay = value && startMinutes + 60 >= 1440
          ? localDateValue(shiftLocalDay(localDateFromValue(previous.day), 1)) : "";
        return {
          ...previous,
          start: value,
          ...(!endWasChosen.current ? { end: value ? suggestedEnd : "", endDay: value ? endDay : "" } : {}),
        };
      }
      if (field === "end") endWasChosen.current = value !== "";
      return { ...previous, [field]: value };
    });
    setAnchor(null);
    setError(null);
    setMessage(null);
  }

  function chooseDate(date: Date) {
    userSelectedDay.current = true;
    const day = localDateValue(date);
    if (editingId && day !== draft.day) {
      setEditingId(null);
      endWasChosen.current = false;
      setDraft(freshDraft(day));
      setAnchor(null);
      setError(null);
      setMessage(null);
      return;
    }
    setDraft((previous) => ({
      ...previous,
      day,
      endDay: previous.endDay && previous.day
        ? localDateValue(shiftLocalDay(date, dayDifference(previous.day, previous.endDay))) : "",
    }));
    setAnchor(null);
    setError(null);
    setMessage(null);
  }

  function selectTime(start: number, end: number) {
    endWasChosen.current = true;
    setDraft((previous) => ({
      ...previous,
      start: clockValue(start),
      end: clockValue(end % 1440),
      endDay: end === 1440 ? localDateValue(shiftLocalDay(localDateFromValue(previous.day), 1)) : "",
    }));
    setError(null);
    setMessage(null);
  }

  function chooseDuration(minutes: number) {
    if (!draft.start) {
      setError("Elige primero la hora de inicio.");
      startInput.current?.focus();
      return;
    }
    const end = clockMinutes(draft.start) + minutes;
    endWasChosen.current = true;
    setDraft((previous) => ({
      ...previous,
      end: clockValue(end % 1440),
      endDay: end >= 1440 ? localDateValue(shiftLocalDay(localDateFromValue(previous.day), 1)) : "",
    }));
    setAnchor(null);
    setError(null);
    setMessage(null);
  }

  function handleEdit(window: AvailabilityWindow) {
    const start = new Date(window.start_at);
    const end = new Date(window.end_at);
    const day = localDateValue(start);
    endWasChosen.current = true;
    setDraft({
      day,
      start: localTimeFormat.format(start),
      end: localTimeFormat.format(end),
      endDay: localDateValue(end) === day ? "" : localDateValue(end),
    });
    setEditingId(window.id);
    setRepeat(false);
    setAnchor(null);
    setError(null);
    setMessage(null);
    startInput.current?.focus();
  }

  async function save(intervals: AvailabilityIntervalPayload[], removeId: string | null, feedback: string) {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const result = await updateAvailability(token, intervals, removeId);
      onAvailabilityChange(result);
      setMessage(feedback);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar el horario.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!windows || saving) return;
    const dates = repeat ? repeatedDates : [selectedDate];
    if (!dates.length) {
      setError("Marca al menos un día de la semana dentro del período de repetición.");
      return;
    }
    const others = windows.filter((window) => window.id !== editingId);
    const intervals: AvailabilityIntervalPayload[] = [];
    const endOffset = draft.endDay ? dayDifference(draft.day, draft.endDay) : 0;
    for (const date of dates) {
      const start = new Date(`${localDateValue(date)}T${draft.start}`);
      const end = new Date(`${localDateValue(shiftLocalDay(date, endOffset))}T${draft.end}`);
      if (!(end.getTime() > start.getTime())) {
        setError("La hora de fin debe ser posterior al inicio. Para continuar después de medianoche, elige el día de fin.");
        return;
      }
      if (localTimeFormat.format(start) !== draft.start || localTimeFormat.format(end) !== draft.end) {
        setError(`La hora elegida no existe en ${localDayFormat.format(date)} por el cambio de hora local.`);
        return;
      }
      const conflict = [...others, ...intervals].find((window) => start.getTime() < Date.parse(window.end_at) && end.getTime() > Date.parse(window.start_at));
      if (conflict) {
        const overlapAt = new Date(Math.max(start.getTime(), Date.parse(conflict.start_at)));
        const existingStart = new Date(conflict.start_at);
        const existingEnd = new Date(conflict.end_at);
        setError(`Conflicto el ${localDayFormat.format(overlapAt)}: intentas guardar ${localTimeFormat.format(start)}–${localTimeFormat.format(end)} y ya existe ${localTimeFormat.format(existingStart)}–${localTimeFormat.format(existingEnd)}. Corrige las horas o los días; no se guardó ninguna repetición.`);
        return;
      }
      intervals.push({ start_at: start.toISOString(), end_at: end.toISOString() });
    }
    const feedback = editingId ? "Horario actualizado."
      : intervals.length === 1 ? "Horario guardado." : `${intervals.length} horarios guardados.`;
    if (await save(intervals, editingId, feedback)) {
      endWasChosen.current = false;
      setEditingId(null);
      setDraft(freshDraft(draft.day));
      setRepeat(false);
      setAnchor(null);
    }
  }

  async function handleRemove(window: AvailabilityWindow) {
    if (!windows || saving || !globalThis.confirm("¿Quitar este horario de tu disponibilidad?")) return;
    await save([], window.id, "Horario eliminado.");
  }

  async function handleRemoveMany(ids: string[]): Promise<boolean> {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      onAvailabilityChange(await removeAvailability(token, ids));
      setMessage(`${ids.length} ${ids.length === 1 ? "horario eliminado" : "horarios eliminados"}. Recalcula el cronograma para actualizarlo.`);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudieron quitar los horarios.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  const sorted = [...(windows ?? [])].sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  const totalMinutes = sorted.reduce((sum, window) =>
    sum + (Date.parse(window.end_at) - Date.parse(window.start_at)) / 60_000, 0);
  const lastEnd = sorted.length ? new Date(Math.max(...sorted.map((window) => Date.parse(window.end_at)))) : null;
  const firstStart = sorted.length ? new Date(sorted[0].start_at) : null;
  const savedDates = new Set(sorted.map((window) => localDateValue(new Date(window.start_at)))).size;
  const selectedDate = localDateFromValue(draft.day || localDateValue(new Date()));
  const week = weekStart(selectedDate);
  const selectedWindows = dayWindows(sorted, selectedDate);
  const occupied = selectedWindows.filter((window) => window.id !== editingId).map((window) => ({
    start: Date.parse(window.start_at) < selectedDate.getTime() ? 0 : clockMinutes(localTimeFormat.format(new Date(window.start_at))),
    end: Date.parse(window.end_at) >= shiftLocalDay(selectedDate, 1).getTime() ? 1440 : clockMinutes(localTimeFormat.format(new Date(window.end_at))),
  }));
  const repeatedDates = repeat ? repeatDates(selectedDate, repeatUntil, repeatDays) : [];
  const startAt = draft.start ? new Date(`${draft.day}T${draft.start}`) : null;
  const endAt = draft.end ? new Date(`${draft.endDay || draft.day}T${draft.end}`) : null;
  const duration = startAt && endAt ? (endAt.getTime() - startAt.getTime()) / 60_000 : 0;
  const validDraft = Boolean(startAt && endAt && duration > 0 && (!repeat || (repeatUntil >= draft.day && repeatedDates.length > 0)));
  const requirements = [...(studyRequirements.requirements ?? [])].sort(
    (a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt),
  );
  let remainingWindows: { start: number; end: number }[] = [];
  for (const window of sorted) {
    const start = Date.parse(window.start_at);
    const end = Date.parse(window.end_at);
    if (end <= start) continue;
    const previous = remainingWindows[remainingWindows.length - 1];
    if (previous && start <= previous.end) previous.end = Math.max(previous.end, end);
    else remainingWindows.push({ start, end });
  }
  for (const block of studyRequirements.completedWindows) {
    const start = Date.parse(block.start);
    const end = Date.parse(block.end);
    remainingWindows = remainingWindows.flatMap((window) => {
      if (end <= window.start || start >= window.end) return [window];
      const pieces = [];
      if (start > window.start) pieces.push({ start: window.start, end: start });
      if (end < window.end) pieces.push({ start: end, end: window.end });
      return pieces;
    });
  }
  const missingRequirements = requirements.flatMap((activity) => {
    let missing = activity.minutes * 60_000;
    const deadline = Date.parse(activity.dueAt);
    for (const window of remainingWindows) {
      const available = Math.max(0, Math.min(window.end, deadline) - window.start);
      const assigned = Math.min(missing, available);
      window.start += assigned;
      missing -= assigned;
      if (missing <= 0) break;
    }
    return missing > 0 ? [{ ...activity, missing: Math.ceil(missing / 60_000) }] : [];
  });
  const missingMinutes = missingRequirements.reduce((sum, item) => sum + item.missing, 0);
  const evaluationDates = studyRequirements.dates.map((value) => new Date(value))
    .filter((date) => Number.isFinite(date.getTime())).sort((a, b) => a.getTime() - b.getTime());
  const firstEvaluation = evaluationDates[0];
  const lastEvaluation = evaluationDates[evaluationDates.length - 1];
  const suggestedStart = firstEvaluation ? shiftLocalDay(firstEvaluation, -7) : null;
  const recurrenceLabel = repeat
    ? `${WEEKDAYS.filter(({ id }) => repeatDays.includes(id)).map(({ name }) => name.toLowerCase()).join(" - ") || "Elige días"}${repeatUntil ? ` · hasta el ${new Intl.DateTimeFormat("es-PE", { day: "numeric", month: "long" }).format(localDateFromValue(repeatUntil))}` : ""}`
    : localDayFormat.format(selectedDate);

  return (
    <div className="card study-workflow availability-workflow">
      <div className="card-header">
        <div>
          <h2 className="card-title">Disponibilidad de estudio</h2>
          <p className="card-subtitle">Agrega las horas en las que puedes estudiar. Se usan en todos tus cursos.</p>
        </div>
        {onGoToSchedule && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onGoToSchedule}
            disabled={saving || editingId !== null || !!(draft.start || draft.end)}>
            Ir al cronograma
          </button>
        )}
      </div>

      {loadError && (
        <div className="alert alert--error alert--mb" role="alert">
          {loadError}{" "}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
            setLoadError(null);
            setLoadAttempt((value) => value + 1);
          }}>Reintentar</button>
        </div>
      )}
      {!windows && !loadError && <p className="loading-state" role="status">Cargando tus horarios…</p>}

      {windows && <>
        <div className="study-period-check availability-suggestion" role="status">
          {studyRequirements.error ? <div>
            <p>No se pudo comprobar el tiempo necesario de todos tus cursos.</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={studyRequirements.retry}>Reintentar</button>
          </div> : studyRequirements.requirements === null ? <p>Calculando tiempo de estudio necesario…</p>
            : requirements.length === 0 ? <p>Confirma actividades con fecha y estimación para calcular el tiempo necesario.</p>
              : missingMinutes > 0 ? <div>
                <p><strong>Faltan {formatDuration(missingMinutes)} antes de las evaluaciones.</strong> Agrega o edita horarios para disponer de más tiempo.</p>
                <p>Estimación basada en todas tus franjas guardadas, las actividades confirmadas y el estudio completado.</p>
                <details><summary>Ver actividades con tiempo pendiente</summary>
                  <ul>{missingRequirements.map((item) => <li key={item.id}>{item.course} · {item.title}: faltan {formatDuration(item.missing)} antes del {new Date(item.dueAt).toLocaleDateString("es-PE")}</li>)}</ul>
                </details>
              </div> : <p>Tienes disponibilidad suficiente para tus actividades confirmadas.</p>}
        </div>
        {suggestedStart && firstEvaluation && lastEvaluation && <div className="study-period-check availability-suggestion">
          <p><strong>¿Cuándo empezar?</strong> Tu primera evaluación confirmada es el {localDayFormat.format(firstEvaluation)}.
            Puedes registrar disponibilidad desde el {localDayFormat.format(suggestedStart)} o elegir otra fecha.</p>
          <p>La última evaluación confirmada es el {localDayFormat.format(lastEvaluation)}; tú decides hasta cuándo guardar horarios.</p>
          <button type="button" className="btn btn-secondary btn-sm" disabled={saving || editingId !== null}
            onClick={() => chooseDate(suggestedStart)}>Ir al inicio sugerido</button>
        </div>}
        <StudyWeek
          week={week} selectedDay={draft.day} onDayChange={chooseDate}
          onWeekChange={(newWeek) => chooseDate(shiftLocalDay(newWeek, (selectedDate.getDay() + 6) % 7))}
          daySummary={(date) => {
            const next = shiftLocalDay(date, 1).getTime();
            const minutes = dayWindows(sorted, date).reduce((sum, item) => sum +
              (Math.min(Date.parse(item.end_at), next) - Math.max(Date.parse(item.start_at), date.getTime())) / 60_000, 0);
            return { count: minutes, label: minutes ? formatDuration(minutes) : "Libre" };
          }}
          showSummary disabled={saving}
        />
        <details className="study-date-jump">
          <summary>Ir a otra fecha</summary>
          <label className="form-field study-end-day">
            <span className="form-label">Elegir fecha</span>
            <input className="form-input" type="date" value={draft.day}
              onChange={(event) => {
                const date = localDateFromValue(event.target.value);
                if (Number.isFinite(date.getTime())) chooseDate(date);
              }} />
          </label>
        </details>
        <form className="study-editor form-stack" onSubmit={(event) => void handleSave(event)}>
            <h3 className="section-title">{editingId ? "Editar horario" : "Agregar un horario"}</h3>
            <fieldset className="study-fields form-stack" disabled={saving}>
              <fieldset className="study-fields study-recurrence form-stack">
                <legend className="form-label">Días</legend>
                {!editingId && <div className="btn-row">
                  <button type="button" className={`btn btn-sm ${repeat ? "btn-secondary" : "btn-navy"}`}
                    aria-pressed={!repeat} onClick={() => setRepeat(false)}>Solo este día</button>
                  <button type="button" className={`btn btn-sm ${repeat ? "btn-navy" : "btn-secondary"}`}
                    aria-pressed={repeat} onClick={() => {
                      if (!repeat) {
                        setRepeatDays([selectedDate.getDay()]);
                        setRepeatUntil(localDateValue(shiftLocalDay(selectedDate, 27)));
                        setRepeat(true);
                      }
                    }}>Repetir cada semana</button>
                </div>}
                {repeat && !editingId && <>
                  <div className="study-repeat-days" role="group" aria-label="Repetir en estos días">
                    {WEEKDAYS.map(({ id, name }) => (
                      <label key={id}>
                        <input type="checkbox" checked={repeatDays.includes(id)}
                          onChange={(event) => setRepeatDays((previous) =>
                            event.target.checked ? [...previous, id] : previous.filter((day) => day !== id))} />
                        <span>{name.slice(0, 3)}</span>
                      </label>
                    ))}
                  </div>
                  <label className="form-field">
                    <span className="form-label">Hasta cuándo</span>
                    <input className="form-input" type="date" min={draft.day} required value={repeatUntil}
                      onChange={(event) => setRepeatUntil(event.target.value)} />
                  </label>
                </>}
              </fieldset>
              <div className="study-selected-date"><strong>{localDayFormat.format(selectedDate)}</strong></div>
              <div className="study-time-grid">
                <label className="form-field">
                  <span className="form-label">Desde</span>
                  <input ref={startInput} className="form-input" type="time" required value={draft.start}
                    aria-describedby={error ? "study-hours-error" : undefined}
                    onChange={(event) => updateDraft("start", event.target.value)} />
                </label>
                <label className="form-field">
                  <span className="form-label">Hasta</span>
                  <input className="form-input" type="time" required value={draft.end}
                    aria-describedby={error ? "study-hours-error" : undefined}
                    onChange={(event) => updateDraft("end", event.target.value)} />
                </label>
              </div>
              <div className="study-duration-buttons" role="group" aria-label="Duración del horario">
                {[30, 60, 120].map((minutes) => <button type="button" className="btn btn-secondary btn-sm" key={minutes}
                  aria-pressed={duration === minutes}
                  disabled={saving || !draft.start} onClick={() => chooseDuration(minutes)}>
                  {minutes === 30 ? "30 min" : `${minutes / 60} h`}
                </button>)}
              </div>
              <details className="study-grid-disclosure">
                <summary>Elegir en la cuadrícula</summary>
                <StudyTimePicker
                  start={clockMinutes(draft.start)}
                  end={draft.endDay ? 1440 : clockMinutes(draft.end)}
                  anchor={anchor} onAnchorChange={setAnchor} onRangeChange={selectTime} occupied={occupied}
                  disabled={saving || !draft.day}
                />
              </details>
              {draft.endDay && draft.end && <p className="study-end-hint">{draft.end} · {dayDifference(draft.day, draft.endDay) === 1 ? "día siguiente" : `fin el ${localDayFormat.format(localDateFromValue(draft.endDay))}`}</p>}
              <details open={draft.endDay ? true : undefined}>
                <summary>Termina otro día</summary>
                <label className="form-field study-end-day">
                  <span className="form-label">Día de fin</span>
                  <input className="form-input" type="date" min={draft.day} value={draft.endDay}
                    onChange={(event) => updateDraft("endDay", event.target.value)} />
                </label>
              </details>
            </fieldset>
            {draft.start && draft.end && <p className="study-save-summary" aria-live="polite">
              {`${recurrenceLabel} · ${draft.start}–${draft.end}${draft.endDay ? " (otro día)" : ""}${duration > 0 ? ` · ${formatDuration(duration)}` : " · Revisa la hora de fin"}${repeat ? ` · ${repeatedDates.length} ${repeatedDates.length === 1 ? "fecha" : "fechas"}` : ""}`}
            </p>}
            {error && <p id="study-hours-error" className="alert alert--error" role="alert">{error}</p>}
            {message && <p className="alert alert--success" role="status">{message}</p>}
            <div className="btn-row">
              <button type="submit" className="btn btn-primary" disabled={saving || !validDraft}>
                {saving ? "Guardando…" : editingId ? "Guardar solo este día" : repeat ? "Guardar horarios" : "Guardar horario"}
              </button>
              {(editingId || draft.start || draft.end || draft.endDay) && (
                <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => {
                  endWasChosen.current = false;
                  setEditingId(null);
                  setDraft(freshDraft(draft.day));
                  setRepeat(false);
                  setAnchor(null);
                  setError(null);
                  setMessage(null);
                }}>Cancelar</button>
              )}
            </div>
        </form>

          <div>
            <h3 className="section-title study-list-title">Horarios del día</h3>
            {selectedWindows.length === 0
              ? <p className="study-empty">Este día está libre. Selecciona las horas en las que puedes estudiar.</p>
              : <SavedHours windows={selectedWindows} busy={saving || editingId !== null} onEdit={handleEdit} onRemove={(window) => void handleRemove(window)} />}
            {editingId && <p className="card-subtitle">Cambiarás solo este horario.</p>}
            {firstStart && lastEnd && <div className="study-period-check availability-suggestion" aria-label="Resumen de disponibilidad guardada">
              <p><strong>Disponibilidad total guardada: {formatDuration(totalMinutes)}</strong></p>
              <p>{sorted.length} {sorted.length === 1 ? "franja" : "franjas"} en {savedDates} {savedDates === 1 ? "fecha" : "fechas de inicio"} · del {firstStart.toLocaleDateString("es-PE")} al {lastEnd.toLocaleDateString("es-PE")}.</p>
              <p>Son horas disponibles para todos tus cursos, no necesariamente horas asignadas al cronograma.</p>
              <details className="availability-saved-list">
                <summary>Ver y seleccionar horarios guardados ({sorted.length})</summary>
                <AvailabilityCalendar windows={sorted} busy={saving || editingId !== null} onRemove={handleRemoveMany} />
                {error && <p className="alert alert--error" role="alert">{error}</p>}
                {message && <p className="alert alert--success" role="status">{message}</p>}
              </details>
            </div>}
          </div>
      </>}
    </div>
  );
}
