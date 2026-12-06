import { useRef, useState } from "react";
import type { StudyBlock, StudyPlan } from "../types/api";
import { formatDuration, localDateFromValue, localDateValue, localDayFormat, localTimeFormat, shiftLocalDay, weekStart } from "../utils/studyDates";
import { StudyWeekDays } from "./StudyWeek";
import "./StudyCalendar.css";

const dateFormat = new Intl.DateTimeFormat("es-PE", { dateStyle: "medium" });
const monthFormat = new Intl.DateTimeFormat("es-PE", { month: "long", year: "numeric" });
const weekdays = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];

const CALENDAR_VIEWS = { day: "Día", week: "Semana", month: "Mes" };
type CalendarView = keyof typeof CALENDAR_VIEWS;

function shiftPeriod(date: Date, view: CalendarView, amount: number) {
  if (view === "day") return shiftLocalDay(date, amount);
  if (view === "week") return shiftLocalDay(date, amount * 7);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + amount + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() + amount, Math.min(lastDay, date.getDate()));
}

interface CalendarEntry {
  id: string;
  kind: "study" | "deadline";
  title: string;
  time: Date;
  label: string;
  block?: StudyBlock;
  editable?: boolean;
}

function entriesForDay(plan: StudyPlan | null, day: Date): CalendarEntry[] {
  if (!plan) return [];
  const nextDay = shiftLocalDay(day, 1);
  const entries: CalendarEntry[] = [];
  const currentIds = new Set(plan.blocks.map(({ id }) => id));
  for (const block of [...plan.blocks, ...(plan.previous_completed_blocks ?? [])]) {
    const start = new Date(block.start_at);
    const end = new Date(block.end_at);
    if (!(start < nextDay && end > day && start < end)) continue;
    const visibleStart = start < day ? day : start;
    const visibleEnd = end >= nextDay ? "24:00" : localTimeFormat.format(end);
    entries.push({
      id: block.id,
      kind: "study",
      title: `${block.course_code ? block.course_code + " · " : ""}${block.activity_title ?? "Actividad de estudio"}`,
      time: visibleStart,
      label: `${localTimeFormat.format(visibleStart)} – ${visibleEnd}`,
      block,
      editable: currentIds.has(block.id),
    });
  }
  for (const activity of plan.activities ?? []) {
    const time = new Date(activity.due_at);
    if (!(time >= day && time < nextDay)) continue;
    entries.push({
      id: activity.id,
      kind: "deadline",
      title: `${activity.course_code ? activity.course_code + " · " : ""}${activity.title}`,
      time,
      label: activity.exam_end_at ? `${localTimeFormat.format(time)} – ${localTimeFormat.format(new Date(activity.exam_end_at))}` : localTimeFormat.format(time),
    });
  }
  return entries.sort((a, b) => a.time.getTime() - b.time.getTime());
}

interface CompletionActions {
  savingBlock: string | null;
  completionDisabled: boolean;
  onCompletion: (blockId: string, completed: boolean) => void;
}

function CalendarEntries({ entries, savingBlock, completionDisabled, onCompletion }: {
  entries: CalendarEntry[];
} & CompletionActions) {
  return (
    <ul className="calendar-entries">
      {entries.map((entry) => (
        <li className={`calendar-entry calendar-entry--${entry.kind}${entry.block?.completed_at ? " is-completed" : ""}`}
          key={`${entry.kind}-${entry.id}`}>
          <div className="calendar-entry-text">
            <span className="calendar-entry-kind">
              {entry.kind === "study" ? "Estudio" : "Evaluación"} · {entry.label}
            </span>
            <strong>{entry.title}</strong>
          </div>
          {entry.editable && entry.block && (
            <button type="button" className="btn btn-secondary btn-sm calendar-entry-action"
              aria-label={`${entry.block.completed_at ? "Deshacer completado" : "Marcar como hecho"}: ${entry.title}, ${entry.label}`}
              disabled={completionDisabled || savingBlock !== null}
              onClick={() => onCompletion(entry.id, !entry.block?.completed_at)}>
              {savingBlock === entry.id ? "Guardando…" : entry.block.completed_at ? "Deshacer" : "Marcar como hecho"}
            </button>
          )}
          {entry.block?.completed_at && <span className="calendar-entry-status">Hecho</span>}
        </li>
      ))}
    </ul>
  );
}

interface StudyCalendarProps extends CompletionActions {
  plan: StudyPlan | null;
  loading: boolean;
  completionError: string | null;
  onGoToAvailability: () => void;
  onGoToEditor: () => void;
  initialView?: CalendarView;
  onViewChange?: (view: CalendarView) => void;
}

function initialDate(plan: StudyPlan | null) {
  const today = shiftLocalDay(new Date(), 0);
  if (!plan) return today;
  const start = shiftLocalDay(new Date(plan.horizon_start), 0);
  return today >= start && today.getTime() < Date.parse(plan.horizon_end) ? today : start;
}

export function StudyCalendar({ plan, loading, completionError, onGoToAvailability, onGoToEditor, initialView, onViewChange, ...completion }: StudyCalendarProps) {
  const [view, setViewState] = useState<CalendarView>(() => initialView ?? (
    typeof window !== "undefined" && window.matchMedia("(max-width: 720px)").matches ? "day" : "week"));
  const [date, setDate] = useState(() => initialDate(plan));
  const calendarPanel = useRef<HTMLElement>(null);
  const today = new Date();
  const week = weekStart(date);
  const month = new Date(date.getFullYear(), date.getMonth(), 1);
  const periodStart = view === "month" ? month : view === "week" ? week : date;
  const periodEnd = shiftPeriod(periodStart, view, 1);
  const title = view === "month" ? monthFormat.format(date)
    : view === "week" ? `${dateFormat.format(week)} – ${dateFormat.format(shiftLocalDay(week, 6))}`
      : localDayFormat.format(date);
  const planStart = plan ? shiftLocalDay(new Date(plan.horizon_start), 0) : null;
  const canReturnToPlan = planStart && (planStart < periodStart || planStart >= periodEnd);
  const monthOffset = (month.getDay() + 6) % 7;
  const monthDays = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const days = view === "month" ? Array.from({ length: Math.ceil((monthDays + monthOffset) / 7) * 7 }, (_, index) => {
    const dayNumber = index - monthOffset + 1;
    return dayNumber >= 1 && dayNumber <= monthDays ? shiftLocalDay(month, dayNumber - 1) : null;
  }) : [];
  const weekEntries = view === "week" ? Array.from({ length: 7 }, (_, index) => {
    const day = shiftLocalDay(week, index);
    return { day, entries: entriesForDay(plan, day) };
  }) : [];
  const agenda = weekEntries.filter(({ entries }) => entries.length > 0);
  const dayEntries = entriesForDay(plan, date);
  const todayEntries = entriesForDay(plan, today);
  const todayStudyEntries = todayEntries.filter((entry) => entry.kind === "study");
  const activityById = new Map((plan?.activities ?? []).map((activity) => [activity.id, activity]));
  const assignedMs = new Map<string, number>();
  let totalPlannedMinutes = 0;
  for (const block of plan?.blocks ?? []) {
    if (block.completed_at) continue;
    const elapsed = Date.parse(block.end_at) - Date.parse(block.start_at);
    assignedMs.set(block.activity_id, (assignedMs.get(block.activity_id) ?? 0) + elapsed);
    totalPlannedMinutes += block.duration_minutes;
  }
  const completedMinutes = (plan?.activities ?? []).reduce((total, activity) => total + (activity.completed_minutes ?? 0), 0);
  const upcomingBlock = (plan?.blocks ?? [])
    .filter((block) => !block.completed_at && Date.parse(block.end_at) > today.getTime())
    .sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at))[0];
  const upcomingDeadline = (plan?.activities ?? [])
    .filter((activity) => Date.parse(activity.due_at) >= today.getTime())
    .sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at))[0];
  const nextBlockDate = upcomingBlock ? new Date(upcomingBlock.start_at) : null;
  const nextDeadlineDate = upcomingDeadline ? new Date(upcomingDeadline.due_at) : null;
  const todayValue = localDateValue(today);
  const dateValue = localDateValue(date);

  function setView(next: CalendarView) {
    setViewState(next);
    onViewChange?.(next);
  }

  function openDay(day: Date) {
    setDate(day);
    setView("day");
    calendarPanel.current?.focus();
  }

  return (
    <div className="card study-calendar">
      <div className="card-header">
        <div>
          <h3 className="card-title">Tu plan de estudio</h3>
          {plan && <p className="card-subtitle">
            {dateFormat.format(new Date(plan.horizon_start))} – {dateFormat.format(new Date(Date.parse(plan.horizon_end) - 1))}
          </p>}
        </div>
        {plan && <button type="button" className="btn btn-secondary btn-sm" onClick={() => onGoToEditor()}>Recalcular cronograma</button>}
      </div>
      {plan && <section className="calendar-today" aria-label="Estudio de hoy">
        <h4>Hoy</h4>
        {todayStudyEntries.length > 0 ? <CalendarEntries entries={todayStudyEntries} {...completion} />
          : upcomingBlock && nextBlockDate ? <div className="calendar-today-next">
            <span>Tu próximo bloque de estudio</span>
            <strong>{upcomingBlock.course_code ? `${upcomingBlock.course_code} · ` : ""}{upcomingBlock.activity_title ?? "Actividad de estudio"}</strong>
            <small>{dateFormat.format(nextBlockDate)} · {localTimeFormat.format(nextBlockDate)} – {localTimeFormat.format(new Date(upcomingBlock.end_at))}</small>
          </div> : <p className="calendar-message">Hoy no tienes bloques de estudio ni bloques próximos.</p>}
      </section>}
      {plan && (
        <div className="calendar-next calendar-next--deadline">
          <div>
            <span>Próxima evaluación</span>
            {upcomingDeadline && nextDeadlineDate ? <>
              <strong>{upcomingDeadline.course_code ? `${upcomingDeadline.course_code} · ` : ""}{upcomingDeadline.title}</strong>
              <small>{dateFormat.format(nextDeadlineDate)} · {localTimeFormat.format(nextDeadlineDate)}</small>
            </> : <strong>Sin evaluaciones próximas en el plan</strong>}
          </div>
        </div>
      )}
      {plan && (
        <div className="calendar-summary" aria-label="Resumen del plan">
          <div className="calendar-stat">
            <span className="calendar-stat-label">Ya estudiado</span>
            <strong className="calendar-stat-value">{formatDuration(completedMinutes)}</strong>
          </div>
          <div className="calendar-stat">
            <span className="calendar-stat-label">Por estudiar</span>
            <strong className="calendar-stat-value">{formatDuration(totalPlannedMinutes)}</strong>
          </div>
          <div className="calendar-stat">
            <span className="calendar-stat-label">Pendientes</span>
            <strong className="calendar-stat-value">{plan.pending_activities.length}</strong>
          </div>
        </div>
      )}
      {completionError && <p className="alert alert--error alert--mb" role="alert">{completionError}</p>}
      {!plan && (
        <p className="card-subtitle" role="status">
          {loading ? "Buscando tu último cronograma…" : "Aquí aparecerán tus bloques de estudio cuando generes un cronograma."}
        </p>
      )}
      {plan && (
        <section className="calendar-period" ref={calendarPanel} tabIndex={-1} aria-label="Calendario de estudio">
          <div className="calendar-period-options">
            <div className="calendar-view-picker" role="group" aria-label="Vista del cronograma">
              {(Object.keys(CALENDAR_VIEWS) as CalendarView[]).map((option) => (
                <button type="button" key={option}
                  className={`btn btn-sm ${view === option ? "btn-navy" : "btn-secondary"}`}
                  aria-pressed={view === option} onClick={() => setView(option)}>
                  {CALENDAR_VIEWS[option]}
                </button>
              ))}
            </div>
            <label className="calendar-period-jump">
              <span className="form-label">{view === "month" ? "Elegir mes" : view === "week" ? "Ir a la semana de" : "Elegir fecha"}</span>
              <input className="form-input" type={view === "month" ? "month" : "date"}
                key={view === "month" ? "month" : "date"}
                value={view === "month" ? dateValue.slice(0, -3) : dateValue}
                onChange={(event) => {
                  const value = event.target.value;
                  const next = localDateFromValue(view === "month" ? `${value}-01` : value);
                  if (value && Number.isFinite(next.getTime())) setDate(next);
                }} />
            </label>
          </div>

          <div className="calendar-toolbar">
            <h4 className="calendar-period-label" aria-live="polite">{title}</h4>
            <div className="calendar-controls">
              <button type="button" className="btn btn-secondary btn-sm" aria-label={`${CALENDAR_VIEWS[view]} anterior`}
                onClick={() => setDate((current) => shiftPeriod(current, view, -1))}>‹</button>
              <button type="button" className="btn btn-secondary btn-sm"
                onClick={() => setDate(shiftLocalDay(today, 0))}>Hoy</button>
              <button type="button" className="btn btn-secondary btn-sm" aria-label={`${CALENDAR_VIEWS[view]} siguiente`}
                onClick={() => setDate((current) => shiftPeriod(current, view, 1))}>›</button>
              {canReturnToPlan && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDate(planStart)}>
                  Inicio del plan
                </button>
              )}
            </div>
          </div>

          {view === "day" && (
            <div className="calendar-agenda">
              {dayEntries.length > 0
                ? <CalendarEntries entries={dayEntries} {...completion} />
                : <p className="calendar-message">Este día no tiene bloques ni evaluaciones.</p>}
            </div>
          )}

          {view === "week" && <>
            <StudyWeekDays week={week} selectedDay={dateValue} onDayChange={openDay}
              daySummary={(day) => {
                const count = weekEntries.find((entry) => entry.day.getTime() === day.getTime())?.entries.length ?? 0;
                return { count, label: `${count} ${count === 1 ? "evento" : "eventos"}` };
              }}
            />
            {agenda.length === 0 ? <p className="calendar-message">Esta semana no tiene bloques ni evaluaciones.</p> :
              <div className="calendar-agenda">
                {agenda.map(({ day, entries }) => (
                  <section className="calendar-agenda-day" key={day.getTime()}>
                    <h5>{localDayFormat.format(day)}</h5>
                    <CalendarEntries entries={entries} {...completion} />
                  </section>
                ))}
              </div>}
          </>}

          {view === "month" && <>
            <div className="calendar-weekdays" aria-hidden="true">
              {weekdays.map((weekday) => <span key={weekday}>{weekday}</span>)}
            </div>
            <div className="calendar-days" role="group" aria-label="Días del mes">
              {days.map((day, index) => {
                if (!day) return <div aria-hidden="true" key={`empty-${index}`} />;
                const entries = entriesForDay(plan, day);
                const studies = entries.filter((entry) => entry.kind === "study").length;
                const deadlines = entries.length - studies;
                const summary = [
                  studies && `${studies} ${studies === 1 ? "bloque" : "bloques"}`,
                  deadlines && `${deadlines} ${deadlines === 1 ? "evaluación" : "evaluaciones"}`,
                ].filter(Boolean).join(", ");
                return (
                  <button type="button" className="calendar-day" key={day.getTime()}
                    aria-current={localDateValue(day) === todayValue ? "date" : undefined}
                    data-selected={localDateValue(day) === dateValue ? "true" : undefined}
                    aria-label={`${localDayFormat.format(day)}${summary ? `, ${summary}` : ""}`}
                    aria-pressed={localDateValue(day) === dateValue}
                    onClick={() => setDate(day)}>
                    <span className="calendar-day-top">
                      <span className="calendar-day-number">{day.getDate()}</span>
                      <span className="calendar-counts" aria-hidden="true">
                        {studies > 0 && <span className="calendar-count calendar-count--study">{studies}</span>}
                        {deadlines > 0 && <span className="calendar-count calendar-count--deadline">{deadlines}</span>}
                      </span>
                    </span>
                    {entries.length > 0 && (
                      <span className="calendar-preview-list" aria-hidden="true">
                        {entries.slice(0, 2).map((entry) => (
                          <span className={`calendar-preview calendar-preview--${entry.kind}`} key={`${entry.kind}-${entry.id}`}>
                            {entry.title}
                          </span>
                        ))}
                        {entries.length > 2 && <span className="calendar-preview-more">+{entries.length - 2} más</span>}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="calendar-legend">
              <span><i className="calendar-count--study" /> Bloques de estudio</span>
              <span><i className="calendar-count--deadline" /> Fechas de evaluación</span>
            </div>
            <section className="calendar-agenda-day calendar-selected-day" aria-live="polite">
              <h5>{localDayFormat.format(date)}</h5>
              {dayEntries.length > 0 ? <CalendarEntries entries={dayEntries} {...completion} />
                : <p className="calendar-message">Este día no tiene bloques ni evaluaciones.</p>}
            </section>
          </>}
        </section>
      )}

      {plan && <>
      <details className="calendar-pending">
      <summary className="section-title calendar-pending-title">Tiempo de estudio pendiente ({plan.pending_activities.length})</summary>
      {plan.pending_activities.length === 0 ? (
        <p className="card-subtitle">Sin actividades pendientes en este plan.</p>
      ) : (
        <ul className="item-list">
          {plan.pending_activities.map((item) => {
            const activity = activityById.get(item.activity_id);
            const remaining = activity && Math.max(0, Math.ceil(
              activity.estimated_minutes - (activity.completed_minutes ?? 0) - (assignedMs.get(item.activity_id) ?? 0) / 60_000,
            ));
            return (
              <li key={item.id} className="doc-row">
                <strong>{item.course_code ? `${item.course_code} · ` : ""}{activity?.title ?? item.activity_title ?? "Actividad sin título"}</strong>
                <span className="badge badge--warning">
                  {item.reason === "INSUFFICIENT_AVAILABILITY" && remaining
                    ? `Faltan ${formatDuration(remaining)} por programar antes de la evaluación`
                    : item.reason === "INSUFFICIENT_AVAILABILITY" ? "Disponibilidad insuficiente" : item.reason}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {plan.pending_activities.length > 0 && (
        <button type="button" className="btn btn-secondary btn-sm calendar-availability"
          onClick={onGoToAvailability}>Agregar disponibilidad</button>
      )}
      </details>
      </>}
    </div>
  );
}
