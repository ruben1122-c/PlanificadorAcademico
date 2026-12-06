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
  selectActiveSyllabus,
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
  const [selectingSyllabus, setSelectingSyllabus] = useState(false);

  const [activities, setActivities] = useState<ExtractedActivity[]>([]);
  const [conflicts, setConflicts] = useState<ExtractionConflict[]>([]);
  const [loadedExecutionId, setLoadedExecutionId] = useState<string | null>(null);
  const [activitiesError, setActivitiesError] = useState<string | null>(null);

  const [editingActivityIds, setEditingActivityIds] = useState<Set<string>>(() => new Set());
  const [savingReviewIds, setSavingReviewIds] = useState<Set<string>>(() => new Set());

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const courseId = course?.id ?? null;
  const uploadAttemptKey = `planificador_upload:${userId}:${courseId}`;
  const mounted = useRef(false);
  const previousUpload = useRef<ActiveSyllabusUpload | null>(null);
  const uploadAttempt = useRef<UploadReservation | null>(null);
  const { status, statusError, refreshStatus } = useSyllabusStatus(token, courseId, visible);
  const selectedDocId = status?.document?.id ?? null;
  const selectionRequired = status?.selection_required ?? false;
  const selectedExecution = status?.execution ?? null;
  const completedExecutionId = status?.completed_execution_id ?? null;
  const execution = status?.active_execution ?? selectedExecution;
  const courseBusy = Boolean(status?.upload || status?.active_execution);
  const canStartOperation = Boolean(status)
    && !statusError && !courseBusy && !uploading && !startingExtraction && !selectingSyllabus;
  const activitiesLoaded = Boolean(completedExecutionId) && loadedExecutionId === completedExecutionId;
  const activitiesLoading = Boolean(completedExecutionId) && !activitiesLoaded && !activitiesError;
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
    if (!courseId || !visible || !selectionRequired || documentsLoaded) return;
    const controller = new AbortController();
    const { signal } = controller;
    setDocumentsError(null);

    void listCourseDocuments(token, courseId, signal)
      .then((list) => {
        if (signal.aborted) return;
        setDocuments(list);
        setDocumentsLoaded(true);
      })
      .catch((err) => {
        if (!signal.aborted) {
          setDocumentsError(err instanceof Error ? err.message : "No se pudieron cargar los documentos.");
        }
      });
    return () => controller.abort();
  }, [token, courseId, visible, selectionRequired, documentsLoaded]);

  useEffect(() => {
    if (!status) return;
    const latest = status.document;
    const previous = previousUpload.current;
    previousUpload.current = status.upload;
    if (status.upload || uploading) return;
    const attempt = uploadAttempt.current;
    if (attempt && courseId && latest?.id === attempt.upload_id) {
      uploadAttempt.current = null;
      saveUploadAttempt(uploadAttemptKey, null);
      setError(null);
      setNotice("PDF guardado. Puedes iniciar la extracción del sílabo activo.");
      return;
    }
    const expiry = attempt?.expires_at ?? previous?.expires_at;
    if (expiry && Date.parse(expiry) <= Date.now()) {
      uploadAttempt.current = null;
      saveUploadAttempt(uploadAttemptKey, null);
      setError(null);
      setNotice("La reserva venció. Selecciona el PDF para volver a intentar la carga.");
    }
  }, [status, courseId, uploadAttemptKey, uploading]);

  useEffect(() => {
    if (courseId && status && !uploading && !selectingSyllabus && documentId && documentId !== selectedDocId) {
      onDocumentChange(courseId, selectedDocId, "replace");
    }
  }, [courseId, status, uploading, selectingSyllabus, documentId, selectedDocId, onDocumentChange]);

  useEffect(() => {
    setEditingActivityIds(new Set());
    setActivitiesError(null);
    setLoadedExecutionId(null);
    if (!selectedDocId || !completedExecutionId || !visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    void getDocumentActivities(token, selectedDocId, signal)
      .then((result) => {
        if (signal.aborted) return;
        setActivities(result.activities);
        setConflicts(result.conflicts);
        setLoadedExecutionId(completedExecutionId);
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
    if (
      status?.document &&
      !window.confirm(`¿Activar «${selectedFile.name}» como sílabo de «${course?.name}»? Tendrás que revisar las actividades del sílabo activo antes de generar un cronograma nuevo.`)
    ) return;

    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const reservation = await reserveSyllabusUpload(token, courseId, selectedFile.name);
      announceSyllabusChange(courseId);
      uploadAttempt.current = reservation;
      saveUploadAttempt(uploadAttemptKey, reservation);
      const uploaded = await uploadCourseDocument(token, courseId, selectedFile, reservation.upload_id);
      uploadAttempt.current = null;
      saveUploadAttempt(uploadAttemptKey, null);
      if (!mounted.current) return;
      onDocumentChange(courseId, uploaded.id);
      setSelectedFile(null);
      form.reset();
      setNotice("PDF guardado. Puedes iniciar la extracción del sílabo activo.");
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof ApiError && err.status === 409) {
        setNotice("La carga no pudo continuar. Revisa el estado del curso antes de reintentar.");
      } else {
        if (err instanceof ApiError && [413, 415, 422].includes(err.status)) {
          uploadAttempt.current = null;
          saveUploadAttempt(uploadAttemptKey, null);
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

  async function handleSelectSyllabus(targetDocumentId: string) {
    if (!courseId || !selectionRequired || !canStartOperation) return;
    setSelectingSyllabus(true);
    setError(null);
    setNotice(null);
    try {
      await selectActiveSyllabus(token, courseId, targetDocumentId);
      if (mounted.current) onDocumentChange(courseId, targetDocumentId, "replace");
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "No se pudo seleccionar el sílabo.");
    } finally {
      announceSyllabusChange(courseId);
      if (mounted.current) {
        refreshStatus();
        setSelectingSyllabus(false);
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
    setSavingReviewIds((previous) => new Set(previous).add(activityId));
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
      setSavingReviewIds((previous) => {
        const next = new Set(previous);
        next.delete(activityId);
        return next;
      });
    }
  }

  async function handleSaveEdit(
    activityId: string,
    payload: ActivityReviewPayload,
  ) {
    setSavingReviewIds((previous) => new Set(previous).add(activityId));
    setError(null);
    try {
      const updated = await reviewActivity(token, activityId, payload);
      setActivities((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      setEditingActivityIds((previous) => {
        const next = new Set(previous);
        next.delete(activityId);
        return next;
      });
    } finally {
      setSavingReviewIds((previous) => {
        const next = new Set(previous);
        next.delete(activityId);
        return next;
      });
    }
  }

  return (
    <div className="panel-grid syllabus-workspace">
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
              {status?.document ? "Nuevo sílabo (PDF)" : "Archivo de sílabo (PDF)"}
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
            {uploading ? "Subiendo PDF..." : status?.document ? "Actualizar sílabo" : "Subir sílabo PDF"}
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
          document={status?.document ?? null}
          selectionRequired={selectionRequired}
          statusLoaded={Boolean(status)}
          documents={documents}
          documentsLoaded={documentsLoaded}
          documentsError={documentsError}
          completedExecutionId={completedExecutionId}
          execution={execution}
          canStartOperation={canStartOperation}
          onActivateDocument={(docId) => void handleSelectSyllabus(docId)}
          onStartExtraction={(docId) => void handleStartExtraction(docId)}
        />
      </div>

      {selectedDocId && completedExecutionId && (
        <div className="card" id="actividades-del-silabo">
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

          {activitiesLoaded && (
            <SyllabusConflictsAlert conflicts={visibleConflicts} />
          )}

          {activitiesLoaded && activities.length === 0 && (
            <div className="empty-state">
              <p className="empty-state-title">Sin actividades extraídas</p>
              <p className="empty-state-text empty-state-text--compact">
                La extracción de este sílabo no encontró evaluaciones ni tareas.
              </p>
            </div>
          )}

          {activitiesLoaded && activities.length > 0 && (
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
                  isEditing={editingActivityIds.has(act.id)}
                  isSaving={savingReviewIds.has(act.id)}
                  onStartEdit={() => setEditingActivityIds((previous) => new Set(previous).add(act.id))}
                  onCancelEdit={() => setEditingActivityIds((previous) => {
                    const next = new Set(previous);
                    next.delete(act.id);
                    return next;
                  })}
                  onQuickReview={handleQuickReview}
                  onSaveEdit={handleSaveEdit}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
