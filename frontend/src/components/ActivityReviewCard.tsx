import { useState } from "react";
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
  onValidationError: (message: string) => void;
}

export function ActivityReviewCard({
  activity: act,
  isEditing,
  isSaving,
  onStartEdit,
  onCancelEdit,
  onQuickReview,
  onSaveEdit,
  onValidationError,
}: ActivityReviewCardProps) {
  const [editTitle, setEditTitle] = useState("");
  const [editType, setEditType] = useState<ActivityType>("assignment");
  const [editWeight, setEditWeight] = useState("");
  const [editEstimatedMinutes, setEditEstimatedMinutes] = useState("");
  const [editDueAt, setEditDueAt] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [reviewDecision, setReviewDecision] = useState<"approved" | "edited">(
    "edited",
  );

  function openEditor(decision: "approved" | "edited") {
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
    setEditDueAt(
      toDateTimeLocalValue(act.due_at) ||
        (act.due_date ? `${act.due_date}T${extractedTime ?? "23:59"}` : ""),
    );
    setEditNotes(act.review_notes ?? "");
    onStartEdit();
  }

  async function handleSave() {
    const parsedWeight =
      editWeight.trim() === "" ? null : Number.parseFloat(editWeight);
    const parsedEstimatedMinutes =
      editEstimatedMinutes.trim() === ""
        ? null
        : Number.parseInt(editEstimatedMinutes, 10);
    const parsedDueAt = toIsoWithLocalOffset(editDueAt);
    if (!parsedDueAt || !parsedEstimatedMinutes || parsedEstimatedMinutes <= 0) {
      onValidationError(
        "Confirma el vencimiento e indica una duración mayor a cero.",
      );
      return;
    }

    await onSaveEdit(act.id, {
      review_status: reviewDecision,
      title: editTitle,
      activity_type: editType,
      weight_percentage:
        parsedWeight !== null && !Number.isNaN(parsedWeight)
          ? parsedWeight
          : null,
      clear_weight: editWeight.trim() === "",
      estimated_minutes:
        parsedEstimatedMinutes !== null &&
        !Number.isNaN(parsedEstimatedMinutes)
          ? parsedEstimatedMinutes
          : null,
      clear_estimated_minutes: editEstimatedMinutes.trim() === "",
      due_at: parsedDueAt,
      clear_due_at: editDueAt.trim() === "",
      review_notes: editNotes.trim() || null,
    });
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
          <strong>Fecha en el sílabo:</strong> {act.due_date ?? "Sin fecha"}
          {act.due_time ? ` (${act.due_time})` : ""}
        </span>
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
        <span>
          <strong>Vencimiento para tu plan:</strong>{" "}
          {act.due_at
            ? new Date(act.due_at).toLocaleString("es", {
                dateStyle: "short",
                timeStyle: "short",
              })
            : "Pendiente de confirmar"}
          {act.due_at && !act.due_date && " · Fecha ingresada por ti"}
        </span>
        <span>
          <strong>Página:</strong> {act.source_page}
        </span>
      </div>

      <blockquote className="evidence-quote">
        &ldquo;{act.evidence_quote}&rdquo;
      </blockquote>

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
              ? "Editar vencimiento"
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
        <div className="edit-box">
          <div className="form-grid-2">
            <div className="form-field">
              <label className="form-label" htmlFor={`edit-title-${act.id}`}>
                Título
              </label>
              <input
                id={`edit-title-${act.id}`}
                className="form-input"
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
              />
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
                className="form-input"
                type="number"
                min={0}
                max={100}
                step="0.1"
                value={editWeight}
                onChange={(e) => setEditWeight(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor={`edit-minutes-${act.id}`}>
                Estimación (minutos)
              </label>
              <input
                id={`edit-minutes-${act.id}`}
                className="form-input"
                type="number"
                min={1}
                max={10080}
                value={editEstimatedMinutes}
                onChange={(e) => setEditEstimatedMinutes(e.target.value)}
                placeholder="Ej. 120"
              />
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor={`edit-due-at-${act.id}`}>
                Fecha y hora para tu plan
              </label>
              <input
                id={`edit-due-at-${act.id}`}
                aria-describedby={`due-at-help-${act.id}`}
                className="form-input"
                type="datetime-local"
                value={editDueAt}
                onChange={(e) => setEditDueAt(e.target.value)}
              />
              <small id={`due-at-help-${act.id}`} className="form-help">
                Hora local. Si el docente cambió la fecha, usa el nuevo
                vencimiento.
              </small>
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
              type="button"
              className="btn btn-primary btn-sm"
              disabled={isSaving}
              onClick={() => void handleSave()}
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
        </div>
      )}
    </article>
  );
}
