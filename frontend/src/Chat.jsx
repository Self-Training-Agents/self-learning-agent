import { useState, useEffect, useRef } from "react";

function Chat() {
  const [message, setMessage] = useState("");
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const messagesEndRef = useRef(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, loading]);

  const sendMessage = async () => {
    if (!message.trim() || loading) return;

    const userMessage = message.trim();
    setError(null);

    setMessages((prev) => [
      ...prev,
      {
        role: "user",
        content: userMessage,
      },
    ]);

    setMessage("");
    setLoading(true);

    try {
      const response = await fetch("http://127.0.0.1:8000/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          user_id: "demo_user",
          session_id: "demo_session",
          message: userMessage,
        }),
      });

      if (!response.ok) {
        let errorDetail = `Backend returned status ${response.status} (${response.statusText})`;
        try {
          const errData = await response.json();
          if (errData?.detail) {
            errorDetail =
              typeof errData.detail === "string"
                ? errData.detail
                : JSON.stringify(errData.detail);
          }
        } catch {
          // Ignore JSON parsing errors for error response
        }
        throw new Error(errorDetail);
      }

      const data = await response.json();

      // Safely persist completed interaction count in localStorage
      try {
        const raw = localStorage.getItem("agent_completed_interactions");
        const count = parseInt(raw, 10);
        const nextCount = isNaN(count) ? 1 : count + 1;
        localStorage.setItem("agent_completed_interactions", String(nextCount));
      } catch (storageErr) {
        console.warn("Could not persist interaction count to localStorage:", storageErr);
      }

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: data.response,
          feedback: null,
        },
      ]);
    } catch (err) {
      console.error("Chat error:", err);
      let errorMessage = err.message || "Unable to connect to the agent backend.";
      if (err.message && err.message.toLowerCase().includes("failed to fetch")) {
        errorMessage =
          "Cannot connect to the AI backend. Please make sure the backend server is running.";
      }
      setError(errorMessage);
    } finally {
      setLoading(false);
    }
  };

  const handleFeedback = (index, type) => {
    setMessages((prev) =>
      prev.map((msg, i) => {
        if (i !== index) return msg;
        // Toggle selection off if already selected, otherwise set to type
        return {
          ...msg,
          feedback: msg.feedback === type ? null : type,
        };
      })
    );
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white p-4 sm:p-8">
      <h1 className="text-3xl sm:text-4xl font-bold mb-2">
        Chat with Agent
      </h1>

      <p className="text-slate-400 mb-6 sm:mb-8 text-sm sm:text-base">
        Interact with your self-learning agent.
      </p>

      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-6 min-h-[500px] flex flex-col">
        {/* Messages List */}
        <div className="flex-1 space-y-4 overflow-y-auto">
          {messages.length === 0 ? (
            <div className="text-slate-500 text-center mt-20 text-sm sm:text-base">
              Start a conversation with your agent...
            </div>
          ) : (
            messages.map((msg, index) => (
              <div
                key={index}
                className="bg-slate-800 rounded-lg p-4"
              >
                <div className="text-sm text-slate-400 mb-1">
                  {msg.role === "user" ? "You" : "Agent"}
                </div>

                <div className="whitespace-pre-wrap text-sm sm:text-base leading-relaxed">
                  {msg.content}
                </div>

                {/* Feedback options for assistant responses */}
                {msg.role === "assistant" && (
                  <div className="mt-3 pt-2 border-t border-slate-700/50 flex items-center justify-between text-xs text-slate-400">
                    <span>Was this response helpful?</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleFeedback(index, "up")}
                        title="Helpful"
                        aria-label="Thumbs up"
                        className={`p-1.5 rounded-md flex items-center gap-1 transition-colors ${
                          msg.feedback === "up"
                            ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/40"
                            : "text-slate-400 hover:text-slate-200 hover:bg-slate-700/50"
                        }`}
                      >
                        <svg
                          className="w-4 h-4"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="2"
                            d="M14 10h4.764a2 2 0 011.789 2.894l-3.5 7A2 2 0 0115.263 21h-4.017c-.163 0-.326-.02-.485-.06L7 20m7-10V5a2 2 0 00-2-2h-.095c-.5 0-.905.405-.905.905 0 .714-.211 1.412-.608 2.006L7 11v9m7-10h-2M7 20H5a2 2 0 01-2-2v-6a2 2 0 012-2h2.5"
                          />
                        </svg>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleFeedback(index, "down")}
                        title="Not helpful"
                        aria-label="Thumbs down"
                        className={`p-1.5 rounded-md flex items-center gap-1 transition-colors ${
                          msg.feedback === "down"
                            ? "bg-rose-500/20 text-rose-400 border border-rose-500/40"
                            : "text-slate-400 hover:text-slate-200 hover:bg-slate-700/50"
                        }`}
                      >
                        <svg
                          className="w-4 h-4"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="2"
                            d="M10 14H5.236a2 2 0 01-1.789-2.894l3.5-7A2 2 0 018.736 3h4.018c.163 0 .326.02.485.06L17 4m-7 10v5a2 2 0 002 2h.096c.5 0 .905-.405.905-.904 0-.715.211-1.413.608-2.008L17 13V4m-7 10h2m5-10h2a2 2 0 012 2v6a2 2 0 01-2 2h-2.5"
                          />
                        </svg>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))
          )}

          {/* Loading Indicator */}
          {loading && (
            <div className="bg-slate-800/80 border border-slate-700/50 rounded-lg p-4">
              <div className="text-sm text-slate-400 mb-2 flex items-center gap-2">
                <span>Agent</span>
                <span className="inline-block w-2 h-2 rounded-full bg-teal-500 animate-pulse"></span>
              </div>
              <div className="flex items-center gap-2 text-slate-400 text-sm">
                <svg
                  className="animate-spin h-4 w-4 text-teal-400"
                  viewBox="0 0 24 24"
                  fill="none"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  ></circle>
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  ></path>
                </svg>
                <span>Agent is thinking...</span>
              </div>
            </div>
          )}

          {/* Auto-scroll target */}
          <div ref={messagesEndRef} />
        </div>

        {/* Error Banner */}
        {error && (
          <div className="mt-4 bg-rose-950/40 border border-rose-800/60 rounded-lg px-4 py-3 flex items-start justify-between gap-3 text-sm text-rose-200">
            <div className="flex items-start gap-2.5">
              <svg
                className="w-5 h-5 text-rose-400 shrink-0 mt-0.5"
                viewBox="0 0 20 20"
                fill="currentColor"
              >
                <path
                  fillRule="evenodd"
                  d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z"
                  clipRule="evenodd"
                />
              </svg>
              <div>
                <span className="font-semibold text-rose-300">Request Failed:</span>{" "}
                {error}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-rose-400 hover:text-rose-200 text-xs px-2 py-0.5 rounded hover:bg-rose-900/50 transition-colors"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Input Bar */}
        <div className="flex gap-2 sm:gap-3 mt-4 sm:mt-6">
          <input
            type="text"
            value={message}
            disabled={loading}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !loading) sendMessage();
            }}
            placeholder={
              loading ? "Waiting for agent..." : "Ask your agent something..."
            }
            className="flex-1 bg-slate-800 border border-slate-700 rounded-lg px-4 py-3 outline-none focus:border-teal-500 disabled:opacity-60 disabled:cursor-not-allowed text-white placeholder-slate-500 text-sm sm:text-base"
          />

          <button
            type="button"
            onClick={sendMessage}
            disabled={loading || !message.trim()}
            className="bg-teal-600 hover:bg-teal-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed px-5 sm:px-6 py-3 rounded-lg font-semibold flex items-center justify-center gap-2 transition-colors shrink-0 text-sm sm:text-base"
          >
            {loading ? (
              <>
                <svg
                  className="animate-spin h-4 w-4 text-slate-400"
                  viewBox="0 0 24 24"
                  fill="none"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  ></circle>
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  ></path>
                </svg>
                <span>Sending...</span>
              </>
            ) : (
              <span>Send</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export default Chat;