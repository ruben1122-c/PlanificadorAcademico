import { localDateValue, localDayFormat, shiftLocalDay, weekStart } from "../utils/studyDates";

const shortDay = new Intl.DateTimeFormat("es-PE", { weekday: "short" });
const shortDate = new Intl.DateTimeFormat("es-PE", { day: "numeric", month: "short" });

interface StudyWeekDaysProps {
  week: Date;
  selectedDay: string | null;
  onDayChange: (date: Date) => void;
  daySummary: (date: Date) => { count: number; label: string };
  disabled?: boolean;
  showSummary?: boolean;
}

interface StudyWeekProps extends StudyWeekDaysProps {
  onWeekChange: (week: Date) => void;
}

export function StudyWeek({ onWeekChange, ...days }: StudyWeekProps) {
  const { week, onDayChange, disabled } = days;
  const end = shiftLocalDay(week, 6);
  return (
    <div className={days.showSummary ? "study-week study-week--availability" : "study-week"}>
      <div className="study-week-toolbar">
        <strong role="status">{shortDate.format(week)} – {shortDate.format(end)}, {end.getFullYear()}</strong>
        <div className="btn-row">
          <button type="button" className="btn btn-secondary btn-sm" aria-label="Semana anterior"
            disabled={disabled} onClick={() => onWeekChange(shiftLocalDay(week, -7))}>‹</button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => {
            onWeekChange(weekStart(new Date()));
            onDayChange(new Date());
          }}>Esta semana</button>
          <button type="button" className="btn btn-secondary btn-sm" aria-label="Semana siguiente"
            disabled={disabled} onClick={() => onWeekChange(shiftLocalDay(week, 7))}>›</button>
        </div>
      </div>
      <StudyWeekDays {...days} />
    </div>
  );
}

export function StudyWeekDays({ week, selectedDay, onDayChange, daySummary, disabled, showSummary }: StudyWeekDaysProps) {
  const today = localDateValue(new Date());
  return (
      <div className="study-week-days" role="group" aria-label="Días de la semana">
        {Array.from({ length: 7 }, (_, index) => {
          const date = shiftLocalDay(week, index);
          const value = localDateValue(date);
          const summary = daySummary(date);
          return (
            <button type="button" key={value} className="study-week-day" disabled={disabled}
              aria-current={value === today ? "date" : undefined}
              aria-pressed={selectedDay === value}
              aria-label={`${localDayFormat.format(date)}${summary.count || showSummary ? `, ${summary.label}` : ""}`}
              onClick={() => onDayChange(date)}>
              <span>{shortDay.format(date)}</span>
              <strong>{date.getDate()}</strong>
              <span className="study-week-count" aria-hidden="true">{showSummary ? summary.label : summary.count || "·"}</span>
            </button>
          );
        })}
      </div>
  );
}
