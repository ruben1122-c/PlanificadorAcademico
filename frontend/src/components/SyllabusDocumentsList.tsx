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
  document: SyllabusDocument | null;
  statusLoaded: boolean;
  selectionRequired: boolean;
  documents: SyllabusDocument[];
  documentsLoaded: boolean;
  documentsError: string | null;
  completedExecutionId: string | null;
  execution: ExtractionExecution | null;
  canStartOperation: boolean;
  onActivateDocument: (documentId: string) => void;
  onStartExtraction: (documentId: string) => void;
}

function DocumentDetails({ document }: { document: SyllabusDocument }) {
  return (
    <div>
      <strong>{document.filename}</strong>{" "}
      <span className="course-card-meta">
        ({(document.file_size / 1024).toFixed(1)} KB)
      </span>
    </div>
  );
}

export function SyllabusDocumentsList({
  document,
  statusLoaded,
  selectionRequired,
  documents,
  documentsLoaded,
  documentsError,
  completedExecutionId,
  execution,
  canStartOperation,
  onActivateDocument,
  onStartExtraction,
}: SyllabusDocumentsListProps) {
  return (
    <>
      <h3 className="section-title">Sílabo activo</h3>
      {statusLoaded && !document && !selectionRequired && (
        <div className="empty-state">
          <p className="empty-state-title">Sin sílabo cargado</p>
          <p className="empty-state-text empty-state-text--compact">
            Sube un PDF para comenzar la extracción de actividades.
          </p>
        </div>
      )}

      {selectionRequired && (
        <>
          <p>Elige el PDF que corresponde a este curso o sube uno nuevo.</p>
          {!documentsLoaded && !documentsError && (
            <div className="loading-state" role="status">Cargando documentos…</div>
          )}
          {documentsError && (
            <p role="alert" className="alert alert--error">{documentsError}</p>
          )}
          <ul className="item-list">
            {documents.map((candidate) => (
              <li className="doc-row" key={candidate.id}>
                <DocumentDetails document={candidate} />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={!canStartOperation}
                  onClick={() => onActivateDocument(candidate.id)}
                >
                  Dejar como sílabo activo
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {document && (
        <div className="doc-row is-selected">
          <DocumentDetails document={document} />
          <div className="btn-row">
            {completedExecutionId && (
              <button
                type="button"
                className="btn btn-navy btn-sm"
                onClick={() => window.document.getElementById("actividades-del-silabo")?.scrollIntoView()}
              >
                Ver actividades
              </button>
            )}
            {(!completedExecutionId || execution?.status === "failed") && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!canStartOperation}
                onClick={() => onStartExtraction(document.id)}
              >
                {execution?.status === "failed" ? "Reintentar análisis" : "Extraer con IA"}
              </button>
            )}
          </div>
        </div>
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
