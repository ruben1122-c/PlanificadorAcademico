import type {
  ActivityReviewPayload,
  AvailabilityIntervalPayload,
  AvailabilityWindow,
  Course,
  CourseCreatePayload,
  CourseSyllabusStatus,
  DocumentActivitiesResponse,
  ExtractedActivity,
  ExtractionExecution,
  HealthResponse,
  LoginResponse,
  PlanningRunPayload,
  StudyPlan,
  SyllabusDocument,
  UploadReservation,
  User,
} from "../types/api";

export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000/api/v1"
).replace(/\/+$/, "");
const BROWSER_SESSION_PREFIX = "browser-session:";
export const SESSION_EXPIRED_EVENT = "planificador:session-expired";

export function browserSessionKey(): string {
  return BROWSER_SESSION_PREFIX + crypto.randomUUID();
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  token?: string | null;
  body?: unknown;
  signal?: AbortSignal;
}

async function extractErrorMessage(response: Response): Promise<string> {
  try {
    const data: unknown = await response.json();
    if (
      typeof data === "object" &&
      data !== null &&
      "detail" in data &&
      typeof (data as { detail: unknown }).detail === "string"
    ) {
      return (data as { detail: string }).detail;
    }
  } catch {
    // Ignore non-JSON error responses and fall back to HTTP status.
  }
  return `HTTP ${response.status}`;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const { method = "GET", token = null, body, signal } = options;
  const browserSession = token?.startsWith(BROWSER_SESSION_PREFIX);
  const headers: Record<string, string> = {};

  const isFormData =
    typeof FormData !== "undefined" && body instanceof FormData;

  if (body !== undefined && !isFormData) {
    headers["Content-Type"] = "application/json";
  }
  if (token && !browserSession) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    signal,
    credentials: "include",
    body:
      body === undefined
        ? undefined
        : isFormData
          ? (body as FormData)
          : JSON.stringify(body),
  });

  if (!response.ok) {
    const message = await extractErrorMessage(response);
    if (response.status === 401 && browserSession && !signal?.aborted) {
      window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT, { detail: token }));
    }
    throw new ApiError(message, response.status);
  }

  return response.status === 204 ? undefined as T : await response.json() as T;
}

export function checkHealth(): Promise<HealthResponse> {
  return apiRequest<HealthResponse>("/health");
}

export function deleteCourse(token: string, courseId: string): Promise<void> {
  return apiRequest<void>(`/courses/${encodeURIComponent(courseId)}`, { method: "DELETE", token });
}

export async function login(email: string, password: string): Promise<LoginResponse> {
  const user = await apiRequest<User>("/auth/session", {
    method: "POST",
    body: { email, password },
  });
  return { user };
}

export function register(email: string, password: string): Promise<void> {
  return apiRequest<void>("/auth/register", {
    method: "POST",
    body: { email, password },
  });
}

export function getCurrentUser(signal?: AbortSignal): Promise<User> {
  return apiRequest<User>("/auth/me", { signal });
}

export function logout(): Promise<void> {
  return apiRequest<void>("/auth/session", { method: "DELETE" });
}

export function listCourses(token: string): Promise<Course[]> {
  return apiRequest<Course[]>("/courses", { token });
}

export function createCourse(
  token: string,
  payload: CourseCreatePayload
): Promise<Course> {
  return apiRequest<Course>("/courses", {
    method: "POST",
    token,
    body: payload,
  });
}

export function getCourseById(token: string, courseId: string): Promise<Course> {
  return apiRequest<Course>(`/courses/${encodeURIComponent(courseId)}`, {
    token,
  });
}

export function uploadCourseDocument(
  token: string,
  courseId: string,
  file: File,
  uploadId?: string
): Promise<SyllabusDocument> {
  const formData = new FormData();
  formData.append("course_id", courseId);
  formData.append("file", file);
  if (uploadId) formData.append("upload_id", uploadId);

  return apiRequest<SyllabusDocument>("/documents", {
    method: "POST",
    token,
    body: formData,
  });
}

export function reserveSyllabusUpload(
  token: string,
  courseId: string,
  filename: string
): Promise<UploadReservation> {
  return apiRequest<UploadReservation>(
    `/courses/${encodeURIComponent(courseId)}/upload-reservations`,
    { method: "POST", token, body: { filename } }
  );
}

export function getCourseSyllabusStatus(
  token: string,
  courseId: string,
  signal?: AbortSignal
): Promise<CourseSyllabusStatus> {
  return apiRequest<CourseSyllabusStatus>(
    `/courses/${encodeURIComponent(courseId)}/syllabus-status`,
    { token, signal }
  );
}

export function selectActiveSyllabus(token: string, courseId: string, documentId: string): Promise<void> {
  return apiRequest<void>(
    `/courses/${encodeURIComponent(courseId)}/active-syllabus/${encodeURIComponent(documentId)}`,
    { method: "PUT", token }
  );
}

export function listCourseDocuments(
  token: string,
  courseId: string,
  signal?: AbortSignal
): Promise<SyllabusDocument[]> {
  return apiRequest<SyllabusDocument[]>(
    `/documents?course_id=${encodeURIComponent(courseId)}`,
    { token, signal }
  );
}

export function startDocumentExtraction(
  token: string,
  documentId: string
): Promise<ExtractionExecution> {
  return apiRequest<ExtractionExecution>(
    `/documents/${encodeURIComponent(documentId)}/extractions`,
    {
      method: "POST",
      token,
    }
  );
}

export function getExecutionStatus(
  token: string,
  executionId: string,
  signal?: AbortSignal
): Promise<ExtractionExecution> {
  return apiRequest<ExtractionExecution>(
    `/executions/${encodeURIComponent(executionId)}`,
    { token, signal }
  );
}

export function getDocumentActivities(
  token: string,
  documentId: string,
  signal?: AbortSignal
): Promise<DocumentActivitiesResponse> {
  return apiRequest<DocumentActivitiesResponse>(
    `/documents/${encodeURIComponent(documentId)}/activities`,
    { token, signal }
  );
}

export function reviewActivity(
  token: string,
  activityId: string,
  payload: ActivityReviewPayload
): Promise<ExtractedActivity> {
  return apiRequest<ExtractedActivity>(
    `/activities/${encodeURIComponent(activityId)}/review`,
    {
      method: "PATCH",
      token,
      body: payload,
    }
  );
}

export function getAvailability(token: string, signal?: AbortSignal): Promise<AvailabilityWindow[]> {
  return apiRequest<AvailabilityWindow[]>("/availability", { token, signal });
}

export function removeAvailability(token: string, ids: string[]): Promise<AvailabilityWindow[]> {
  return apiRequest<AvailabilityWindow[]>("/availability/remove", { method: "POST", token, body: { ids } });
}

export function updateAvailability(
  token: string,
  intervals: AvailabilityIntervalPayload[],
  removeId: string | null,
): Promise<AvailabilityWindow[]> {
  return apiRequest<AvailabilityWindow[]>("/availability", {
    method: "PATCH",
    token,
    body: { intervals, remove_id: removeId },
  });
}

export function startPlanningRun(
  token: string,
  payload: PlanningRunPayload
): Promise<ExtractionExecution> {
  return apiRequest<ExtractionExecution>("/planning-runs", {
    method: "POST",
    token,
    body: payload,
  });
}

export function startGlobalPlanningRun(
  token: string,
  payload: { horizon_start: string; horizon_end: string },
): Promise<ExtractionExecution> {
  return apiRequest<ExtractionExecution>("/planning-runs/global", { method: "POST", token, body: payload });
}

export function getLatestGlobalStudyPlan(token: string, signal?: AbortSignal): Promise<StudyPlan | null> {
  return apiRequest<StudyPlan | null>("/plans/global/latest", { token, signal });
}

export function getStudyPlan(
  token: string,
  planId: string,
  courseId?: string | null
): Promise<StudyPlan> {
  const query = courseId ? `?course_id=${encodeURIComponent(courseId)}` : "";
  return apiRequest<StudyPlan>(`/plans/${encodeURIComponent(planId)}${query}`, {
    token,
  });
}

export function setStudyBlockCompletion(
  token: string, planId: string, blockId: string, completed: boolean,
): Promise<StudyPlan> {
  return apiRequest<StudyPlan>(
    `/plans/${encodeURIComponent(planId)}/blocks/${encodeURIComponent(blockId)}/completion`,
    { method: "PUT", token, body: { completed } },
  );
}

export function getLatestStudyPlan(
  token: string,
  courseId: string,
  signal?: AbortSignal,
): Promise<StudyPlan | null> {
  return apiRequest<StudyPlan | null>(`/courses/${encodeURIComponent(courseId)}/plans/latest`, {
    token, signal,
  });
}
