import { useRef, useState } from "react";
import type { AppTab } from "../workspaceRoutes";
import type { Course } from "../types/api";
import { CourseSyllabusSummary } from "./CourseSyllabusSummary";

interface CoursesSectionProps {
  courses: Course[];
  token: string;
  visible: boolean;
  activeCourse: Course | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onSelectCourse: (courseId: string) => void;
  onDeleteCourse: (courseId: string) => Promise<void>;
  onNavigate: (tab: AppTab) => void;
  onOpenCourse: (courseId: string, tab: "syllabus" | "schedule") => void;
}

export function CoursesSection({
  courses,
  token,
  visible,
  activeCourse,
  loading,
  error,
  onRefresh,
  onSelectCourse,
  onDeleteCourse,
  onNavigate,
  onOpenCourse,
}: CoursesSectionProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [courseToDelete, setCourseToDelete] = useState<Course | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);

  async function confirmDelete() {
    if (!courseToDelete || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await onDeleteCourse(courseToDelete.id);
      setNotice(`Se eliminó el curso «${courseToDelete.name}».`);
      dialog.current?.close();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "No se pudo eliminar el curso.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="panel-grid courses-workspace">
      <div className="card courses-panel">
        <div className="card-header">
          <div>
            <h2 className="card-title">Mis cursos</h2>
            <p className="card-subtitle">
              Gestiona tus cursos y continúa donde lo dejaste.
            </p>
          </div>
          <div className="btn-row">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => { onRefresh(); setRefreshVersion((value) => value + 1); }}
              disabled={loading}
            >
              {loading ? "Actualizando..." : "Actualizar"}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onNavigate("new-course")}
            >
              + Nuevo curso
            </button>
          </div>
        </div>

        {error && (
          <div className="alert alert--error" role="alert">
            {error}
          </div>
        )}
        {notice && <p role="status" className="alert alert--success">{notice}</p>}

        {loading && courses.length === 0 && (
          <div className="loading-state" role="status">
            Cargando tus cursos...
          </div>
        )}

        {!loading && courses.length === 0 && (
          <div className="empty-state">
            <p className="empty-state-title">No tienes cursos registrados</p>
            <p className="empty-state-text">
              Crea tu primer curso para subir su sílabo y planificar tus sesiones
              de estudio.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onNavigate("new-course")}
            >
              Crear primer curso
            </button>
          </div>
        )}

        {courses.length > 0 && (
          <div className="courses-grid">
            {courses.map((course) => {
              const isSelected = activeCourse?.id === course.id;
              return (
                <article
                  key={course.id}
                  className={`course-card${isSelected ? " is-selected" : ""}`}
                >
                  <div>
                    <div className="btn-row btn-row--between">
                      <span className="course-card-code">{course.code}</span>
                      {isSelected && (
                        <span className="badge badge--teal">Curso activo</span>
                      )}
                    </div>
                    <h3 className="course-card-name">{course.name}</h3>
                    <p className="course-card-meta">
                      {course.term ? `Periodo: ${course.term}` : "Sin periodo"}
                      {course.credits !== null
                        ? ` · ${course.credits} créditos`
                        : ""}
                    </p>
                  </div>

                  <CourseSyllabusSummary token={token} courseId={course.id} visible={visible}
                    refreshVersion={refreshVersion} onOpen={(tab) => onOpenCourse(course.id, tab)} />

                  <div className="btn-row course-card-actions">
                    <button
                      type="button"
                      className={`btn btn-sm ${
                        isSelected ? "btn-navy" : "btn-secondary"
                      }`}
                      onClick={() => onSelectCourse(course.id)}
                      aria-pressed={isSelected}
                    >
                      {isSelected ? "Seleccionado" : "Seleccionar"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger-outline btn-sm"
                      aria-label={`Eliminar curso: ${course.name}`}
                      onClick={() => {
                        setCourseToDelete(course);
                        setDeleteError(null);
                        dialog.current?.showModal();
                      }}
                    >
                      Eliminar
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {activeCourse && (
        <div className="card">
          <div className="card-header">
            <div>
              <span className="badge badge--neutral">{activeCourse.code}</span>
              <h3 className="card-title card-title--spaced">
                {activeCourse.name}
              </h3>
            </div>
            <div className="btn-row">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onNavigate("syllabus")}
              >
                Ir a Sílabo y revisión
              </button>
              <button
                type="button"
                className="btn btn-navy btn-sm"
                onClick={() => onNavigate("schedule")}
              >
                Ir a Cronograma
              </button>
            </div>
          </div>

          <div className="activity-meta">
            <span>
              <strong>Periodo:</strong>{" "}
              {activeCourse.term ?? "No especificado"}
            </span>
            <span>
              <strong>Créditos:</strong>{" "}
              {activeCourse.credits ?? "No especificado"}
            </span>
          </div>
          <p className="card-subtitle card-subtitle--spaced">
            {activeCourse.description ?? "Sin descripción registrada."}
          </p>
        </div>
      )}
      <dialog
        ref={dialog}
        className="course-delete-dialog"
        aria-labelledby="course-delete-title"
        onCancel={(event) => { if (deleting) event.preventDefault(); }}
        onClose={() => setCourseToDelete(null)}
      >
        <h3 className="card-title" id="course-delete-title">Eliminar curso</h3>
        <p>Se eliminará «{courseToDelete?.name}» con sus sílabos, actividades y cronogramas. Esta acción es permanente.</p>
        {deleteError && <p className="alert alert--error" role="alert">{deleteError}</p>}
        <div className="btn-row btn-row--end">
          <button type="button" className="btn btn-secondary" autoFocus disabled={deleting}
            onClick={() => dialog.current?.close()}>Cancelar</button>
          <button type="button" className="btn btn-danger-outline" disabled={deleting}
            onClick={() => void confirmDelete()}>{deleting ? "Eliminando..." : "Eliminar curso"}</button>
        </div>
      </dialog>
    </div>
  );
}
