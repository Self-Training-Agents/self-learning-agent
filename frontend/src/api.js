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
  const headers =
    extraHeaders instanceof Headers
      ? Object.fromEntries(extraHeaders.entries())
      : extraHeaders && typeof extraHeaders === "object"
      ? { ...extraHeaders }
      : {};
  const hasAuthorization = Object.keys(headers).some(
    (key) => key.toLowerCase() === "authorization"
  );
  if (API_AUTH_TOKEN && !hasAuthorization) {
    headers.Authorization = `Bearer ${API_AUTH_TOKEN}`;
  }
  return headers;
}

function safeJsonStringify(value) {
  try {
    const serialized = JSON.stringify(value);
    return serialized && serialized !== "{}" && serialized !== "[]"
      ? serialized
      : "";
  } catch {
    return "";
  }
}

function formatErrorDetail(detail) {
  if (typeof detail === "string") {
    return detail.trim();
  }
  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => {
        if (typeof item === "string") return item.trim();
        if (item && typeof item === "object") {
          return (
            formatErrorDetail(item.msg) ||
            formatErrorDetail(item.message) ||
            formatErrorDetail(item.detail) ||
            safeJsonStringify(item)
          );
        }
        if (item !== null && item !== undefined) return String(item);
        return "";
      })
      .filter(Boolean);
    return parts.join("; ");
  }
  if (detail && typeof detail === "object") {
    return (
      formatErrorDetail(detail.message) ||
      formatErrorDetail(detail.detail) ||
      formatErrorDetail(detail.msg) ||
      safeJsonStringify(detail)
    );
  }
  if (typeof detail === "number" || typeof detail === "boolean") {
    return String(detail);
  }
  return "";
}

/**
 * Safely extracts a human-readable error message from a failed Fetch Response.
 * Never throws on non-JSON or empty response bodies.
 */
export async function parseApiError(res, fallback = "Request failed.") {
  const defaultMsg =
    fallback ||
    (res && typeof res.status === "number"
      ? `Backend returned status ${res.status}`
      : "Request failed.");

  if (!res) return defaultMsg;

  let rawText = "";
  let parsed = null;

  if (typeof res.text === "function") {
    try {
      rawText = await res.text();
    } catch {
      rawText = "";
    }
    if (rawText && rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
    }
  } else if (typeof res.json === "function") {
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
  }

  if (parsed !== null && parsed !== undefined) {
    if (typeof parsed === "string" && parsed.trim()) {
      return parsed.trim();
    }
    if (typeof parsed === "object") {
      const extracted =
        formatErrorDetail(parsed.detail) ||
        formatErrorDetail(parsed.message) ||
        formatErrorDetail(parsed.error);
      if (extracted) return extracted;
    }
  }

  const trimmedText = typeof rawText === "string" ? rawText.trim() : "";
  if (trimmedText && !trimmedText.startsWith("<")) {
    return trimmedText.slice(0, 300);
  }

  return defaultMsg;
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
  documents: () => apiUrl("/documents"),
  deleteDocument: (filename) =>
    apiUrl(`/documents/${encodeURIComponent(filename)}`),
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
