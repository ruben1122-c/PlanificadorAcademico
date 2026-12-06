import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  browserSessionKey,
  SESSION_EXPIRED_EVENT,
  checkHealth,
  deleteCourse,
  getCurrentUser,
  listCourses,
  logout,
} from "./api/client";
import { AvailabilitySection } from "./components/AvailabilitySection";
import { CoursesSection } from "./components/CoursesSection";
import { LoginForm } from "./components/LoginForm";
import { NewCourseSection } from "./components/NewCourseSection";
import { PlanningSection } from "./components/PlanningSection";
import { SyllabusSection } from "./components/SyllabusSection";
import { useSuggestedStudyPeriod } from "./hooks/useSuggestedStudyPeriod";
import { useStudyRequirements } from "./hooks/useStudyRequirements";
import type { AvailabilityWindow, Course, LoginResponse, User } from "./types/api";
import {
  coursesLocation, isCourseTab, loginLocation, readWorkspaceLocation,
  workspacePath, writeWorkspacePath,
  type AppTab, type WorkspaceLocation,
} from "./workspaceRoutes";

const TOKEN_STORAGE_KEY = "planificador_access_token";

const NAV_ITEMS: Array<{ id: AppTab; label: string }> = [
  { id: "courses", label: "Mis cursos" },
  { id: "new-course", label: "Nuevo curso" },
  { id: "syllabus", label: "Sílabo y revisión" },
  { id: "availability", label: "Disponibilidad" },
  { id: "schedule", label: "Cronograma" },
];

export function App() {
  const [healthOnline, setHealthOnline] = useState<boolean>(false);
  const [healthLoading, setHealthLoading] = useState<boolean>(true);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [availability, setAvailability] = useState<{ token: string; windows: AvailabilityWindow[] } | null>(null);
  const savedAvailability = availability?.token === token ? (availability?.windows ?? null) : null;
  const handleAvailabilityChange = useCallback((windows: AvailabilityWindow[]) => {
    if (token) setAvailability({ token, windows });
  }, [token]);
  const [authLoading, setAuthLoading] = useState(true);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const [workspace, setWorkspace] = useState(readWorkspaceLocation);
  const workspaceRef = useRef(workspace);
  const { tab: activeTab, documentId } = workspace;
  const [preferredCourseId, setPreferredCourseId] = useState(workspace.courseId);
  const [courses, setCourses] = useState<Course[]>([]);
  const [coursesLoading, setCoursesLoading] = useState<boolean>(false);
  const [coursesError, setCoursesError] = useState<string | null>(null);
  const [coursesVerified, setCoursesVerified] = useState(false);
  const courseRequest = useRef(0);
  const checkingHealth = useRef(false);
  const navigate = useCallback((route: WorkspaceLocation, mode: "push" | "replace" = "push") => {
    const path = workspacePath(route);
    if (!path) return;
    writeWorkspacePath(path, mode);
    workspaceRef.current = route;
    setWorkspace(route);
  }, []);

  useEffect(() => {
    function readHistory() {
      const route = readWorkspaceLocation();
      workspaceRef.current = route;
      setWorkspace(route);
    }
    window.addEventListener("popstate", readHistory);
    return () => window.removeEventListener("popstate", readHistory);
  }, []);

  const verifyHealth = useCallback(async () => {
    if (checkingHealth.current) return;
    checkingHealth.current = true;
    setHealthLoading(true);
    setHealthError(null);

    try {
      await checkHealth();
      setHealthOnline(true);
    } catch {
      setHealthOnline(false);
      setHealthError("No se pudo conectar con el servicio.");
    } finally {
      checkingHealth.current = false;
      setHealthLoading(false);
    }
  }, []);

  useEffect(() => {
    void verifyHealth();
  }, [verifyHealth]);

  useEffect(() => {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    const controller = new AbortController();
    getCurrentUser(controller.signal)
      .then((currentUser) => {
        if (!controller.signal.aborted) {
          setUser(currentUser);
          setToken(browserSessionKey());
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted && !(error instanceof ApiError && error.status === 401)) {
          setSessionNotice("No se pudo comprobar la sesión. Vuelve a iniciar sesión o recarga la página.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setAuthLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    function expireSession(event: Event) {
      if (!(event instanceof CustomEvent) || event.detail !== token) return;
      courseRequest.current += 1;
      setCoursesLoading(false);
      setCourses([]);
      setCoursesVerified(false);
      setCoursesError(null);
      setUser(null);
      setToken(null);
      setSessionNotice("Tu sesión venció. Inicia sesión para volver a esta pantalla.");
    }
    window.addEventListener(SESSION_EXPIRED_EVENT, expireSession);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, expireSession);
  }, [token]);

  const loadCourses = useCallback(async () => {
    if (!token) return;
    const request = ++courseRequest.current;
    setCoursesLoading(true);
    setCoursesError(null);
    try {
      const data = await listCourses(token);
      if (request !== courseRequest.current) return;
      setCourses(data);
      setCoursesVerified(true);
    } catch (err) {
      if (request !== courseRequest.current) return;
      setCoursesError(
        err instanceof Error ? err.message : "Error cargando cursos"
      );
    } finally {
      if (request === courseRequest.current) setCoursesLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (!token || !user) {
      setCourses([]);
      setCoursesVerified(false);
      setCoursesError(null);
      return;
    }
    void loadCourses();
  }, [token, user, loadCourses]);

  const courseScoped = isCourseTab(activeTab);
  const requestedCourseId = courseScoped ? workspace.courseId : preferredCourseId;
  const activeCourse = useMemo(() =>
    courses.find((course) => course.id === requestedCourseId) ?? (courseScoped ? null : courses[0] ?? null),
    [courses, requestedCourseId, courseScoped],
  );
  const suggestedPeriod = useSuggestedStudyPeriod(
    token, activeCourse?.id ?? null, activeTab === "availability" || activeTab === "schedule",
  );
  const studyRequirements = useStudyRequirements(token, courses, activeTab === "availability" || activeTab === "schedule");
  const unavailableCourse = courseScoped && coursesVerified && !activeCourse;
  const routeNeedsCourseLoad = courseScoped && !coursesVerified;

  useEffect(() => {
    if (courseScoped && activeCourse) setPreferredCourseId(activeCourse.id);
  }, [courseScoped, activeCourse]);

  useEffect(() => {
    if (authLoading) return;
    if (!token || !user) {
      const path = workspace.tab === "login" ? null : workspacePath(workspace);
      writeWorkspacePath("/iniciar-sesion", "replace", path);
    } else if (workspace.tab === "login") {
      navigate(coursesLocation, "replace");
    } else {
      const path = workspacePath(workspace);
      if (path) writeWorkspacePath(path, "replace");
    }
  }, [authLoading, token, user, workspace, navigate]);

  function routeForTab(tab: AppTab): WorkspaceLocation {
    if (!isCourseTab(tab)) return { ...coursesLocation, tab };
    if (!activeCourse) return coursesLocation;
    return { tab, courseId: activeCourse.id, documentId: tab === "syllabus" ? documentId : null };
  }

  function setActiveTab(tab: AppTab) {
    navigate(routeForTab(tab));
  }

  const handleDocumentChange = useCallback((
    courseId: string, documentId: string | null, mode: "push" | "replace" = "replace",
  ) => {
    const current = workspaceRef.current;
    if (current.tab === "syllabus" && current.courseId === courseId && current.documentId !== documentId) {
      navigate({ ...current, documentId }, mode);
    }
  }, [navigate]);

  function handleLoginSuccess(session: LoginResponse) {
    courseRequest.current += 1;
    setCourses([]);
    setCoursesVerified(false);
    setCoursesError(null);
    setSessionNotice(null);
    setToken(browserSessionKey());
    setUser(session.user);
  }

  async function handleLogout() {
    setSigningOut(true);
    setSessionNotice(null);
    try {
      await logout();
    } catch {
      setSessionNotice("No se pudo cerrar la sesión. Intenta nuevamente.");
      return;
    } finally {
      setSigningOut(false);
    }
    courseRequest.current += 1;
    setToken(null);
    setUser(null);
    setCourses([]);
    setPreferredCourseId(null);
    setCoursesVerified(false);
    setCoursesError(null);
    navigate(loginLocation, "replace");
  }

  function handleSelectCourse(courseId: string) {
    setPreferredCourseId(courseId);
    const current = workspaceRef.current;
    if (isCourseTab(current.tab) && current.courseId !== courseId) {
      navigate({ ...current, courseId, documentId: null });
    }
  }

  function handleCourseCreated(created: Course) {
    setCourses((prev) => [created, ...prev]);
    setPreferredCourseId(created.id);
    navigate(coursesLocation);
  }

  async function handleDeleteCourse(courseId: string) {
    if (!token) return;
    await deleteCourse(token, courseId);
    courseRequest.current += 1;
    setCoursesLoading(false);
    setCourses((current) => current.filter((course) => course.id !== courseId));
    setPreferredCourseId((current) => current === courseId ? null : current);
    if (workspaceRef.current.courseId === courseId) navigate(coursesLocation, "replace");
  }

  const showAuthScreen = !authLoading && (!token || !user);

  if (showAuthScreen) {
    return (
      <LoginForm
        onLoginSuccess={handleLoginSuccess}
        healthOnline={healthOnline}
        healthLoading={healthLoading}
        healthError={healthError}
        onRetryHealth={() => void verifyHealth()}
        sessionNotice={sessionNotice}
      />
    );
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header-inner">
          <div className="app-brand">
            <span className="app-brand-mark" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                <path
                  d="M12 3L2 8l10 5 10-5-10-5z"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                />
                <path
                  d="M6 10.5V16c0 1.66 2.69 3 6 3s6-1.34 6-3v-5.5"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <div className="brand-block">
              <h1 className="brand-title">Planificador Académico</h1>
              <p className="brand-subtitle">
                Gestión de cursos, sílabos y cronograma de estudio
              </p>
            </div>
          </div>

          <div className="header-actions">
            <span className="user-pill" aria-live="polite">
              <span
                className={`status-dot ${
                  healthLoading
                    ? "status-dot--loading"
                    : healthOnline
                      ? "status-dot--ok"
                      : "status-dot--error"
                }`}
                aria-hidden="true"
              />
              <span>
                {healthLoading
                  ? "Verificando servicio..."
                  : healthOnline
                    ? "Servicio en línea"
                    : "Sin conexión"}
              </span>
            </span>

            {healthError && !healthLoading && (
              <button
                type="button"
                className="btn btn-ghost-light btn-sm"
                onClick={() => void verifyHealth()}
              >
                Reintentar
              </button>
            )}

            {!authLoading && token && user && (
              <>
                <span className="user-pill user-pill--account" title={user.email}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle cx="12" cy="8" r="4" stroke="currentColor" strokeWidth="1.8" />
                    <path d="M5 20a7 7 0 0 1 14 0" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                  <strong>{user.email}</strong>
                </span>
                <button
                  type="button"
                  className="btn btn-ghost-light btn-sm"
                  onClick={() => void handleLogout()}
                  disabled={signingOut}
                >
                  Cerrar sesión
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {sessionNotice && <p className="alert alert--warning app-main" role="status">{sessionNotice}</p>}

      {!authLoading && token && user && (
        <div key={user.id}>
          <div className="workspace-nav-wrap">
            <div className="workspace-nav-inner">
              <nav className="nav-tabs" aria-label="Navegación principal">
                {NAV_ITEMS.map((item) => {
                  const isActive = activeTab === item.id;
                  const route = routeForTab(item.id);
                  return (
                    <a
                      key={item.id}
                      href={workspacePath(route) ?? "/cursos"}
                      className={`nav-tab${isActive ? " is-active" : ""}`}
                      aria-current={isActive ? "page" : undefined}
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                        event.preventDefault();
                        navigate(route);
                      }}
                    >
                      {item.label}
                    </a>
                  );
                })}
              </nav>

              <div className="active-course-bar">
                <label
                  htmlFor="active-course-switcher"
                  className="active-course-label"
                >
                  Curso activo:
                </label>
                {courses.length > 0 ? (
                  <select
                    id="active-course-switcher"
                    className="active-course-select"
                    value={activeCourse?.id ?? ""}
                    onChange={(e) => void handleSelectCourse(e.target.value)}
                  >
                    {!activeCourse && <option value="" disabled>Selecciona un curso</option>}
                    {courses.map((course) => (
                      <option key={course.id} value={course.id}>
                        {course.code} — {course.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="active-course-empty">
                    {coursesLoading ? "Cargando..." : "Sin cursos"}
                  </span>
                )}
              </div>
            </div>
          </div>

          <main className="app-main">
            {(unavailableCourse || activeTab === "not-found") && (
              <div className="card empty-state">
                <h2 className="card-title">{unavailableCourse ? "Curso no disponible" : "Página no disponible"}</h2>
                <p className="empty-state-text">
                  {unavailableCourse ? "Comprueba el enlace o selecciona un curso de tu cuenta." : "Comprueba la dirección o vuelve a tus cursos."}
                </p>
                <button type="button" className="btn btn-primary" onClick={() => setActiveTab("courses")}>Ir a Mis cursos</button>
              </div>
            )}
            {routeNeedsCourseLoad && (
              <div className="card" role={coursesError ? "alert" : "status"}>
                {coursesError ?? "Cargando el curso…"}
                {coursesError && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadCourses()}>Reintentar</button>
                )}
              </div>
            )}
            <section
              aria-label="Mis cursos"
              hidden={activeTab !== "courses"}
            >
              <CoursesSection
                token={token}
                visible={activeTab === "courses"}
                onDeleteCourse={handleDeleteCourse}
                courses={courses}
                activeCourse={activeCourse}
                loading={coursesLoading}
                error={coursesError}
                onRefresh={() => void loadCourses()}
                onSelectCourse={(id) => {
                  setPreferredCourseId(id);
                  navigate({ tab: "syllabus", courseId: id, documentId: null });
                }}
                onNavigate={setActiveTab}
                onOpenCourse={(id, tab) => {
                  setPreferredCourseId(id);
                  navigate({ tab, courseId: id, documentId: null });
                }}
              />
            </section>

            <section
              aria-label="Nuevo curso"
              hidden={activeTab !== "new-course"}
            >
              <NewCourseSection
                token={token}
                onCourseCreated={handleCourseCreated}
                onCancel={() => setActiveTab("courses")}
              />
            </section>

            <section
              aria-label="Sílabo y revisión"
              hidden={activeTab !== "syllabus" || !activeCourse}
            >
              <SyllabusSection
                key={activeCourse?.id ?? "no-course"}
                token={token}
                userId={user.id}
                course={activeCourse}
                visible={activeTab === "syllabus" && !!activeCourse}
                documentId={documentId}
                onDocumentChange={handleDocumentChange}
                onGoToCourses={() => setActiveTab("courses")}
                onGoToNewCourse={() => setActiveTab("new-course")}
              />
            </section>

            <section
              aria-label="Disponibilidad"
              hidden={activeTab !== "availability"}
            >
              <AvailabilitySection
                key={token}
                token={token}
                windows={savedAvailability}
                suggestedPeriod={suggestedPeriod}
                studyRequirements={studyRequirements}
                onAvailabilityChange={handleAvailabilityChange}
                onGoToSchedule={activeCourse ? () => setActiveTab("schedule") : undefined}
              />
            </section>

            <section
              aria-label="Cronograma"
              hidden={activeTab !== "schedule" || !activeCourse}
            >
              <PlanningSection
                token={token}
                course={activeCourse}
                visible={activeTab === "schedule" && !!activeCourse}
                availability={savedAvailability}
                requirements={studyRequirements}
                onGoToCourses={() => setActiveTab("courses")}
                onGoToAvailability={() => setActiveTab("availability")}
                onGoToSyllabus={() => setActiveTab("syllabus")}
              />
            </section>
          </main>
        </div>
      )}

      {authLoading && (
        <main className="app-main">
          <div className="loading-state" role="status">
            Verificando sesión...
          </div>
        </main>
      )}
    </div>
  );
}

export default App;
