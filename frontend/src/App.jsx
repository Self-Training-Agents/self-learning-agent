import { useState, useEffect, useRef, useCallback, lazy, Suspense } from "react";
import ErrorBoundary from "./components/ErrorBoundary";
import NotFound from "./components/NotFound";
import PageLoadingFallback from "./components/PageLoadingFallback";
import AuthPage from "./AuthPage";
import {
  AUTH_ENDPOINTS,
  attemptTokenRefresh,
  buildApiHeaders,
  clearAccessToken,
  getCsrfTokenFromCookie,
  hasAuthSessionHint,
  registerAuthFailureHandler,
  registerAuthRequiredHandler,
  setAuthSessionHint,
} from "./api";

const Dashboard = lazy(() => import("./Dashboard"));
const Chat = lazy(() => import("./Chat"));
const Evaluation = lazy(() => import("./Evaluation"));
const Memory = lazy(() => import("./Memory"));
const LearningHistory = lazy(() => import("./LearningHistory"));
import {
  NAV_ITEMS,
  getPathForPage,
  normalizePathname,
  resolveRoute,
} from "./routing";
import {
  getCompletedInteractions,
  getInteractionsStorageKey,
  incrementCompletedInteractions,
} from "./interactions";

function readBrowserRoute() {
  if (typeof window === "undefined") {
    return resolveRoute("/dashboard");
  }
  return resolveRoute(window.location.pathname);
}

function App() {
  const [route, setRoute] = useState(() => readBrowserRoute());
  const activePage = route.page;
  const activeLabel = route.label;
  const [chatMounted, setChatMounted] = useState(
    () => readBrowserRoute().page === "chat"
  );
  const [userId, setUserId] = useState("demo_user");
  const [prevUserId, setPrevUserId] = useState("demo_user");
  const [sidebarUserInput, setSidebarUserInput] = useState("demo_user");
  const [authUser, setAuthUser] = useState(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [authNotice, setAuthNotice] = useState("");
  const [authRestoring, setAuthRestoring] = useState(() => hasAuthSessionHint());
  const effectiveUserId = authUser?.user_id || userId;
  const authUserRef = useRef(authUser);
  const intendedPageRef = useRef(
    route.page !== "login" && route.page !== "register" && route.page !== "not_found"
      ? route.page
      : "dashboard"
  );
  const [interactionCount, setInteractionCount] = useState(() =>
    getCompletedInteractions(effectiveUserId)
  );
  const [mobileNavOpen, setMobileMenuOpen] = useState(false);
  const openMobileMenuRef = useRef(null);
  const closeMobileMenuRef = useRef(null);
  const sidebarRef = useRef(null);
  const wasMobileNavOpenRef = useRef(false);

  if (userId !== prevUserId) {
    setPrevUserId(userId);
    setSidebarUserInput(userId);
  }

  const handleNavigate = useCallback((page, { replace = false } = {}) => {
    const targetPath = getPathForPage(page);
    const nextRoute = resolveRoute(targetPath);

    if (typeof window !== "undefined") {
      const currentNorm = normalizePathname(window.location.pathname);
      const nextUrl = `${nextRoute.path}${window.location.search || ""}${window.location.hash || ""}`;
      if (replace) {
        window.history.replaceState({ page: nextRoute.page }, "", nextUrl);
      } else if (currentNorm.toLowerCase() !== nextRoute.path) {
        window.history.pushState({ page: nextRoute.page }, "", nextUrl);
      }
    }

    if (nextRoute.page === "chat") {
      setChatMounted(true);
    }
    setRoute(nextRoute);
    setMobileMenuOpen(false);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const initial = resolveRoute(window.location.pathname);
    if (initial.shouldNormalizeUrl) {
      const normalizedUrl = `${initial.path}${window.location.search || ""}${window.location.hash || ""}`;
      window.history.replaceState({ page: initial.page }, "", normalizedUrl);
    }

    const handlePopState = () => {
      const next = resolveRoute(window.location.pathname);
      if (next.shouldNormalizeUrl) {
        const normalizedUrl = `${next.path}${window.location.search || ""}${window.location.hash || ""}`;
        window.history.replaceState({ page: next.page }, "", normalizedUrl);
      }
      if (next.page === "chat") {
        setChatMounted(true);
      }
      setRoute(next);
      setMobileMenuOpen(false);
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    authUserRef.current = authUser;
  }, [authUser]);

  useEffect(() => {
    const unregisterFailure = registerAuthFailureHandler((msg) => {
      setAuthUser(null);
      setAuthRequired(true);
      setAuthNotice(msg || "Your session has expired. Please sign in again.");
      handleNavigate("login", { replace: true });
    });

    const unregisterRequired = registerAuthRequiredHandler(() => {
      setAuthRequired(true);
      if (!authUserRef.current && hasAuthSessionHint()) {
        setAuthRestoring(true);
        attemptTokenRefresh().then((refreshed) => {
          if (refreshed?.user) {
            setAuthUser(refreshed.user);
            setAuthNotice("");
          }
          setAuthRestoring(false);
        });
      }
    });

    return () => {
      unregisterFailure();
      unregisterRequired();
    };
  }, [handleNavigate]);

  useEffect(() => {
    if (!hasAuthSessionHint()) return undefined;
    let cancelled = false;
    attemptTokenRefresh().then((refreshed) => {
      if (cancelled) return;
      if (refreshed?.user) {
        setAuthUser(refreshed.user);
        setAuthNotice("");
      }
      setAuthRestoring(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (activePage !== "login" && activePage !== "register" && activePage !== "not_found") {
      intendedPageRef.current = activePage;
    }
  }, [activePage]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.title = `${activeLabel} — Self-Learning Agent`;
    }
  }, [activeLabel]);

  const handleAuthSuccess = (user) => {
    setAuthUser(user);
    setAuthNotice("");
    setInteractionCount(getCompletedInteractions(user.user_id));
    const target = intendedPageRef.current || "dashboard";
    handleNavigate(target, { replace: true });
  };

  const handleLogout = async () => {
    try {
      const csrf = getCsrfTokenFromCookie();
      const headers = buildApiHeaders(csrf ? { "X-CSRF-Token": csrf } : {});
      await fetch(AUTH_ENDPOINTS.logout(), {
        method: "POST",
        credentials: "include",
        headers,
      });
    } catch {
      // Clear local auth state even if network request fails
    }
    clearAccessToken();
    setAuthSessionHint(false);
    setAuthUser(null);
    setChatMounted(false);
    setAuthNotice("You have been signed out.");
    handleNavigate("login", { replace: true });
  };

  const handleUserIdChange = (nextUserId) => {
    if (authUser) return;
    const trimmed = typeof nextUserId === "string" ? nextUserId.trim() : "";
    if (trimmed && trimmed !== userId) {
      setUserId(trimmed);
      setSidebarUserInput(trimmed);
      setInteractionCount(getCompletedInteractions(trimmed));
    }
  };

  const handleSidebarUserSubmit = (e) => {
    e.preventDefault();
    if (authUser) return;
    const trimmed = sidebarUserInput.trim();
    if (!trimmed) {
      setSidebarUserInput(userId);
      return;
    }
    if (trimmed !== userId) {
      handleUserIdChange(trimmed);
    }
    setMobileMenuOpen(false);
  };

  const handleInteractionCompleted = (completedUserId) => {
    const nextCount = incrementCompletedInteractions(completedUserId);
    if (completedUserId === effectiveUserId) {
      setInteractionCount(nextCount);
    }
  };

  const handleSyncInteractionCount = () => {
    setInteractionCount(getCompletedInteractions(effectiveUserId));
  };

  useEffect(() => {
    const handleStorage = (e) => {
      if (!e.key || e.key === getInteractionsStorageKey(effectiveUserId)) {
        setInteractionCount(getCompletedInteractions(effectiveUserId));
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [effectiveUserId]);

  useEffect(() => {
    if (mobileNavOpen) {
      wasMobileNavOpenRef.current = true;
      const timer = setTimeout(() => {
        closeMobileMenuRef.current?.focus();
      }, 0);
      return () => clearTimeout(timer);
    } else if (wasMobileNavOpenRef.current) {
      wasMobileNavOpenRef.current = false;
      const isMobileHeaderVisible =
        openMobileMenuRef.current &&
        window.getComputedStyle(openMobileMenuRef.current).display !== "none" &&
        window.innerWidth < 768;
      if (isMobileHeaderVisible) {
        openMobileMenuRef.current?.focus();
      }
    }
  }, [mobileNavOpen]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setMobileMenuOpen(false);
        return;
      }

      if (e.key === "Tab" && sidebarRef.current) {
        const focusable = Array.from(
          sidebarRef.current.querySelectorAll(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!focusable.includes(document.activeElement)) {
          e.preventDefault();
          first.focus();
        } else if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileNavOpen]);

  if (authRestoring) {
    return <PageLoadingFallback pageName="Account Session" />;
  }

  const isAuthRoute = activePage === "login" || activePage === "register";
  const isProtectedBlocked = authRequired && !authUser && activePage !== "not_found";

  if (isAuthRoute || isProtectedBlocked) {
    return (
      <AuthPage
        mode={activePage === "register" ? "register" : "login"}
        authRequired={authRequired}
        notice={authNotice}
        onModeChange={(nextMode) =>
          handleNavigate(nextMode === "register" ? "register" : "login", {
            replace: true,
          })
        }
        onAuthSuccess={handleAuthSuccess}
        onContinueDemo={
          !authRequired
            ? () => {
                setAuthNotice("");
                handleNavigate("dashboard", { replace: true });
              }
            : undefined
        }
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col md:flex-row">
      {/* Mobile Top Bar */}
      <header
        inert={mobileNavOpen || undefined}
        aria-hidden={mobileNavOpen ? "true" : undefined}
        className="md:hidden sticky top-0 z-30 flex items-center justify-between gap-3 px-4 py-3 bg-slate-900/95 backdrop-blur border-b border-slate-800"
      >
        <div className="min-w-0">
          <p className="text-base font-bold text-white truncate">
            Self-Learning Agent
          </p>
          <p className="text-xs text-slate-400 truncate">{activeLabel}</p>
        </div>

        <button
          ref={openMobileMenuRef}
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          aria-label="Open navigation menu"
          aria-expanded={mobileNavOpen}
          aria-controls="app-sidebar"
          className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
        >
          <svg
            className="w-5 h-5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              d="M4 6h16M4 12h16M4 18h16"
            />
          </svg>
        </button>
      </header>

      {/* Mobile Drawer Backdrop */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm md:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        ref={sidebarRef}
        id="app-sidebar"
        className={`fixed inset-y-0 left-0 z-50 w-64 border-r border-slate-800 bg-slate-900 p-5 lg:p-6 flex flex-col overflow-y-auto transition-transform duration-200 ease-in-out md:sticky md:top-0 md:z-auto md:h-screen md:w-56 lg:w-64 md:translate-x-0 md:visible md:shrink-0 ${
          mobileNavOpen ? "translate-x-0 visible" : "-translate-x-full invisible"
        }`}
      >
        <div className="flex items-start justify-between gap-2 mb-8">
          <div>
            <p className="text-xl font-bold mb-1">
              Self-Learning Agent
            </p>
            <p className="text-xs text-slate-400">
              AI Agent Platform
            </p>
          </div>

          <button
            ref={closeMobileMenuRef}
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation menu"
            className="md:hidden p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
          >
            <svg
              className="w-5 h-5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        <nav className="space-y-2" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavigate(item.id)}
              aria-current={activePage === item.id ? "page" : undefined}
              className={`w-full text-left px-4 py-3 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${
                activePage === item.id
                  ? "bg-slate-800 text-white font-medium"
                  : "text-slate-400 hover:bg-slate-800 hover:text-white"
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        {/* Authenticated Account Controls or Dev Profile Switcher */}
        {authUser ? (
          <div className="mt-auto pt-4 border-t border-slate-800 space-y-2.5">
            <div className="space-y-0.5">
              <p className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                Signed in as
              </p>
              <p
                className="text-xs font-medium text-teal-300 truncate"
                title={authUser.email}
              >
                {authUser.email}
              </p>
              <p
                className="text-[11px] font-mono text-slate-400 truncate"
                title={authUser.user_id}
              >
                {authUser.user_id}
              </p>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="w-full px-3 py-2 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              Sign Out
            </button>
          </div>
        ) : (
          <form
            onSubmit={handleSidebarUserSubmit}
            className="mt-auto pt-4 border-t border-slate-800 space-y-2"
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <label htmlFor="activeProfileInput" className="text-slate-400 font-medium">
                Active Profile
              </label>
              <span
                className="font-mono text-teal-300 truncate max-w-[105px]"
                title={userId}
              >
                {userId}
              </span>
            </div>
            <div className="flex items-center gap-1.5 min-w-0">
              <input
                id="activeProfileInput"
                type="text"
                value={sidebarUserInput}
                onChange={(e) => setSidebarUserInput(e.target.value)}
                placeholder="user_id"
                aria-label="Active profile"
                className="flex-1 min-w-0 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:border-transparent"
              />
              <button
                type="submit"
                aria-label="Apply active profile"
                className="shrink-0 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
              >
                Apply
              </button>
            </div>
            <button
              type="button"
              onClick={() => handleNavigate("login")}
              className="w-full px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800/70 hover:bg-slate-800 text-teal-300 border border-slate-700/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
            >
              Sign In / Register
            </button>
          </form>
        )}
      </aside>

      {/* Main Content */}
      <main
        inert={mobileNavOpen || undefined}
        aria-hidden={mobileNavOpen ? "true" : undefined}
        className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 overflow-y-auto"
      >
        {(chatMounted || activePage === "chat") && (
          <div
            className={activePage === "chat" ? "block" : "hidden"}
            aria-hidden={activePage !== "chat" ? "true" : undefined}
          >
            <ErrorBoundary
              pageName="Chat"
              resetKey={`${activePage === "chat" ? "active" : "hidden"}-${effectiveUserId}`}
              onReturnToDashboard={() => handleNavigate("dashboard")}
            >
              <Suspense fallback={<PageLoadingFallback pageName="Chat" />}>
                <Chat
                  key={effectiveUserId}
                  userId={effectiveUserId}
                  isActive={activePage === "chat"}
                  onInteractionCompleted={handleInteractionCompleted}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        )}

        {activePage !== "chat" && (
          <ErrorBoundary
            pageName={activeLabel}
            resetKey={`${activePage}-${effectiveUserId}`}
            onReturnToDashboard={
              activePage !== "dashboard"
                ? () => handleNavigate("dashboard")
                : undefined
            }
          >
            <Suspense fallback={<PageLoadingFallback pageName={activeLabel} />}>
              {activePage === "evaluation" ? (
                <Evaluation userId={effectiveUserId} />
              ) : activePage === "memory" ? (
                <Memory
                  userId={effectiveUserId}
                  onUserIdChange={handleUserIdChange}
                  lockedUser={Boolean(authUser)}
                />
              ) : activePage === "learning" ? (
                <LearningHistory
                  userId={effectiveUserId}
                  onUserIdChange={handleUserIdChange}
                  lockedUser={Boolean(authUser)}
                />
              ) : activePage === "dashboard" ? (
                <Dashboard
                  userId={effectiveUserId}
                  interactionCount={interactionCount}
                  onRefreshInteractions={handleSyncInteractionCount}
                  onNavigate={handleNavigate}
                />
              ) : (
                <NotFound
                  pathname={route.path}
                  onReturnToDashboard={() => handleNavigate("dashboard")}
                />
              )}
            </Suspense>
          </ErrorBoundary>
        )}
      </main>
    </div>
  );
}

export default App;