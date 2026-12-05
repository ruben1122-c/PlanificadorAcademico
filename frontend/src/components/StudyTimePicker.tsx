import { useEffect, useRef, useState, type PointerEvent } from "react";
import { clockValue } from "../utils/studyDates";

interface StudyTimePickerProps {
  start: number;
  end: number;
  anchor: number | null;
  onAnchorChange: (hour: number | null) => void;
  onRangeChange: (start: number, end: number) => void;
  occupied: { start: number; end: number }[];
  disabled: boolean;
}

const STEP = 30;
const SLOTS = Array.from({ length: 48 }, (_, index) => index * STEP);

export function StudyTimePicker({
  start, end, anchor, onAnchorChange, onRangeChange, occupied, disabled,
}: StudyTimePickerProps) {
  const [preview, setPreview] = useState<[number, number] | null>(null);
  const [focusSlot, setFocusSlot] = useState(8 * 60);
  const pointerStart = useRef<number | null>(null);
  const dragged = useRef(false);
  const range = preview ?? [start, end];

  useEffect(() => setPreview(null), [start, end]);

  function slotAt(event: PointerEvent<HTMLDivElement>) {
    const value = document.elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLButtonElement>("[data-study-slot]")?.dataset.studySlot;
    return value === undefined ? null : Number(value);
  }

  function choose(slot: number) {
    if (anchor === null) {
      onAnchorChange(slot);
      onRangeChange(slot, slot + STEP);
    } else {
      onRangeChange(Math.min(anchor, slot), Math.max(anchor, slot) + STEP);
      onAnchorChange(null);
    }
  }

  return (
    <div className="study-time-picker">
      <p id="study-time-help" aria-live="polite">
        {anchor === null
          ? "Toca la primera franja y luego la última, o arrastra para seleccionar."
          : `Inicio ${clockValue(anchor)}. Toca la última franja para definir el fin.`}
      </p>
      <div className="study-time-slots" role="group" aria-label="Franjas de media hora" aria-describedby="study-time-help"
        onPointerDown={(event) => {
          dragged.current = false;
          if (!disabled && event.pointerType === "mouse" && event.button === 0) pointerStart.current = slotAt(event);
        }}
        onPointerMove={(event) => {
          if (pointerStart.current === null || !(event.buttons & 1)) return;
          const slot = slotAt(event);
          if (slot === null || (slot === pointerStart.current && !dragged.current)) return;
          dragged.current = true;
          setPreview([Math.min(pointerStart.current, slot), Math.max(pointerStart.current, slot) + STEP]);
        }}
        onPointerUp={(event) => {
          if (pointerStart.current !== null && dragged.current) {
            const slot = slotAt(event) ?? pointerStart.current;
            onRangeChange(Math.min(pointerStart.current, slot), Math.max(pointerStart.current, slot) + STEP);
            onAnchorChange(null);
          }
          pointerStart.current = null;
          setPreview(null);
        }}
        onPointerLeave={() => { pointerStart.current = null; setPreview(null); }}
        onPointerCancel={() => { pointerStart.current = null; setPreview(null); }}>
        {SLOTS.map((slot) => {
          const label = clockValue(slot);
          const selected = slot < range[1] && range[0] < slot + STEP;
          const saved = occupied.some((item) => slot < item.end && item.start < slot + STEP);
          return (
            <button type="button" key={slot} data-study-slot={slot} disabled={disabled}
              tabIndex={slot === focusSlot ? 0 : -1}
              aria-label={`${label} a ${clockValue(slot + STEP)}${saved ? ", horario guardado" : ""}`}
              aria-pressed={selected} className={saved ? "study-time-slot is-saved" : "study-time-slot"}
              onFocus={() => setFocusSlot(slot)}
              onKeyDown={(event) => {
                const list = event.currentTarget.parentElement;
                if (!list) return;
                const columns = getComputedStyle(list).gridTemplateColumns.split(" ").length;
                const offsets: Record<string, number> = {
                  ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns,
                  Home: -slot / STEP, End: (1410 - slot) / STEP,
                };
                const step = offsets[event.key];
                if (step === undefined) return;
                event.preventDefault();
                const next = Math.max(0, Math.min(1410, slot + step * STEP));
                list.querySelector<HTMLButtonElement>(`[data-study-slot="${next}"]`)?.focus();
              }}
              onClick={(event) => {
                if (!dragged.current || event.detail === 0) choose(slot);
                dragged.current = false;
              }}>
              {label}
            </button>
          );
        })}
      </div>
      <p className="study-time-legend">El punto indica horas que ya guardaste.</p>
    </div>
  );
}
