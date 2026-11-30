import { useState } from "react";
import Dashboard from "./Dashboard";
import Chat from "./Chat";
import Evaluation from "./Evaluation";
import Memory from "./Memory";
import LearningHistory from "./LearningHistory";
function App() {
  const [activePage, setActivePage] = useState("dashboard");
  return (
    <div className="min-h-screen bg-slate-950 text-white flex">

      {/* Sidebar */}
      <aside className="w-64 border-r border-slate-800 bg-slate-900 p-6">

        <h1 className="text-xl font-bold mb-2">
          Self-Learning Agent
        </h1>

        <p className="text-xs text-slate-400 mb-8">
          AI Agent Platform
        </p>

        <nav className="space-y-2">

          <button
            onClick={() => setActivePage("dashboard")}
            className={`w-full text-left px-4 py-3 rounded-lg ${
              activePage === "dashboard"
                ? "bg-slate-800 text-white"
                : "text-slate-400 hover:bg-slate-800 hover:text-white"
            }`}
          >
            Dashboard
          </button>

          <button
            onClick={() => setActivePage("chat")}
            className={`w-full text-left px-4 py-3 rounded-lg ${
              activePage === "chat"
                ? "bg-slate-800 text-white"
                : "text-slate-400 hover:bg-slate-800 hover:text-white"
            }`}
          >
            Chat
          </button>

          <button
            onClick={() => setActivePage("evaluation")}
            className={`w-full text-left px-4 py-3 rounded-lg ${
              activePage === "evaluation"
                ? "bg-slate-800 text-white"
                : "text-slate-400 hover:bg-slate-800 hover:text-white"
            }`}
          >
            Evaluation
          </button>

          <button
            onClick={() => setActivePage("memory")}
            className={`w-full text-left px-4 py-3 rounded-lg ${
              activePage === "memory"
                ? "bg-slate-800 text-white"
                : "text-slate-400 hover:bg-slate-800 hover:text-white"
            }`}
          >
            Memory
          </button>

          <button
            onClick={() => setActivePage("learning")}
            className={`w-full text-left px-4 py-3 rounded-lg ${
              activePage === "learning"
                ? "bg-slate-800 text-white"
                : "text-slate-400 hover:bg-slate-800 hover:text-white"
            }`}
          >
            Learning History
          </button>

        </nav>

      </aside>

      {/* Main Content */}
      <main className="flex-1 p-6 sm:p-10 overflow-y-auto">
        {activePage === "chat" ? (
          <Chat />
        ) : activePage === "evaluation" ? (
          <Evaluation />
        ) : activePage === "memory" ? (
          <Memory />
        ) : activePage === "learning" ? (
          <LearningHistory />
        ) : (
          <Dashboard onNavigate={setActivePage} />
        )}
      </main>

    </div>
  )
}

export default App