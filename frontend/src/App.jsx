import { useState, useEffect } from "react";
import Dashboard from "./Dashboard";
import Chat from "./Chat";
import Evaluation from "./Evaluation";
import Memory from "./Memory";
import LearningHistory from "./LearningHistory";
import {
  getCompletedInteractions,
  getInteractionsStorageKey,
  incrementCompletedInteractions,
} from "./interactions";

const NAV_ITEMS = [
  { id: "dashboard", label: "Dashboard" },
  { id: "chat", label: "Chat" },
  { id: "evaluation", label: "Evaluation" },
  { id: "memory", label: "Memory" },
  { id: "learning", label: "Learning History" },
];

function App() {
  const [activePage, setActivePage] = useState("dashboard");
  const [userId, setUserId] = useState("demo_user");
  const [interactionCount, setInteractionCount] = useState(() =>
    getCompletedInteractions("demo_user")
  );
  const [mobileNavOpen, setMobileMenuOpen] = useState(false);

  const handleNavigate = (page) => {
    setActivePage(page);
    setMobileMenuOpen(false);
  };

  const handleUserIdChange = (nextUserId) => {
    const trimmed = typeof nextUserId === "string" ? nextUserId.trim() : "";
    if (trimmed && trimmed !== userId) {
      setUserId(trimmed);
      setInteractionCount(getCompletedInteractions(trimmed));
    }
  };

  const handleInteractionCompleted = (completedUserId) => {
    const nextCount = incrementCompletedInteractions(completedUserId);
    if (completedUserId === userId) {
      setInteractionCount(nextCount);
    }
  };

  const handleSyncInteractionCount = () => {
    setInteractionCount(getCompletedInteractions(userId));
  };

  useEffect(() => {
    const handleStorage = (e) => {
      if (!e.key || e.key === getInteractionsStorageKey(userId)) {
        setInteractionCount(getCompletedInteractions(userId));
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [userId]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileNavOpen]);

  const activeLabel =
    NAV_ITEMS.find((item) => item.id === activePage)?.label || "Dashboard";

  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col md:flex-row">
      {/* Mobile Top Bar */}
      <header className="md:hidden sticky top-0 z-30 flex items-center justify-between gap-3 px-4 py-3 bg-slate-900/95 backdrop-blur border-b border-slate-800">
        <div className="min-w-0">
          <h1 className="text-base font-bold text-white truncate">
            Self-Learning Agent
          </h1>
          <p className="text-xs text-slate-400 truncate">{activeLabel}</p>
        </div>

        <button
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
        id="app-sidebar"
        className={`fixed inset-y-0 left-0 z-50 w-64 border-r border-slate-800 bg-slate-900 p-5 lg:p-6 flex flex-col transition-transform duration-200 ease-in-out md:sticky md:top-0 md:z-auto md:h-screen md:w-56 lg:w-64 md:translate-x-0 md:visible md:shrink-0 md:overflow-y-auto ${
          mobileNavOpen ? "translate-x-0 visible" : "-translate-x-full invisible"
        }`}
      >
        <div className="flex items-start justify-between gap-2 mb-8">
          <div>
            <h1 className="text-xl font-bold mb-1">
              Self-Learning Agent
            </h1>
            <p className="text-xs text-slate-400">
              AI Agent Platform
            </p>
          </div>

          <button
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
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 overflow-y-auto">
        <div
          className={activePage === "chat" ? "block" : "hidden"}
          aria-hidden={activePage !== "chat" ? "true" : undefined}
        >
          <Chat
            key={userId}
            userId={userId}
            isActive={activePage === "chat"}
            onInteractionCompleted={handleInteractionCompleted}
          />
        </div>

        {activePage === "evaluation" ? (
          <Evaluation userId={userId} />
        ) : activePage === "memory" ? (
          <Memory userId={userId} onUserIdChange={handleUserIdChange} />
        ) : activePage === "learning" ? (
          <LearningHistory userId={userId} onUserIdChange={handleUserIdChange} />
        ) : activePage !== "chat" ? (
          <Dashboard
            userId={userId}
            interactionCount={interactionCount}
            onRefreshInteractions={handleSyncInteractionCount}
            onNavigate={handleNavigate}
          />
        ) : null}
      </main>
    </div>
  );
}

export default App;