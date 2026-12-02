import type {
  ExecutionStatus,
  ExtractionExecution,
  SyllabusDocument,
} from "../types/api";
import { ExecutionStage } from "./ExecutionStage";

const EXECUTION_STATUS_LABELS: Record<ExecutionStatus, string> = {
  pending: "En cola",
  running: "Analizando sílabo",
  completed: "Completado",
  failed: "Con error",
};

interface SyllabusDocumentsListProps {
  documents: SyllabusDocument[];
  documentsLoaded: boolean;
  documentsError: string | null;
  selectedDocId: string | null;
  selectedExecution: ExtractionExecution | null;
  execution: ExtractionExecution | null;
  canStartOperation: boolean;
  onSelectDocument: (documentId: string) => void;
  onStartExtraction: (documentId: string) => void;
}

export function SyllabusDocumentsList({
  documents,
  documentsLoaded,
  documentsError,
  selectedDocId,
  selectedExecution,
  execution,
  canStartOperation,
  onSelectDocument,
  onStartExtraction,
}: SyllabusDocumentsListProps) {
  return (
    <>
      <h3 className="section-title">Documentos del curso</h3>
      {!documentsLoaded && !documentsError && (
        <div className="loading-state" role="status">
          Cargando documentos...
        </div>
      )}

      {documentsError && (
        <p role="alert" className="alert alert--error">
          {documentsError}
        </p>
      )}

      {documentsLoaded && documents.length === 0 && (
        <div className="empty-state">
          <p className="empty-state-title">Sin sílabos cargados</p>
          <p className="empty-state-text empty-state-text--compact">
            Sube un archivo PDF para comenzar la extracción de actividades.
          </p>
        </div>
      )}

      {documents.length > 0 && (
        <ul className="item-list">
          {documents.map((doc) => {
            const isSelected = selectedDocId === doc.id;
            return (
              <li
                key={doc.id}
                className={`doc-row${isSelected ? " is-selected" : ""}`}
              >
                <div>
                  <strong>{doc.filename}</strong>{" "}
                  <span className="course-card-meta">
                    ({(doc.file_size / 1024).toFixed(1)} KB)
                  </span>
                </div>
                <div className="btn-row">
                  <button
                    type="button"
                    className={`btn btn-sm ${
                      isSelected ? "btn-navy" : "btn-secondary"
                    }`}
                    onClick={() => onSelectDocument(doc.id)}
                  >
                    Ver actividades
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!canStartOperation}
                    onClick={() => onStartExtraction(doc.id)}
                  >
                    {selectedExecution?.document_id === doc.id &&
                    selectedExecution.status === "failed"
                      ? "Reintentar análisis"
                      : "Extraer con IA"}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {execution && (
        <div
          className={`alert alert--mt ${
            execution.status === "failed"
              ? "alert--error"
              : execution.status === "completed"
                ? "alert--success"
                : "alert--info"
          }`}
          role="status"
        >
          <strong>Estado de extracción:</strong>{" "}
          {EXECUTION_STATUS_LABELS[execution.status]}
          {execution.document_id !== selectedDocId && (
            <span>
              {" · "}
              {documents.find((item) => item.id === execution.document_id)
                ?.filename ?? "Otro documento del curso"}
            </span>
          )}
          <ExecutionStage execution={execution} />
          {execution.total_pages !== null && (
            <span>
              {" "}
              — {execution.processed_pages}/{execution.total_pages} páginas,{" "}
              {execution.activities_count} actividades,{" "}
              {execution.conflicts_count} conflictos
            </span>
          )}
          {execution.error_message && (
            <p className="alert-detail">{execution.error_message}</p>
          )}
        </div>
      )}
    </>
  );
}
