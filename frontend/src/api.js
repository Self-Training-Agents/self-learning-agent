const rawBaseUrl =
  typeof import.meta.env?.VITE_API_BASE_URL === "string"
    ? import.meta.env.VITE_API_BASE_URL.trim()
    : "";

export const API_BASE_URL = (rawBaseUrl || "http://127.0.0.1:8000").replace(
  /\/+$/,
  ""
);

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
  sessions: (userId) => apiUrl(`/sessions/${encodeURIComponent(userId)}`),
  session: (userId, sessionId) =>
    apiUrl(
      `/sessions/${encodeURIComponent(userId)}/${encodeURIComponent(sessionId)}`
    ),
  evaluationRetrieval: () => apiUrl("/evaluation/retrieval"),
  evaluationHeldOut: (query = "") => apiUrl(`/evaluation/held-out${query}`),
};
