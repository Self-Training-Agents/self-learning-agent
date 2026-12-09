const rawBaseUrl =
  typeof import.meta.env?.VITE_API_BASE_URL === "string"
    ? import.meta.env.VITE_API_BASE_URL.trim()
    : "";

export const API_BASE_URL = (rawBaseUrl || "http://127.0.0.1:8000").replace(
  /\/+$/,
  ""
);

const isProductionBuild = Boolean(import.meta.env?.PROD);
const rawAuthToken =
  !isProductionBuild && typeof import.meta.env?.VITE_API_AUTH_TOKEN === "string"
    ? import.meta.env.VITE_API_AUTH_TOKEN.trim()
    : "";

export const API_AUTH_TOKEN = rawAuthToken;

const AUTH_SESSION_HINT_KEY = "sla_auth_active";

let inMemoryAccessToken = "";
let refreshInFlightPromise = null;
let onAuthExpiredHandler = null;
let onAuthRequiredHandler = null;

export function setAccessToken(token) {
  inMemoryAccessToken = typeof token === "string" ? token.trim() : "";
}

export function getAccessToken() {
  return inMemoryAccessToken;
}

export function clearAccessToken() {
  inMemoryAccessToken = "";
}

export function setAuthSessionHint(active) {
  if (typeof sessionStorage === "undefined") return;
  try {
    if (active) {
      sessionStorage.setItem(AUTH_SESSION_HINT_KEY, "1");
    } else {
      sessionStorage.removeItem(AUTH_SESSION_HINT_KEY);
    }
  } catch {
    // Ignore storage unavailability
  }
}

export function hasAuthSessionHint() {
  if (typeof sessionStorage === "undefined") return false;
  try {
    return sessionStorage.getItem(AUTH_SESSION_HINT_KEY) === "1";
  } catch {
    return false;
  }
}

export function getCsrfTokenFromCookie() {
  if (typeof document === "undefined" || !document.cookie) return "";
  const cookies = document.cookie.split(";");
  for (const part of cookies) {
    const [rawName, ...rest] = part.trim().split("=");
    if (rawName === "sla_csrf_token") {
      return decodeURIComponent(rest.join("=") || "");
    }
  }
  return "";
}

export function registerAuthFailureHandler(handler) {
  onAuthExpiredHandler = typeof handler === "function" ? handler : null;
  return () => {
    if (onAuthExpiredHandler === handler) {
      onAuthExpiredHandler = null;
    }
  };
}

export function registerAuthRequiredHandler(handler) {
  onAuthRequiredHandler = typeof handler === "function" ? handler : null;
  return () => {
    if (onAuthRequiredHandler === handler) {
      onAuthRequiredHandler = null;
    }
  };
}

export function notifyAuthRequired(required) {
  if (required && onAuthRequiredHandler) {
    onAuthRequiredHandler();
  }
}

/**
 * Builds request headers for backend API calls, attaching Bearer auth from the
 * in-memory JWT access token (or dev-only fallback in non-production test environments).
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
  const activeToken = inMemoryAccessToken || (!isProductionBuild ? API_AUTH_TOKEN : "");
  if (activeToken && !hasAuthorization) {
    headers.Authorization = `Bearer ${activeToken}`;
  }
  return headers;
}

export const AUTH_ENDPOINTS = {
  register: () => apiUrl("/auth/register"),
  login: () => apiUrl("/auth/login"),
  refresh: () => apiUrl("/auth/refresh"),
  logout: () => apiUrl("/auth/logout"),
  me: () => apiUrl("/auth/me"),
};

/**
 * Attempts a silent refresh using the HttpOnly refresh cookie + CSRF double-submit header.
 * Deduplicates concurrent refresh attempts.
 */
export async function attemptTokenRefresh() {
  if (refreshInFlightPromise) {
    return refreshInFlightPromise;
  }

  refreshInFlightPromise = (async () => {
    try {
      const csrf = getCsrfTokenFromCookie();
      const headers = csrf ? { "X-CSRF-Token": csrf } : {};
      const res = await fetch(AUTH_ENDPOINTS.refresh(), {
        method: "POST",
        credentials: "include",
        headers,
      });
      if (!res.ok) {
        clearAccessToken();
        setAuthSessionHint(false);
        return null;
      }
      const data = await res.json();
      if (data?.access_token && data?.user) {
        setAccessToken(data.access_token);
        setAuthSessionHint(true);
        return data;
      }
      clearAccessToken();
      setAuthSessionHint(false);
      return null;
    } catch {
      return null;
    } finally {
      refreshInFlightPromise = null;
    }
  })();

  return refreshInFlightPromise;
}

/**
 * Authentication-aware fetch wrapper that delegates cleanly to fetch() and
 * transparently refreshes expired access tokens when an active session exists.
 */
export async function apiFetch(url, options) {
  const hadSession = Boolean(inMemoryAccessToken) || hasAuthSessionHint();
  const res = options === undefined ? await fetch(url) : await fetch(url, options);

  if (res.status !== 401) {
    return res;
  }

  if (hadSession) {
    const refreshed = await attemptTokenRefresh();
    if (refreshed?.access_token) {
      const retryHeaders = buildApiHeaders(options?.headers || {});
      retryHeaders.Authorization = `Bearer ${refreshed.access_token}`;
      const retryOptions = { ...(options || {}), headers: retryHeaders };
      return fetch(url, retryOptions);
    }
    clearAccessToken();
    setAuthSessionHint(false);
    if (onAuthExpiredHandler) {
      onAuthExpiredHandler("Your session has expired. Please sign in again.");
    }
  } else if (onAuthRequiredHandler) {
    if (isProductionBuild) {
      onAuthRequiredHandler();
    } else {
      try {
        const healthRes = await fetch(API_ENDPOINTS.health());
        if (healthRes.ok) {
          const healthData = await healthRes.json().catch(() => null);
          if (healthData?.auth_required) {
            onAuthRequiredHandler();
          }
        }
      } catch {
        // Keep inline 401 error rendering when health check does not declare auth_required
      }
    }
  }

  return res;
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
