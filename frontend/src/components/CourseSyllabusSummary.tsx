import { useEffect, useState } from "react";
import { getCourseSyllabusStatus, getDocumentActivities } from "../api/client";
import type { CourseSyllabusStatus, ExtractedActivity } from "../types/api";

interface Props {
  token: string;
  courseId: string;
  visible: boolean;
  refreshVersion: number;
  onOpen: (target: "syllabus" | "schedule") => void;
}

type Summary = { status: CourseSyllabusStatus; activities: ExtractedActivity[] };

export function CourseSyllabusSummary({ token, courseId, visible, refreshVersion, onOpen }: Props) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    let timer: number | undefined;
    setSummary(null);
    setError(false);

    async function load() {
      try {
        const status = await getCourseSyllabusStatus(token, courseId, controller.signal);
        let activities: ExtractedActivity[] = [];
        if (status.document && status.completed_execution_id) {
          const response = await getDocumentActivities(token, status.document.id, controller.signal);
          activities = response.activities.filter((item) => item.execution_id === status.completed_execution_id);
        }
        if (controller.signal.aborted) return;
        setSummary({ status, activities });
        setError(false);
        if (status.active_execution || status.upload) timer = window.setTimeout(() => void load(), 3000);
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [token, courseId, visible, refreshVersion, retry]);

  if (error) return <div className="course-summary" role="status">
    <strong>No se pudo consultar el sílabo</strong>
    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRetry((value) => value + 1)}>Reintentar</button>
  </div>;
  if (!summary) return <div className="course-summary" role="status">Consultando sílabo…</div>;

  const { status, activities } = summary;
  let label: string;
  let action: string;
  let target: "syllabus" | "schedule" = "syllabus";
  let detail: string | null = null;
  let tone = "pending";
  if (status.upload) {
    label = "Carga de sílabo en curso";
    action = "Ver estado";
  } else if (status.active_execution) {
    label = "Extracción en curso";
    action = "Ver estado";
  } else if (status.selection_required) {
    label = "Selecciona un sílabo activo";
    action = "Elegir sílabo";
  } else if (!status.document) {
    label = "Sílabo pendiente";
    action = "Subir sílabo";
  } else if (status.execution?.status === "failed") {
    label = "La extracción terminó con error";
    action = "Ver error y reintentar";
  } else if (!status.completed_execution_id) {
    label = "Sílabo cargado · falta extraer";
    action = "Ir a extraer";
  } else {
    const included = activities.filter((item) => item.review_status !== "rejected");
    const confirmed = included.filter((item) => item.review_status === "approved" || item.review_status === "edited");
    const pending = included.length - confirmed.length;
    const missing = included.filter((item) => !item.due_at || !item.estimated_minutes || item.estimated_minutes <= 0).length;
    if (!included.length) {
      label = activities.length ? "Sin actividades incluidas" : "Extracción sin actividades";
      action = "Ver actividades";
    } else {
      detail = `${included.length} ${included.length === 1 ? "actividad" : "actividades"} · ${confirmed.length} confirmadas · ${pending} por revisar${missing ? ` · ${missing} sin fecha o estimación` : ""}`;
      if (pending || missing) {
        label = "Sílabo extraído · revisión pendiente";
        action = "Revisar actividades";
      } else {
        label = "Actividades listas para planificar";
        action = "Ir al cronograma";
        target = "schedule";
        tone = "ready";
      }
    }
  }
  return <div className={`course-summary course-summary--${tone}`}>
    <span className="course-summary-label">Estado del sílabo</span>
    <strong>{label}</strong>
    {detail && <span>{detail}</span>}
    <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpen(target)}>{action}</button>
  </div>;
}
