import { useState } from "react";
import type { AvailabilityWindow } from "../types/api";
import { localDateValue, localDayFormat, localTimeFormat } from "../utils/studyDates";

export function AvailabilityCalendar({ windows, busy, onRemove }: {
  windows: AvailabilityWindow[];
  busy: boolean;
  onRemove: (ids: string[]) => Promise<boolean>;
}) {
  const [month, setMonth] = useState(() => {
    const date = new Date(windows[0].start_at);
    return new Date(date.getFullYear(), date.getMonth(), 1);
  });
  const [day, setDay] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const selectedWindows = windows.filter((item) => selected.includes(item.id));
  const offset = (month.getDay() + 6) % 7;
  const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const dayWindows = windows.filter((item) => localDateValue(new Date(item.start_at)) === day);
  const monthWindows = windows.filter((item) => {
    const date = new Date(item.start_at);
    return date.getFullYear() === month.getFullYear() && date.getMonth() === month.getMonth();
  });
  const label = (item: AvailabilityWindow) => {
    const start = new Date(item.start_at), end = new Date(item.end_at);
    return `${localDayFormat.format(start)} · ${localTimeFormat.format(start)}–${localTimeFormat.format(end)}${localDateValue(start) !== localDateValue(end) ? " (día siguiente)" : ""}`;
  };
  function toggle(id: string) {
    setSelected((previous) => previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id]);
    setConfirming(false);
  }
  return <section className="availability-calendar" aria-label="Seleccionar horarios guardados">
    <div className="study-week-toolbar">
      <strong>{new Intl.DateTimeFormat("es-PE", { month: "long", year: "numeric" }).format(month)}</strong>
      <div className="btn-row">
        <button type="button" className="btn btn-secondary btn-sm" aria-label="Mes anterior" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button>
        <button type="button" className="btn btn-secondary btn-sm" aria-label="Mes siguiente" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button>
      </div>
    </div>
    <div className="availability-month" role="group" aria-label="Días con horarios guardados">
      {["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"].map((name) => <span key={name} className="availability-calendar-weekday">{name}</span>)}
      {Array.from({ length: offset }, (_, index) => <span key={`empty-${index}`} />)}
      {Array.from({ length: count }, (_, index) => {
        const date = new Date(month.getFullYear(), month.getMonth(), index + 1);
        const value = localDateValue(date);
        const items = windows.filter((item) => localDateValue(new Date(item.start_at)) === value);
        const chosen = items.filter((item) => selected.includes(item.id)).length;
        return <button type="button" key={value} className="availability-calendar-day" disabled={!items.length || busy}
          aria-label={`${localDayFormat.format(date)}, ${items.length} horarios, ${chosen} seleccionados`}
          aria-pressed={day === value} onClick={() => setDay(value)}>
          <strong>{index + 1}</strong><span>{items.length ? `${chosen ? `${chosen}/` : ""}${items.length}` : "·"}</span>
        </button>;
      })}
    </div>
    <p className="card-subtitle">Elige un día para marcar sus horarios. La selección se conserva al cambiar de mes.</p>
    {monthWindows.length > 0 && <div className="btn-row">
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => {
        setSelected((previous) => Array.from(new Set([...previous, ...monthWindows.map((item) => item.id)])));
        setConfirming(false);
      }}>Seleccionar todo el mes ({monthWindows.length})</button>
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => {
        const monthIds = new Set(monthWindows.map((item) => item.id));
        setSelected((previous) => previous.filter((id) => !monthIds.has(id)));
        setConfirming(false);
      }}>Deseleccionar mes</button>
    </div>}
    {day && <div className="availability-calendar-slots">
      <strong>{localDayFormat.format(new Date(`${day}T00:00`))}</strong>
      {dayWindows.length ? dayWindows.map((item) => <label key={item.id}>
        <input type="checkbox" checked={selected.includes(item.id)} disabled={busy} onChange={() => toggle(item.id)} />
        <span>{label(item)}</span>
      </label>) : <p>Ya no hay horarios en esta fecha.</p>}
    </div>}
    <p role="status">{selectedWindows.length} {selectedWindows.length === 1 ? "horario seleccionado" : "horarios seleccionados"}</p>
    {selectedWindows.length > 0 && <div className="btn-row">
      <button type="button" className="btn btn-danger-outline btn-sm" disabled={busy} onClick={() => setConfirming(true)}>Revisar selección</button>
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setSelected([]); setConfirming(false); }}>Limpiar selección</button>
    </div>}
    {confirming && <div className="availability-remove-confirm" role="region" aria-label="Confirmar horarios a quitar">
      <p><strong>Se quitarán {selectedWindows.length} {selectedWindows.length === 1 ? "horario" : "horarios"}:</strong></p>
      <ul>{selectedWindows.map((item) => <li key={item.id}>{label(item)}</li>)}</ul>
      <p>Tu cronograma actual seguirá visible; recálculalo después para usar la disponibilidad actualizada.</p>
      <div className="btn-row">
        <button type="button" className="btn btn-danger-outline btn-sm" disabled={busy} onClick={() => void (async () => {
          if (await onRemove(selectedWindows.map((item) => item.id))) { setSelected([]); setConfirming(false); }
        })()}>Confirmar eliminación</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirming(false)}>Cancelar</button>
      </div>
    </div>}
  </section>;
}
