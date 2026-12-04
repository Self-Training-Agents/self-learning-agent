const rawBaseUrl =
  typeof import.meta.env?.VITE_API_BASE_URL === "string"
    ? import.meta.env.VITE_API_BASE_URL.trim()
    : "";

export const API_BASE_URL = (rawBaseUrl || "http://127.0.0.1:8000").replace(
  /\/+$/,
  ""
);

const rawAuthToken =
  typeof import.meta.env?.VITE_API_AUTH_TOKEN === "string"
    ? import.meta.env.VITE_API_AUTH_TOKEN.trim()
    : "";

export const API_AUTH_TOKEN = rawAuthToken;

/**
 * Builds request headers for backend API calls, attaching Bearer auth when
 * VITE_API_AUTH_TOKEN is configured.
 */
export function buildApiHeaders(extraHeaders = {}) {
  const headers = { ...extraHeaders };
  if (API_AUTH_TOKEN) {
    headers.Authorization = `Bearer ${API_AUTH_TOKEN}`;
  }
  return headers;
}

/**
 * Builds a full backend API URL from an endpoint path.
 */
export function apiUrl(path = "") {
  if (!path) return API_BASE_URL;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

export const API_ENDPOINTS = {
  health: () => apiUrl("/health"),
  chat: () => apiUrl("/chat"),
  ingest: () => apiUrl("/ingest"),
  memories: (userId) => apiUrl(`/memories/${encodeURIComponent(userId)}`),
  deleteMemory: (userId, memoryId) =>
    apiUrl(
      `/memories/${encodeURIComponent(userId)}/${encodeURIComponent(memoryId)}`
    ),
  feedback: (query = "") => apiUrl(`/feedback${query}`),
  learningOptimize: () => apiUrl("/learning/optimize"),
  learningHistory: () => apiUrl("/learning/history"),
  learningGuidance: (activeOnly = false) =>
    apiUrl(activeOnly ? "/learning/guidance?active_only=true" : "/learning/guidance"),
  updateLearningGuidance: (ruleId) =>
    apiUrl(`/learning/guidance/${encodeURIComponent(ruleId)}`),
  sessions: (userId) => apiUrl(`/sessions/${encodeURIComponent(userId)}`),
  session: (userId, sessionId) =>
    apiUrl(
      `/sessions/${encodeURIComponent(userId)}/${encodeURIComponent(sessionId)}`
    ),
  evaluationRetrieval: () => apiUrl("/evaluation/retrieval"),
  evaluationHeldOut: (query = "") => apiUrl(`/evaluation/held-out${query}`),
};
