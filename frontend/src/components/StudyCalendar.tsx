import { useRef, useState } from "react";
import type { StudyPlan } from "../types/api";
import "./StudyCalendar.css";

const fullDateFormat = new Intl.DateTimeFormat("es-PE", { dateStyle: "full" });
const dateFormat = new Intl.DateTimeFormat("es-PE", { dateStyle: "medium" });
const monthFormat = new Intl.DateTimeFormat("es-PE", { month: "long", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat("es-PE", { timeStyle: "short", hourCycle: "h23" });
const weekdays = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];

function shiftDay(day: Date, amount: number) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + amount);
}

function shiftMonth(day: Date, amount: number) {
  return new Date(day.getFullYear(), day.getMonth() + amount, 1);
}

interface CalendarEntry {
  id: string;
  kind: "study" | "deadline";
  title: string;
  time: Date;
  label: string;
}

function entriesForDay(plan: StudyPlan | null, day: Date): CalendarEntry[] {
  if (!plan) return [];
  const nextDay = shiftDay(day, 1);
  const entries: CalendarEntry[] = [];
  for (const block of plan.blocks) {
    const start = new Date(block.start_at);
    const end = new Date(block.end_at);
    if (!(start < nextDay && end > day && start < end)) continue;
    const visibleStart = start < day ? day : start;
    const visibleEnd = end >= nextDay ? "24:00" : timeFormat.format(end);
    entries.push({
      id: block.id,
      kind: "study",
      title: block.activity_title ?? "Actividad de estudio",
      time: visibleStart,
      label: `${timeFormat.format(visibleStart)}–${visibleEnd}`,
    });
  }
  for (const activity of plan.activities ?? []) {
    const time = new Date(activity.due_at);
    if (!(time >= day && time < nextDay)) continue;
    entries.push({
      id: activity.id,
      kind: "deadline",
      title: activity.title,
      time,
      label: timeFormat.format(time),
    });
  }
  return entries.sort((a, b) => a.time.getTime() - b.time.getTime());
}

function formatMinutes(totalMinutes: number): string {
  const rounded = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(rounded / 60);
  const minutes = rounded % 60;
  if (hours === 0) return `${minutes} min`;
  if (minutes === 0) return `${hours} h`;
  return `${hours} h ${minutes} min`;
}

interface StudyCalendarProps {
  plan: StudyPlan | null;
  loading: boolean;
  initialDate?: string;
}

export function StudyCalendar({ plan, loading, initialDate }: StudyCalendarProps) {
  const [month, setMonth] = useState(() => shiftMonth(initialDate ? new Date(initialDate) : new Date(), 0));
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const today = new Date();
  const monthOffset = (month.getDay() + 6) % 7;
  const monthDays = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const days = Array.from({ length: Math.ceil((monthDays + monthOffset) / 7) * 7 }, (_, index) => {
    const dayNumber = index - monthOffset + 1;
    return dayNumber >= 1 && dayNumber <= monthDays ? shiftDay(month, dayNumber - 1) : null;
  });
  const selectedEntries = selectedDay ? entriesForDay(plan, selectedDay) : [];
  const planMonth = plan ? shiftMonth(new Date(plan.horizon_start), 0) : null;
  const activityById = new Map((plan?.activities ?? []).map((activity) => [activity.id, activity]));
  const assignedMs = new Map<string, number>();
  let totalPlannedMinutes = 0;
  for (const block of plan?.blocks ?? []) {
    const elapsed = Date.parse(block.end_at) - Date.parse(block.start_at);
    assignedMs.set(block.activity_id, (assignedMs.get(block.activity_id) ?? 0) + elapsed);
    totalPlannedMinutes += block.duration_minutes;
  }

  return (
    <div className="card study-calendar">
      <div className="card-header">
        <div>
          <h3 className="card-title">Calendario de estudio</h3>
          <p className="card-subtitle">
            {plan && `${dateFormat.format(new Date(plan.horizon_start))} – ${dateFormat.format(new Date(Date.parse(plan.horizon_end) - 1))} · `}
            {Intl.DateTimeFormat().resolvedOptions().timeZone}
          </p>
        </div>
      </div>
      {plan && (
        <div className="calendar-summary" aria-label="Resumen del plan">
          <div className="calendar-stat">
            <span className="calendar-stat-label">Bloques programados</span>
            <strong className="calendar-stat-value">{plan.blocks.length}</strong>
          </div>
          <div className="calendar-stat">
            <span className="calendar-stat-label">Tiempo planificado</span>
            <strong className="calendar-stat-value">{formatMinutes(totalPlannedMinutes)}</strong>
          </div>
          <div className="calendar-stat">
            <span className="calendar-stat-label">Pendientes</span>
            <strong className="calendar-stat-value">{plan.pending_activities.length}</strong>
          </div>
        </div>
      )}
      <div className="calendar-toolbar">
        <p className="calendar-month-label" role="status">{monthFormat.format(month)}</p>
        <div className="calendar-controls">
          {planMonth && planMonth.getTime() !== month.getTime() && (
            <button type="button" className="btn btn-secondary btn-sm"
              onClick={() => setMonth(planMonth)}>Mes del plan</button>
          )}
          <button type="button" className="btn btn-secondary btn-sm"
            onClick={() => setMonth(shiftMonth(today, 0))}>Hoy</button>
          <button type="button" className="btn btn-secondary btn-sm" aria-label="Mes anterior"
            onClick={() => setMonth((current) => shiftMonth(current, -1))}>‹</button>
          <button type="button" className="btn btn-secondary btn-sm" aria-label="Mes siguiente"
            onClick={() => setMonth((current) => shiftMonth(current, 1))}>›</button>
        </div>
      </div>
      {!plan && (
        <p className="card-subtitle calendar-message">
          {loading ? "Buscando un cronograma guardado…" : "Todavía no hay un plan de estudio."}
        </p>
      )}
      <div className="calendar-weekdays" aria-hidden="true">
        {weekdays.map((weekday) => <span key={weekday}>{weekday}</span>)}
      </div>
      <div className="calendar-days" role="group" aria-label="Días del mes">
        {days.map((day, index) => {
          if (!day) return <div className="calendar-placeholder" aria-hidden="true" key={`empty-${index}`} />;
          const entries = entriesForDay(plan, day);
          const studies = entries.filter((entry) => entry.kind === "study").length;
          const deadlines = entries.length - studies;
          const isToday = day.getTime() === shiftDay(today, 0).getTime();
          const summary = [studies && `${studies} ${studies === 1 ? "bloque" : "bloques"}`,
            deadlines && `${deadlines} ${deadlines === 1 ? "vencimiento" : "vencimientos"}`].filter(Boolean).join(", ");
          return (
            <button type="button" className="calendar-day" key={day.getTime()}
              aria-current={isToday ? "date" : undefined}
              aria-haspopup="dialog" aria-label={`${fullDateFormat.format(day)}${summary ? `, ${summary}` : ""}`}
              onClick={() => {
                setSelectedDay(day);
                dialog.current?.showModal();
              }}>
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
                    <span
                      key={`${entry.kind}-${entry.id}`}
                      className={`calendar-preview calendar-preview--${entry.kind}`}
                    >
                      {entry.title}
                    </span>
                  ))}
                  {entries.length > 2 && (
                    <span className="calendar-preview-more">+{entries.length - 2} más</span>
                  )}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {plan && (
        <div className="calendar-legend">
          <span><i className="calendar-count--study" /> Bloques de estudio</span>
          <span><i className="calendar-count--deadline" /> Vencimientos</span>
        </div>
      )}

      <dialog ref={dialog} className="calendar-detail" aria-labelledby="calendar-detail-title"
        onClose={() => setSelectedDay(null)}>
        <div className="card-header">
          <h4 className="card-title" id="calendar-detail-title">
            {selectedDay ? fullDateFormat.format(selectedDay) : "Detalle del día"}
          </h4>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => dialog.current?.close()}>
            Cerrar
          </button>
        </div>
        {selectedEntries.length === 0 ? (
          <p className="card-subtitle">Sin bloques ni vencimientos este día.</p>
        ) : (
          <ul className="calendar-entries">
            {selectedEntries.map((entry) => (
              <li className={`calendar-entry calendar-entry--${entry.kind}`} key={`${entry.kind}-${entry.id}`}>
                <span className="calendar-entry-kind">{entry.kind === "study" ? "Estudio" : "Vence"} · {entry.label}</span>
                <strong>{entry.title}</strong>
              </li>
            ))}
          </ul>
        )}
      </dialog>

      {plan && <>
      <h4 className="section-title calendar-pending-title">Actividades pendientes ({plan.pending_activities.length})</h4>
      {plan.pending_activities.length === 0 ? (
        <p className="card-subtitle">Sin actividades pendientes en este plan.</p>
      ) : (
        <ul className="item-list">
          {plan.pending_activities.map((item) => {
            const activity = activityById.get(item.activity_id);
            const remaining = activity && Math.max(0, Math.ceil(
              activity.estimated_minutes - (assignedMs.get(item.activity_id) ?? 0) / 60_000,
            ));
            return (
              <li key={item.id} className="doc-row">
                <strong>{activity?.title ?? item.activity_title ?? "Actividad sin título"}</strong>
                <span className="badge badge--warning">
                  {item.reason === "INSUFFICIENT_AVAILABILITY" ? "Disponibilidad insuficiente" : item.reason}
                  {remaining ? ` · Faltan ${remaining} min` : ""}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      </>}
    </div>
  );
}
