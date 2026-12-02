import { announceSyllabusChange, useSyllabusStatus } from "../hooks/useSyllabusStatus";
import { ActivityReviewCard } from "./ActivityReviewCard";
import { SyllabusConflictsAlert } from "./SyllabusConflictsAlert";
import { SyllabusDocumentsList } from "./SyllabusDocumentsList";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ApiError,
  getDocumentActivities,
  listCourseDocuments,
  reserveSyllabusUpload,
  reviewActivity,
  startDocumentExtraction,
  uploadCourseDocument,
} from "../api/client";
import type {
  ActiveSyllabusUpload,
  ActivityReviewPayload,
  Course,
  ExtractedActivity,
  ExtractionConflict,
  ReviewStatus,
  SyllabusDocument,
  UploadReservation,
} from "../types/api";

interface SyllabusSectionProps {
  token: string;
  userId: string;
  course: Course | null;
  visible: boolean;
  documentId: string | null;
  onDocumentChange: (courseId: string, documentId: string | null, mode?: "push" | "replace") => void;
  onGoToCourses: () => void;
  onGoToNewCourse: () => void;
}

function saveUploadAttempt(key: string, attempt: UploadReservation | null) {
  try {
    if (attempt) sessionStorage.setItem(key, JSON.stringify(attempt));
    else sessionStorage.removeItem(key);
  } catch {
    // The server can recover the current operation if storage is disabled.
  }
}

function readUploadAttempt(key: string): UploadReservation | null {
  try {
    const saved = sessionStorage.getItem(key);
    if (!saved) return null;
    const attempt: Partial<UploadReservation> | null = JSON.parse(saved);
    if (typeof attempt?.upload_id === "string"
      && typeof attempt.expires_at === "string"
      && Number.isFinite(Date.parse(attempt.expires_at))) {
      return { upload_id: attempt.upload_id, expires_at: attempt.expires_at };
    }
  } catch {
    return null;
  }
  return null;
}

export function SyllabusSection({
  token,
  userId,
  course,
  visible,
  documentId,
  onDocumentChange,
  onGoToCourses,
  onGoToNewCourse,
}: SyllabusSectionProps) {
  const [documents, setDocuments] = useState<SyllabusDocument[]>([]);
  const [documentsLoaded, setDocumentsLoaded] = useState(false);
  const [documentsError, setDocumentsError] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [startingExtraction, setStartingExtraction] = useState(false);

  const [activities, setActivities] = useState<ExtractedActivity[]>([]);
  const [conflicts, setConflicts] = useState<ExtractionConflict[]>([]);
  const [activityDocumentId, setActivityDocumentId] = useState<string | null>(null);
  const [activitiesError, setActivitiesError] = useState<string | null>(null);

  const [editingActivityId, setEditingActivityId] = useState<string | null>(null);
  const [savingReviewId, setSavingReviewId] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const courseId = course?.id ?? null;
  const uploadAttemptKey = `planificador_upload:${userId}:${courseId}`;
  const mounted = useRef(false);
  const previousUpload = useRef<ActiveSyllabusUpload | null>(null);
  const uploadAttempt = useRef<UploadReservation | null>(null);
  const authorizedDocumentId = documents.some((item) => item.id === documentId)
    ? documentId
    : null;
  const { snapshot, statusError, refreshStatus } = useSyllabusStatus(
    token, courseId, authorizedDocumentId, visible,
  );
  const status = snapshot?.status;
  const selectedDocId = authorizedDocumentId ?? (
    documentId && !documentsLoaded ? null : status?.document?.id ?? documents[0]?.id ?? null
  );
  const selectedExecution = status?.execution?.document_id === selectedDocId
    ? status.execution
    : null;
  const completedExecutionId = selectedExecution?.status === "completed"
    ? selectedExecution.id
    : null;
  const execution = status?.active_execution ?? selectedExecution;
  const courseBusy = Boolean(status?.upload || status?.active_execution);
  const canStartOperation = Boolean(status)
    && !statusError && !courseBusy && !uploading && !startingExtraction;
  const activitiesLoading = selectedDocId !== activityDocumentId && !activitiesError;
  const visibleConflicts = conflicts.filter((conflict) =>
    conflict.conflict_type !== "missing_due_date" ||
    !activities.some((activity) =>
      activity.id === conflict.activity_id &&
      (activity.due_at || activity.review_status === "rejected"),
    ),
  );

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    uploadAttempt.current = readUploadAttempt(uploadAttemptKey);
  }, [uploadAttemptKey]);

  useEffect(() => {
    if (!courseId || !visible || documentsLoaded) return;
    const controller = new AbortController();
    const { signal } = controller;
    setDocumentsError(null);

    void listCourseDocuments(token, courseId, signal)
      .then((list) => {
        if (signal.aborted) return;
        setDocuments((current) => [
          ...current.filter((document) => !list.some((item) => item.id === document.id)),
          ...list,
        ]);
        setDocumentsLoaded(true);
      })
      .catch((err) => {
        if (!signal.aborted) {
          setDocumentsError(err instanceof Error ? err.message : "No se pudieron cargar los documentos.");
        }
      });
    return () => controller.abort();
  }, [token, courseId, visible, documentsLoaded]);

  useEffect(() => {
    const latest = snapshot?.latestDocument;
    if (latest) {
      setDocuments((current) => current.some((item) => item.id === latest.id)
        ? current
        : [latest, ...current]);
    }
    if (!snapshot) return;
    const previous = previousUpload.current;
    previousUpload.current = snapshot.status.upload;
    if (snapshot.status.upload || uploading) return;
    const attempt = uploadAttempt.current;
    if (attempt && courseId && latest?.id === attempt.upload_id) {
      uploadAttempt.current = null;
      saveUploadAttempt(uploadAttemptKey, null);
      if (!documentId) onDocumentChange(courseId, latest.id);
      setError(null);
      setNotice("PDF guardado. Puedes iniciar la extracción desde la lista de documentos.");
      return;
    }
    const expiry = attempt?.expires_at ?? previous?.expires_at;
    if (expiry && Date.parse(expiry) <= Date.now()) {
      uploadAttempt.current = null;
      saveUploadAttempt(uploadAttemptKey, null);
      setError(null);
      setNotice("La reserva venció. Si el PDF no aparece en la lista, vuelve a seleccionarlo.");
    }
  }, [snapshot, courseId, uploadAttemptKey, uploading, documentId, onDocumentChange]);

  useEffect(() => {
    if (courseId && documentsLoaded && documentId && !authorizedDocumentId) {
      onDocumentChange(courseId, null);
    }
  }, [courseId, documentsLoaded, documentId, authorizedDocumentId, onDocumentChange]);

  useEffect(() => {
    setEditingActivityId(null);
    setActivitiesError(null);
    setActivityDocumentId(null);
    if (!selectedDocId || !visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    void getDocumentActivities(token, selectedDocId, signal)
      .then((result) => {
        if (signal.aborted) return;
        setActivities(result.activities);
        setConflicts(result.conflicts);
        setActivityDocumentId(selectedDocId);
      })
      .catch((err) => {
        if (!signal.aborted) {
          setActivitiesError(err instanceof Error ? err.message : "No se pudieron cargar las actividades.");
        }
      });
    return () => controller.abort();
  }, [selectedDocId, completedExecutionId, token, visible]);

  if (!course || !courseId) {
    return (
      <div className="card">
        <div className="empty-state">
          <p className="empty-state-title">No hay un curso activo</p>
          <p className="empty-state-text">
            Selecciona o crea un curso para subir su sílabo y revisar las
            actividades extraídas.
          </p>
          <div className="btn-row btn-row--center">
            <button
              type="button"
              className="btn btn-primary"
              onClick={onGoToCourses}
            >
              Ir a Mis cursos
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onGoToNewCourse}
            >
              Crear curso
            </button>
          </div>
        </div>
      </div>
    );
  }

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!courseId || !canStartOperation) return;
    const form = event.currentTarget;
    if (!selectedFile) {
      setError("Selecciona un archivo PDF antes de subir.");
      return;
    }

    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const reservation = await reserveSyllabusUpload(token, courseId, selectedFile.name);
      announceSyllabusChange(courseId);
      uploadAttempt.current = reservation;
      saveUploadAttempt(uploadAttemptKey, reservation);
      if (mounted.current) onDocumentChange(courseId, null);
      const uploaded = await uploadCourseDocument(token, courseId, selectedFile, reservation.upload_id);
      uploadAttempt.current = null;
      saveUploadAttempt(uploadAttemptKey, null);
      if (!mounted.current) return;
      setDocuments((current) => [uploaded, ...current.filter((item) => item.id !== uploaded.id)]);
      onDocumentChange(courseId, uploaded.id);
      setSelectedFile(null);
      form.reset();
      setNotice("PDF guardado. Puedes iniciar la extracción desde la lista de documentos.");
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof ApiError && err.status === 409) {
        setNotice("La carga no pudo continuar. Revisa el estado del curso antes de reintentar.");
      } else {
        if (err instanceof ApiError && [413, 415, 422].includes(err.status)) {
          uploadAttempt.current = null;
          saveUploadAttempt(uploadAttemptKey, null);
          onDocumentChange(courseId, authorizedDocumentId);
        }
        setError(err instanceof Error ? err.message : "No se pudo subir el sílabo.");
      }
    } finally {
      announceSyllabusChange(courseId);
      if (mounted.current) {
        refreshStatus();
        setUploading(false);
      }
    }
  }

  async function handleStartExtraction(targetDocumentId: string) {
    if (!courseId || !canStartOperation) return;
    onDocumentChange(courseId, targetDocumentId, "push");
    setStartingExtraction(true);
    setError(null);
    setNotice(null);
    try {
      await startDocumentExtraction(token, targetDocumentId);
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof ApiError && err.status === 409) {
        setNotice("Ya hay una carga o un análisis en curso. Se actualizó el seguimiento del curso.");
      } else {
        setError(err instanceof Error ? err.message : "No se pudo iniciar la extracción.");
      }
    } finally {
      announceSyllabusChange(courseId);
      if (mounted.current) {
        refreshStatus();
        setStartingExtraction(false);
      }
    }
  }

  async function handleQuickReview(
    activityId: string,
    reviewStatus: ReviewStatus,
  ) {
    setSavingReviewId(activityId);
    setError(null);
    try {
      const updated = await reviewActivity(token, activityId, {
        review_status: reviewStatus,
      });
      setActivities((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Error guardando revisión",
      );
    } finally {
      setSavingReviewId(null);
    }
  }

  async function handleSaveEdit(
    activityId: string,
    payload: ActivityReviewPayload,
  ) {
    setSavingReviewId(activityId);
    setError(null);
    try {
      const updated = await reviewActivity(token, activityId, payload);
      setActivities((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setEditingActivityId(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Error editando la actividad",
      );
    } finally {
      setSavingReviewId(null);
    }
  }

  return (
    <div className="panel-grid">
      <div className="card">
        <div className="card-header">
          <div>
            <span className="badge badge--teal">{course.code}</span>
            <h2 className="card-title card-title--spaced">
              Sílabo y revisión — {course.name}
            </h2>
            <p className="card-subtitle">
              Sube el sílabo en PDF, extrae las actividades y valida su
              evidencia antes de planificar.
            </p>
          </div>
        </div>

        <form className="upload-form" onSubmit={(e) => void handleUpload(e)}>
          <div className="form-field upload-field">
            <label className="form-label" htmlFor="syllabus-pdf-upload">
              Archivo de sílabo (PDF)
            </label>
            <input
              key={courseId}
              id="syllabus-pdf-upload"
              className="file-input"
              type="file"
              accept="application/pdf,.pdf"
              disabled={!canStartOperation}
              onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
            />
          </div>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!canStartOperation || !selectedFile}
          >
            {uploading ? "Subiendo PDF..." : "Subir sílabo PDF"}
          </button>
        </form>

        {error && (
          <div className="alert alert--error alert--mt" role="alert">
            {error}
          </div>
        )}

        {notice && (
          <div className="alert alert--info alert--mt" role="status">
            {notice}
          </div>
        )}
        {!status && !statusError && !uploading && !startingExtraction && (
          <p className="loading-state alert--mt" role="status">
            Consultando estado del curso...
          </p>
        )}
        {statusError && (
          <div className="alert alert--error alert--mt" role="alert">
            No se pudo verificar el estado del curso. {statusError}{" "}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={refreshStatus}
            >
              Actualizar estado
            </button>
          </div>
        )}
        {status?.upload && (
          <div className="alert alert--info alert--mt" role="status">
            <strong>
              {status.upload.status === "receiving"
                ? "Recibiendo PDF"
                : "Carga pendiente"}
              :
            </strong>{" "}
            {status.upload.filename}. Si la carga se interrumpió, podrás volver
            a seleccionar el archivo después de las{" "}
            {new Date(status.upload.expires_at).toLocaleTimeString("es", {
              hour: "2-digit",
              minute: "2-digit",
            })}
            .
          </div>
        )}

        <hr className="divider divider--spaced" />

        <SyllabusDocumentsList
          documents={documents}
          documentsLoaded={documentsLoaded}
          documentsError={documentsError}
          selectedDocId={selectedDocId}
          selectedExecution={selectedExecution}
          execution={execution}
          canStartOperation={canStartOperation}
          onSelectDocument={(docId) => onDocumentChange(courseId, docId, "push")}
          onStartExtraction={(docId) => void handleStartExtraction(docId)}
        />
      </div>

      {selectedDocId && (
        <div className="card">
          {activitiesLoading && (
            <div className="loading-state" role="status">
              Cargando actividades y conflictos...
            </div>
          )}

          {activitiesError && (
            <p role="alert" className="alert alert--error">
              {activitiesError}
            </p>
          )}

          {activityDocumentId === selectedDocId && (
            <SyllabusConflictsAlert conflicts={visibleConflicts} />
          )}

          {activityDocumentId === selectedDocId && activities.length === 0 && (
            <div className="empty-state">
              <p className="empty-state-title">Sin actividades extraídas</p>
              <p className="empty-state-text empty-state-text--compact">
                Ejecuta &ldquo;Extraer con IA&rdquo; sobre el documento para
                identificar evaluaciones y tareas.
              </p>
            </div>
          )}

          {activityDocumentId === selectedDocId && activities.length > 0 && (
            <div className="panel-grid">
              <div className="card-header card-header--compact">
                <h3 className="card-title">
                  Revisión de actividades ({activities.length})
                </h3>
              </div>

              {activities.map((act) => (
                <ActivityReviewCard
                  key={act.id}
                  activity={act}
                  isEditing={editingActivityId === act.id}
                  isSaving={savingReviewId === act.id}
                  onStartEdit={() => setEditingActivityId(act.id)}
                  onCancelEdit={() => setEditingActivityId(null)}
                  onQuickReview={handleQuickReview}
                  onSaveEdit={handleSaveEdit}
                  onValidationError={setError}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
