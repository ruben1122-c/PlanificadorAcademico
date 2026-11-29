export type AppTab = "courses" | "new-course" | "syllabus" | "availability" | "schedule";

export interface WorkspaceLocation {
  tab: AppTab | "login" | "not-found";
  courseId: string | null;
  documentId: string | null;
}

export const coursesLocation: WorkspaceLocation = { tab: "courses", courseId: null, documentId: null };
export const loginLocation: WorkspaceLocation = { ...coursesLocation, tab: "login" };
const notFoundLocation: WorkspaceLocation = { ...coursesLocation, tab: "not-found" };

export function isCourseTab(tab: WorkspaceLocation["tab"]) {
  return tab === "syllabus" || tab === "schedule";
}

export function parseWorkspacePath(pathname: string, search = ""): WorkspaceLocation {
  const path = pathname.replace(/\/+$/, "") || "/";
  switch (path) {
    case "/": {
      const query = new URLSearchParams(search);
      const courseId = query.get("course");
      const section = query.get("section");
      const tab = section === "new-course" || section === "availability"
        || (courseId && (section === "syllabus" || section === "schedule"))
        ? section : "courses";
      return { tab, courseId, documentId: tab === "syllabus" ? query.get("document") : null };
    }
    case "/iniciar-sesion":
      return loginLocation;
    case "/cursos":
      return coursesLocation;
    case "/cursos/nuevo":
      return { ...coursesLocation, tab: "new-course" };
    case "/disponibilidad":
      return { ...coursesLocation, tab: "availability" };
  }
  const match = /^\/cursos\/([^/]+)\/(silabos(?:\/([^/]+))?|cronograma)$/.exec(path);
  if (!match) return notFoundLocation;
  try {
    const courseId = decodeURIComponent(match[1]);
    const documentId = match[3] ? decodeURIComponent(match[3]) : null;
    if (courseId.includes("/") || documentId?.includes("/")) return notFoundLocation;
    return { tab: match[2] === "cronograma" ? "schedule" : "syllabus", courseId, documentId };
  } catch {
    return notFoundLocation;
  }
}

export function workspacePath(route: WorkspaceLocation): string | null {
  switch (route.tab) {
    case "login": return "/iniciar-sesion";
    case "courses": return "/cursos";
    case "new-course": return "/cursos/nuevo";
    case "availability": return "/disponibilidad";
    case "syllabus":
      return route.courseId
        ? `/cursos/${encodeURIComponent(route.courseId)}/silabos${route.documentId ? `/${encodeURIComponent(route.documentId)}` : ""}`
        : "/cursos";
    case "schedule":
      return route.courseId ? `/cursos/${encodeURIComponent(route.courseId)}/cronograma` : "/cursos";
    case "not-found": return null;
  }
}

export function readWorkspaceLocation(): WorkspaceLocation {
  const route = parseWorkspacePath(window.location.pathname, window.location.search);
  const returnPath: unknown = window.history.state?.plannerReturnPath;
  if (route.tab !== "login" || typeof returnPath !== "string" || !returnPath.startsWith("/")) {
    return route;
  }
  const destination = parseWorkspacePath(returnPath);
  return destination.tab === "not-found" || destination.tab === "login" ? route : destination;
}

export function writeWorkspacePath(
  path: string,
  mode: "push" | "replace",
  returnPath: string | null = null,
) {
  if (window.location.pathname === path && !window.location.search && !window.location.hash
    && (window.history.state?.plannerReturnPath ?? null) === returnPath) return;
  const state = { ...window.history.state, plannerReturnPath: returnPath };
  if (mode === "push") window.history.pushState(state, "", path);
  else window.history.replaceState(state, "", path);
}
