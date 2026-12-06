import { useState, type FormEvent } from "react";
import type {
  ActivityReviewPayload,
  ActivityType,
  ExtractedActivity,
  ReviewStatus,
} from "../types/api";

const ACTIVITY_TYPE_LABELS: Record<ActivityType, string> = {
  exam: "Examen",
  assignment: "Tarea",
  project: "Proyecto",
  lab: "Laboratorio",
  reading: "Lectura",
  presentation: "Presentación",
  other: "Otro",
};

const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  pending: "Pendiente",
  approved: "Aprobada",
  rejected: "Rechazada",
  edited: "Editada",
};

function toDateTimeLocalValue(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function toIsoWithLocalOffset(localValue: string): string | null {
  const trimmed = localValue.trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hh = pad(Math.floor(abs / 60));
  const mm = pad(abs % 60);
  return `${trimmed}:00${sign}${hh}:${mm}`;
}

function getReviewBadgeClass(status: ReviewStatus): string {
  if (status === "approved") return "badge badge--success";
  if (status === "rejected") return "badge badge--danger";
  if (status === "edited") return "badge badge--info";
  return "badge badge--neutral";
}

interface ActivityReviewCardProps {
  activity: ExtractedActivity;
  isEditing: boolean;
  isSaving: boolean;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onQuickReview: (activityId: string, status: ReviewStatus) => Promise<void>;
  onSaveEdit: (
    activityId: string,
    payload: ActivityReviewPayload,
  ) => Promise<void>;
}

export function ActivityReviewCard({
  activity: act,
  isEditing,
  isSaving,
  onStartEdit,
  onCancelEdit,
  onQuickReview,
  onSaveEdit,
}: ActivityReviewCardProps) {
  const [editTitle, setEditTitle] = useState("");
  const [editType, setEditType] = useState<ActivityType>("assignment");
  const [editWeight, setEditWeight] = useState("");
  const [editEstimatedMinutes, setEditEstimatedMinutes] = useState("");
  const [editDueDate, setEditDueDate] = useState("");
  const [editDueTime, setEditDueTime] = useState("");
  const [editEndTime, setEditEndTime] = useState("");
  const [showTime, setShowTime] = useState(false);
  const [editNotes, setEditNotes] = useState("");
  const [attemptedSave, setAttemptedSave] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [reviewDecision, setReviewDecision] = useState<"approved" | "edited">(
    "edited",
  );
  const dateLabel = act.activity_type === "exam" ? "Fecha del examen" : "Fecha de evaluación";
  const confirmedDate = act.due_at ? new Date(act.due_at) : null;
  const extractedDate = act.due_date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const extractedTime = act.due_time?.match(/^([01]\d|2[0-3]):[0-5]\d/)?.[0];
  const parsedDueAt = editDueDate
    ? toIsoWithLocalOffset(`${editDueDate}T${editDueTime || "23:59"}`)
    : null;
  const parsedEndAt = editType === "exam" && editDueDate && editEndTime
    ? toIsoWithLocalOffset(`${editDueDate}T${editEndTime}`) : null;
  const minutes = Number(editEstimatedMinutes);
  const weight = editWeight.trim() === "" ? null : Number(editWeight);
  const fieldErrors = {
    date: parsedDueAt ? null : "Selecciona una fecha.",
    endTime: editType === "exam" && editEndTime && (!editDueTime || !parsedEndAt || !parsedDueAt || Date.parse(parsedEndAt) <= Date.parse(parsedDueAt))
      ? "Indica una hora de inicio y una hora de fin posterior el mismo día." : null,
    minutes: !editEstimatedMinutes.trim()
      ? "Indica los minutos de estudio."
      : Number.isInteger(minutes) && minutes >= 1 && minutes <= 10080
        ? null
        : "Ingresa un entero de 1 a 10 080.",
    title: editTitle.trim() ? null : "Escribe el título de la actividad.",
    weight: weight === null || (Number.isFinite(weight) && weight >= 0 && weight <= 100)
      ? null
      : "Ingresa un porcentaje entre 0 y 100.",
  };
  const firstInvalidField = Object.keys(fieldErrors).find(
    (field) => fieldErrors[field as keyof typeof fieldErrors],
  );

  function openEditor(decision: "approved" | "edited") {
    setAttemptedSave(false);
    setSaveError(null);
    setReviewDecision(decision);
    setEditTitle(act.title);
    setEditType(act.activity_type);
    setEditWeight(
      act.weight_percentage !== null ? String(act.weight_percentage) : "",
    );
    setEditEstimatedMinutes(
      act.estimated_minutes !== null ? String(act.estimated_minutes) : "",
    );
    const extractedTime = act.due_time?.match(/^([01]\d|2[0-3]):[0-5]\d/)?.[0];
    const [confirmedDay, confirmedTime] = toDateTimeLocalValue(act.due_at).split("T");
    const time = confirmedDay
      ? (confirmedTime === "23:59" ? "" : confirmedTime)
      : extractedTime ?? "";
    setEditDueDate(confirmedDay || act.due_date || "");
    setEditDueTime(time);
    const savedEnd = toDateTimeLocalValue(act.exam_end_at).split("T")[1];
    setEditEndTime(savedEnd || act.extracted_end_time?.match(/^([01]\d|2[0-3]):[0-5]\d/)?.[0] || "");
    setShowTime(Boolean(time));
    setEditNotes(act.review_notes ?? "");
    onStartEdit();
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving) return;
    setAttemptedSave(true);
    setSaveError(null);
    if (firstInvalidField) {
      const input = event.currentTarget.elements.namedItem(firstInvalidField);
      if (input instanceof HTMLInputElement) input.focus();
      return;
    }

    try {
      await onSaveEdit(act.id, {
        review_status: reviewDecision,
        title: editTitle.trim(),
        activity_type: editType,
        weight_percentage: weight,
        clear_weight: weight === null,
        estimated_minutes: minutes,
        due_at: parsedDueAt,
        exam_end_at: parsedEndAt,
        clear_exam_end_at: !parsedEndAt,
        review_notes: editNotes.trim() || null,
      });
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "No se pudieron guardar los cambios.");
    }
  }

  return (
    <article className="activity-card">
      <div className="activity-header">
        <div>
          <h4 className="activity-title">{act.title}</h4>
          <span className="course-card-meta">
            {ACTIVITY_TYPE_LABELS[act.activity_type]}
          </span>
        </div>

        <div className="btn-row">
          <span className={getReviewBadgeClass(act.review_status)}>
            {REVIEW_STATUS_LABELS[act.review_status]}
          </span>
          <span
            className={`badge ${
              act.evidence_valid ? "badge--success" : "badge--warning"
            }`}
          >
            {act.evidence_valid
              ? "Evidencia verificada"
              : "Evidencia no verificada"}
          </span>
        </div>
      </div>

      <div className="activity-meta">
        <span>
          <strong>{confirmedDate ? dateLabel : extractedDate ? "Fecha extraída" : dateLabel}:</strong>{" "}
          {confirmedDate
            ? confirmedDate.toLocaleString("es", {
                dateStyle: "short",
                ...(toDateTimeLocalValue(act.due_at).endsWith("T23:59") ? {} : { timeStyle: "short" }),
              })
            : extractedDate
              ? `${extractedDate[3]}/${extractedDate[2]}/${extractedDate[1]}${extractedTime ? `, ${extractedTime}` : ""} · Pendiente de confirmar`
              : "Por definir"}
        </span>
        {act.activity_type === "exam" && <span><strong>Fin del examen:</strong>{" "}
          {act.exam_end_at ? new Date(act.exam_end_at).toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" })
            : "Por confirmar; no se puede reservar el horario completo"}</span>}
        <span>
          <strong>Ponderación:</strong>{" "}
          {act.weight_percentage !== null ? `${act.weight_percentage}%` : "N/A"}
        </span>
        <span>
          <strong>Estimación:</strong>{" "}
          {act.estimated_minutes !== null
            ? `${act.estimated_minutes} min`
            : "Sin estimación"}
        </span>
      </div>

      <details className="activity-evidence">
        <summary>Ver evidencia · Página {act.source_page}</summary>
        <blockquote className="evidence-quote">
          &ldquo;{act.evidence_quote}&rdquo;
        </blockquote>
      </details>

      {act.review_notes && (
        <div className="course-card-meta">
          <strong>Notas de revisión:</strong> {act.review_notes}
        </div>
      )}

      {!isEditing && (
        <div className="btn-row">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={isSaving}
            onClick={() => openEditor("approved")}
          >
            {act.due_at
              ? "Editar fecha"
              : act.due_date
                ? "Confirmar fecha"
                : "Agregar fecha"}
          </button>
          <button
            type="button"
            className="btn btn-danger-outline btn-sm"
            disabled={isSaving}
            onClick={() => void onQuickReview(act.id, "rejected")}
          >
            Excluir
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={isSaving}
            onClick={() => openEditor("edited")}
          >
            Editar actividad
          </button>
        </div>
      )}

      {isEditing && (
        <form className="edit-box" noValidate onSubmit={(event) => void handleSave(event)}>
          <p className="form-help">Los campos con * son obligatorios.</p>
          {attemptedSave && firstInvalidField && (
            <p className="alert alert--error" role="alert">
              Revisa los campos marcados antes de guardar.
            </p>
          )}
          {saveError && <p className="alert alert--error" role="alert">{saveError}</p>}

          <div className="form-field">
            <label className="form-label" htmlFor={`edit-due-at-${act.id}`}>
              {dateLabel} *
            </label>
            <input
              id={`edit-due-at-${act.id}`}
              name="date"
              className="form-input"
              type="date"
              required
              value={editDueDate}
              aria-invalid={attemptedSave && Boolean(fieldErrors.date)}
              aria-describedby={attemptedSave && fieldErrors.date ? `date-error-${act.id}` : undefined}
              onChange={(e) => setEditDueDate(e.target.value)}
            />
            {attemptedSave && fieldErrors.date && (
              <small id={`date-error-${act.id}`} className="activity-field-error">{fieldErrors.date}</small>
            )}
            {parsedDueAt && (
              <small className="form-help">{new Date(parsedDueAt).toLocaleDateString("es", { dateStyle: "full" })}</small>
            )}
          </div>

          <div className="btn-row">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-expanded={showTime}
              aria-controls={`edit-time-field-${act.id}`}
              onClick={() => {
                if (showTime) setEditDueTime("");
                setShowTime(!showTime);
              }}
            >
              {showTime ? "Quitar hora" : "Agregar hora (opcional)"}
            </button>
          </div>
          <div className="form-field" id={`edit-time-field-${act.id}`} hidden={!showTime}>
            <label className="form-label" htmlFor={`edit-time-${act.id}`}>Hora (opcional)</label>
            <input
              id={`edit-time-${act.id}`}
              aria-describedby={`due-at-help-${act.id}`}
              className="form-input"
              type="time"
              value={editDueTime}
              onChange={(e) => setEditDueTime(e.target.value)}
            />
            <small id={`due-at-help-${act.id}`} className="form-help">
              Si no indicas una hora, el plan usa el final del día.
            </small>
          </div>
          {editType === "exam" && <div className="form-field">
            <label className="form-label" htmlFor={`edit-end-time-${act.id}`}>Hora de fin del examen (opcional)</label>
            <input id={`edit-end-time-${act.id}`} name="endTime" className="form-input" type="time"
              value={editEndTime} onChange={(event) => setEditEndTime(event.target.value)}
              aria-invalid={attemptedSave && Boolean(fieldErrors.endTime)} />
            {attemptedSave && fieldErrors.endTime && <small className="activity-field-error">{fieldErrors.endTime}</small>}
            <small className="form-help">Sirve para reservar el examen; es diferente del tiempo estimado de estudio. Si no la conoces, déjala vacía.</small>
          </div>}

          <div className="form-grid-2">
            <div className="form-field">
              <label className="form-label" htmlFor={`edit-minutes-${act.id}`}>
                Estimación (minutos) *
              </label>
              <input
                id={`edit-minutes-${act.id}`}
                name="minutes"
                className="form-input"
                type="number"
                min={1}
                max={10080}
                required
                value={editEstimatedMinutes}
                aria-invalid={attemptedSave && Boolean(fieldErrors.minutes)}
                aria-describedby={attemptedSave && fieldErrors.minutes ? `minutes-error-${act.id}` : undefined}
                onChange={(e) => setEditEstimatedMinutes(e.target.value)}
                placeholder="Ej. 120"
              />
              {attemptedSave && fieldErrors.minutes && (
                <small id={`minutes-error-${act.id}`} className="activity-field-error">{fieldErrors.minutes}</small>
              )}
            </div>
            <div className="form-field">
              <label className="form-label" htmlFor={`edit-title-${act.id}`}>
                Título *
              </label>
              <input
                id={`edit-title-${act.id}`}
                name="title"
                className="form-input"
                type="text"
                required
                value={editTitle}
                aria-invalid={attemptedSave && Boolean(fieldErrors.title)}
                aria-describedby={attemptedSave && fieldErrors.title ? `title-error-${act.id}` : undefined}
                onChange={(e) => setEditTitle(e.target.value)}
              />
              {attemptedSave && fieldErrors.title && (
                <small id={`title-error-${act.id}`} className="activity-field-error">{fieldErrors.title}</small>
              )}
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor={`edit-type-${act.id}`}>
                Tipo
              </label>
              <select
                id={`edit-type-${act.id}`}
                className="form-select"
                value={editType}
                onChange={(e) => setEditType(e.target.value as ActivityType)}
              >
                {Object.entries(ACTIVITY_TYPE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor={`edit-weight-${act.id}`}>
                Ponderación (%)
              </label>
              <input
                id={`edit-weight-${act.id}`}
                name="weight"
                className="form-input"
                type="number"
                min={0}
                max={100}
                step="any"
                value={editWeight}
                aria-invalid={attemptedSave && Boolean(fieldErrors.weight)}
                aria-describedby={attemptedSave && fieldErrors.weight ? `weight-error-${act.id}` : undefined}
                onChange={(e) => setEditWeight(e.target.value)}
              />
              {attemptedSave && fieldErrors.weight && (
                <small id={`weight-error-${act.id}`} className="activity-field-error">{fieldErrors.weight}</small>
              )}
            </div>
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor={`edit-notes-${act.id}`}>
              Notas de revisión
            </label>
            <input
              id={`edit-notes-${act.id}`}
              className="form-input"
              type="text"
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
            />
          </div>

          <div className="btn-row">
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={isSaving}
            >
              {isSaving ? "Guardando..." : "Guardar cambios"}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={isSaving}
              onClick={onCancelEdit}
            >
              Cancelar
            </button>
          </div>
        </form>
      )}
    </article>
  );
}
