export const NAV_ITEMS = [
  { id: "dashboard", label: "Dashboard", path: "/dashboard" },
  { id: "chat", label: "Chat", path: "/chat" },
  { id: "evaluation", label: "Evaluation", path: "/evaluation" },
  { id: "memory", label: "Memory", path: "/memory" },
  { id: "learning", label: "Learning History", path: "/learning-history" },
];

const AUTH_PATHS = new Map([
  ["/login", { id: "login", label: "Sign In", path: "/login" }],
  ["/register", { id: "register", label: "Create Account", path: "/register" }],
]);

const PATH_TO_ITEM = new Map(NAV_ITEMS.map((item) => [item.path, item]));
const PAGE_TO_PATH = new Map([
  ...NAV_ITEMS.map((item) => [item.id, item.path]),
  ["login", "/login"],
  ["register", "/register"],
]);

/**
 * Strips redundant trailing slashes while keeping root "/".
 */
export function normalizePathname(pathname) {
  if (typeof pathname !== "string" || !pathname.trim()) {
    return "/";
  }
  const trimmed = pathname.trim().replace(/\/+$/, "");
  return trimmed || "/";
}

/**
 * Maps a browser pathname to the active application view, normalizing "/"
 * and trailing-slash variants of known routes to canonical paths.
 */
export function resolveRoute(pathname) {
  const cleaned = normalizePathname(pathname);
  const lower = cleaned.toLowerCase();

  if (lower === "/" || lower === "/dashboard") {
    return {
      page: "dashboard",
      label: "Dashboard",
      path: "/dashboard",
      shouldNormalizeUrl: pathname !== "/dashboard",
    };
  }

  const matched = PATH_TO_ITEM.get(lower) || AUTH_PATHS.get(lower);
  if (matched) {
    return {
      page: matched.id,
      label: matched.label,
      path: matched.path,
      shouldNormalizeUrl: pathname !== matched.path,
    };
  }

  return {
    page: "not_found",
    label: "Page Not Found",
    path: cleaned,
    shouldNormalizeUrl: false,
  };
}

/**
 * Returns the canonical URL pathname for an internal page identifier.
 */
export function getPathForPage(pageId) {
  return PAGE_TO_PATH.get(pageId) || "/dashboard";
}
