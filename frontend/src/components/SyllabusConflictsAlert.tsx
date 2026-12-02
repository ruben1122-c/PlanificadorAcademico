import type { ExtractionConflict } from "../types/api";

const SEVERITY_LABELS: Record<ExtractionConflict["severity"], string> = {
  info: "Información",
  warning: "Advertencia",
  error: "Crítico",
};

interface SyllabusConflictsAlertProps {
  conflicts: ExtractionConflict[];
}

export function SyllabusConflictsAlert({
  conflicts,
}: SyllabusConflictsAlertProps) {
  if (conflicts.length === 0) return null;

  return (
    <div className="alert alert--warning alert--mb-lg">
      <h3 className="section-title alert-heading">
        Conflictos y advertencias ({conflicts.length})
      </h3>
      <ul className="item-list">
        {conflicts.map((conflict) => (
          <li key={conflict.id}>
            <span
              className={`badge ${
                conflict.severity === "error"
                  ? "badge--danger"
                  : conflict.severity === "warning"
                    ? "badge--warning"
                    : "badge--info"
              }`}
            >
              {SEVERITY_LABELS[conflict.severity]}
            </span>{" "}
            {conflict.message}
            {conflict.source_page !== null && ` (Pág. ${conflict.source_page})`}
          </li>
        ))}
      </ul>
    </div>
  );
}
