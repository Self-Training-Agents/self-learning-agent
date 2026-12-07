import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Chat from "./Chat";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockChatFetch({
  sessionRes = () =>
    jsonResponse({
      user_id: "demo_user",
      session_id: "session_test",
      count: 0,
      messages: [],
    }),
  chatRes = null,
  feedbackRes = null,
} = {}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
    const target = String(url);
    const method = options?.method || "GET";

    if (target.includes("/sessions/") && method === "GET") {
      return sessionRes(target, options);
    }
    if (target.endsWith("/chat") && method === "POST" && chatRes) {
      return chatRes(target, options);
    }
    if (target.endsWith("/feedback") && method === "POST" && feedbackRes) {
      return feedbackRes(target, options);
    }
    throw new Error(`Unexpected fetch: ${method} ${target}`);
  });
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Chat component", () => {
  describe("A. Initial rendering", () => {
    it("renders initial empty chat state, input, and disabled send/clear buttons", async () => {
      mockChatFetch();

      render(<Chat userId="demo_user" />);

      expect(
        screen.getByRole("heading", { name: "Chat with Agent" })
      ).toBeInTheDocument();
      expect(screen.getByText("User: demo_user")).toBeInTheDocument();
      expect(
        await screen.findByText("Start a conversation with your agent...")
      ).toBeInTheDocument();

      const input = screen.getByLabelText("Chat message input");
      const sendBtn = screen.getByRole("button", { name: "Send message" });
      const clearBtn = screen.getByRole("button", {
        name: "Clear chat conversation",
      });

      expect(input).toHaveValue("");
      expect(sendBtn).toBeDisabled();
      expect(clearBtn).toBeDisabled();
    });

    it("restores and renders persisted user and assistant messages from the session endpoint", async () => {
      localStorage.setItem("agent_active_session_id_demo_user", "sess_saved_1");

      const fetchSpy = mockChatFetch({
        sessionRes: () =>
          jsonResponse({
            user_id: "demo_user",
            session_id: "sess_saved_1",
            count: 2,
            messages: [
              {
                role: "user",
                content: "Explain binary search",
                timestamp: "2026-12-04T10:00:00Z",
              },
              {
                role: "assistant",
                content: "Binary search divides a **sorted** array in half.",
                timestamp: "2026-12-04T10:00:02Z",
              },
            ],
          }),
      });

      render(<Chat userId="demo_user" />);

      expect(
        await screen.findByText("Explain binary search")
      ).toBeInTheDocument();
      expect(screen.getByText(/divides a/i)).toBeInTheDocument();
      expect(screen.getByText("You")).toBeInTheDocument();
      expect(screen.getByText("Agent")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Clear chat conversation" })
      ).toBeEnabled();
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringMatching(/\/sessions\/demo_user\/sess_saved_1$/),
        expect.objectContaining({ headers: expect.any(Object) })
      );
    });
  });

  describe("B. Sending messages", () => {
    it("sends a message to POST /chat, shows loading state, and renders the assistant reply", async () => {
      const user = userEvent.setup();
      localStorage.setItem("agent_active_session_id_demo_user", "sess_send_1");

      let resolveChat;
      const chatPromise = new Promise((resolve) => {
        resolveChat = resolve;
      });
      const onInteractionCompleted = vi.fn();

      const fetchSpy = mockChatFetch({
        chatRes: () => chatPromise,
      });

      render(
        <Chat
          userId="demo_user"
          onInteractionCompleted={onInteractionCompleted}
        />
      );

      await screen.findByText("Start a conversation with your agent...");

      const input = screen.getByLabelText("Chat message input");
      const sendBtn = screen.getByRole("button", { name: "Send message" });

      await user.type(input, "How does SQLite WAL mode work?");
      expect(sendBtn).toBeEnabled();

      await user.click(sendBtn);

      expect(screen.getByText("How does SQLite WAL mode work?")).toBeInTheDocument();
      expect(input).toHaveValue("");
      expect(input).toBeDisabled();
      expect(sendBtn).toBeDisabled();
      expect(sendBtn).toHaveTextContent("Sending...");
      expect(screen.getByText("Agent is thinking...")).toBeInTheDocument();

      resolveChat(
        jsonResponse({
          interaction_id: "int-101",
          response: "WAL writes changes to a separate write-ahead log file.",
          memories_used: [],
          rag_chunks_used: [],
          applied_guidance: [],
          memory_extracted: null,
        })
      );

      expect(
        await screen.findByText(
          "WAL writes changes to a separate write-ahead log file."
        )
      ).toBeInTheDocument();
      expect(screen.queryByText("Agent is thinking...")).not.toBeInTheDocument();
      expect(input).toBeEnabled();
      expect(onInteractionCompleted).toHaveBeenCalledWith("demo_user");

      const chatCall = fetchSpy.mock.calls.find(([u]) =>
        String(u).endsWith("/chat")
      );
      expect(chatCall).toBeDefined();
      expect(JSON.parse(chatCall[1].body)).toEqual({
        user_id: "demo_user",
        session_id: "sess_send_1",
        message: "How does SQLite WAL mode work?",
        use_rag: true,
        use_memory: true,
      });
    });
  });

  describe("C. Error handling", () => {
    it("handles network failure, HTTP 400/422/500/503, and non-JSON HTML responses safely", async () => {
      const user = userEvent.setup();
      let step = 0;

      mockChatFetch({
        chatRes: async () => {
          step += 1;
          if (step === 1) {
            throw new Error("Failed to fetch");
          }
          if (step === 2) {
            return jsonResponse(
              { detail: "Provide either a non-empty 'message' string." },
              400
            );
          }
          if (step === 3) {
            return jsonResponse(
              {
                detail: [
                  { msg: "Message content exceeds maximum length" },
                  { detail: "Invalid user_id" },
                ],
              },
              422
            );
          }
          if (step === 4) {
            return jsonResponse(
              { detail: "Gemini API is not configured." },
              503
            );
          }
          return new Response("<html><body>500 Server Error</body></html>", {
            status: 500,
            statusText: "Internal Server Error",
            headers: { "Content-Type": "text/html" },
          });
        },
      });

      render(<Chat userId="demo_user" />);
      await screen.findByText("Start a conversation with your agent...");

      const input = screen.getByLabelText("Chat message input");
      const sendBtn = screen.getByRole("button", { name: "Send message" });

      // 1. Network error
      await user.type(input, "Msg 1");
      await user.click(sendBtn);
      expect(
        await screen.findByText(
          /Cannot connect to the AI backend\. Please make sure the backend server is running\./i
        )
      ).toBeInTheDocument();

      // Dismiss error
      await user.click(
        screen.getByRole("button", { name: "Dismiss error notification" })
      );
      expect(screen.queryByText(/Request Failed:/i)).not.toBeInTheDocument();

      // 2. HTTP 400
      await user.type(input, "Msg 2");
      await user.click(sendBtn);
      expect(
        await screen.findByText("Provide either a non-empty 'message' string.")
      ).toBeInTheDocument();

      // 3. HTTP 422 validation array
      await user.type(input, "Msg 3");
      await user.click(sendBtn);
      expect(
        await screen.findByText(
          "Message content exceeds maximum length; Invalid user_id"
        )
      ).toBeInTheDocument();
      expect(screen.queryByText("[object Object]")).not.toBeInTheDocument();

      // 4. HTTP 503
      await user.type(input, "Msg 4");
      await user.click(sendBtn);
      expect(
        await screen.findByText("Gemini API is not configured.")
      ).toBeInTheDocument();

      // 5. Non-JSON HTML 500
      await user.type(input, "Msg 5");
      await user.click(sendBtn);
      expect(
        await screen.findByText(/Backend returned status 500/i)
      ).toBeInTheDocument();
      expect(input).toBeEnabled();
    });
  });

  describe("D. Feedback", () => {
    it("supports toggling positive/negative feedback, pending disabled state, submission, and 409/500 handling", async () => {
      const user = userEvent.setup();
      localStorage.setItem("agent_active_session_id_demo_user", "sess_fb_1");

      let resolveFeedback;
      let feedbackMode = "pending";

      const fetchSpy = mockChatFetch({
        chatRes: async () =>
          jsonResponse({
            interaction_id: "int-fb-1",
            response: "Here is a binary search explanation.",
            memories_used: [],
            rag_chunks_used: [],
            applied_guidance: [],
            memory_extracted: null,
          }),
        feedbackRes: () => {
          if (feedbackMode === "pending") {
            return new Promise((resolve) => {
              resolveFeedback = resolve;
            });
          }
          if (feedbackMode === "error") {
            return Promise.resolve(
              jsonResponse({ detail: "Feedback database write failed" }, 500)
            );
          }
          return Promise.resolve(
            jsonResponse({
              success: true,
              feedback_id: "fb-1",
              interaction_id: "int-fb-1",
              message: "Recorded.",
            })
          );
        },
      });

      render(<Chat userId="demo_user" />);
      await screen.findByText("Start a conversation with your agent...");

      await user.type(screen.getByLabelText("Chat message input"), "Explain BS");
      await user.click(screen.getByRole("button", { name: "Send message" }));
      await screen.findByText("Here is a binary search explanation.");

      const upBtn = screen.getByRole("button", {
        name: "Mark response as helpful",
      });
      const downBtn = screen.getByRole("button", {
        name: "Mark response as not helpful",
      });

      // Toggle positive feedback on and off
      await user.click(upBtn);
      expect(upBtn).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByText("Positive feedback selected")).toBeInTheDocument();

      await user.click(upBtn);
      expect(upBtn).toHaveAttribute("aria-pressed", "false");
      expect(
        screen.queryByText("Positive feedback selected")
      ).not.toBeInTheDocument();

      // Switch to negative feedback and fail first attempt
      await user.click(downBtn);
      expect(downBtn).toHaveAttribute("aria-pressed", "true");
      expect(
        screen.getByText(/Negative feedback selected/i)
      ).toBeInTheDocument();

      const commentInput = screen.getByLabelText("Optional feedback comment");
      await user.type(commentInput, "Prefer Java examples.");

      feedbackMode = "error";
      await user.click(screen.getByRole("button", { name: "Submit Feedback" }));

      expect(
        await screen.findAllByText("Feedback database write failed")
      ).toHaveLength(2); // inline error + toast

      // Retry with pending promise to verify disabled states during submission
      feedbackMode = "pending";
      const submitBtn = screen.getByRole("button", { name: "Submit Feedback" });
      await user.click(submitBtn);

      expect(submitBtn).toBeDisabled();
      expect(submitBtn).toHaveTextContent("Saving...");
      expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
      expect(commentInput).toBeDisabled();
      expect(upBtn).toBeDisabled();
      expect(downBtn).toBeDisabled();

      resolveFeedback(
        jsonResponse({
          success: true,
          feedback_id: "fb-1",
          interaction_id: "int-fb-1",
          message: "Recorded.",
        })
      );

      expect(
        await screen.findByText("Improvement feedback saved")
      ).toBeInTheDocument();

      const fbCall = fetchSpy.mock.calls.find(([u]) =>
        String(u).endsWith("/feedback")
      );
      expect(fbCall).toBeDefined();
      expect(JSON.parse(fbCall[1].body)).toEqual({
        interaction_id: "int-fb-1",
        query: "Explain BS",
        response: "Here is a binary search explanation.",
        rating: "negative",
        comment: "Prefer Java examples.",
        user_id: "demo_user",
        session_id: "sess_fb_1",
      });
    });

    it("handles HTTP 409 duplicate feedback by marking feedback as recorded", async () => {
      const user = userEvent.setup();
      mockChatFetch({
        chatRes: async () =>
          jsonResponse({
            interaction_id: "int-dup-1",
            response: "Duplicate test reply.",
          }),
        feedbackRes: async () =>
          jsonResponse({ detail: "Feedback already exists." }, 409),
      });

      render(<Chat userId="demo_user" />);
      await screen.findByText("Start a conversation with your agent...");

      await user.type(screen.getByLabelText("Chat message input"), "Hi");
      await user.click(screen.getByRole("button", { name: "Send message" }));
      await screen.findByText("Duplicate test reply.");

      await user.click(
        screen.getByRole("button", { name: "Mark response as helpful" })
      );
      await user.click(screen.getByRole("button", { name: "Submit Feedback" }));

      expect(
        await screen.findByText("Helpful feedback saved")
      ).toBeInTheDocument();
      expect(
        screen.getByText("Feedback already recorded for this response")
      ).toBeInTheDocument();
    });
  });

  describe("E. Session and chat history & G. Accessibility and interaction", () => {
    it("supports Enter to send, Shift+Enter for newline, and Clear Chat modal focus management + session rotation", async () => {
      const user = userEvent.setup();
      localStorage.setItem("agent_active_session_id_demo_user", "sess_orig_1");

      mockChatFetch({
        sessionRes: async (url) => {
          if (String(url).endsWith("/sess_orig_1")) {
            return jsonResponse({
              user_id: "demo_user",
              session_id: "sess_orig_1",
              count: 0,
              messages: [],
            });
          }
          return jsonResponse({
            user_id: "demo_user",
            session_id: "sess_new",
            count: 0,
            messages: [],
          });
        },
        chatRes: async () =>
          jsonResponse({
            interaction_id: "int-key-1",
            response: "Multiline reply received.",
          }),
      });

      render(<Chat userId="demo_user" />);
      await screen.findByText("Start a conversation with your agent...");

      const input = screen.getByLabelText("Chat message input");
      await user.type(input, "Line 1{Shift>}{Enter}{/Shift}Line 2");
      expect(input).toHaveValue("Line 1\nLine 2");

      await user.keyboard("{Enter}");
      expect(
        await screen.findByText("Multiline reply received.")
      ).toBeInTheDocument();

      // Open Clear Chat modal and test Escape + focus restoration
      const clearTrigger = screen.getByRole("button", {
        name: "Clear chat conversation",
      });
      await user.click(clearTrigger);

      const dialog = await screen.findByRole("dialog");
      expect(dialog).toHaveAttribute("aria-modal", "true");
      expect(
        screen.getByText("Chat with Agent").closest("[inert]")
      ).not.toBeNull();
      expect(
        within(dialog).getByText("Clear Conversation?")
      ).toBeInTheDocument();

      const cancelModalBtn = within(dialog).getByRole("button", {
        name: "Cancel",
      });
      await waitFor(() => expect(cancelModalBtn).toHaveFocus());

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      await waitFor(() => expect(clearTrigger).toHaveFocus());

      // Reopen and confirm Clear Chat -> clears messages and rotates session ID
      await user.click(clearTrigger);
      const reopenedDialog = await screen.findByRole("dialog");
      await user.click(
        within(reopenedDialog).getByRole("button", { name: "Clear Chat" })
      );

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(
        await screen.findByText("Start a conversation with your agent...")
      ).toBeInTheDocument();
      expect(
        screen.getByText("Started a new conversation session")
      ).toBeInTheDocument();

      const nextSessionId = localStorage.getItem(
        "agent_active_session_id_demo_user"
      );
      expect(nextSessionId).toBeTruthy();
      expect(nextSessionId).not.toBe("sess_orig_1");
    });
  });

  describe("F. Retrieval metadata", () => {
    it("renders retrieval metadata pills and expandable details when present, and omits them when empty", async () => {
      const user = userEvent.setup();
      let turn = 0;

      mockChatFetch({
        chatRes: async () => {
          turn += 1;
          if (turn === 1) {
            return jsonResponse({
              interaction_id: "int-meta-1",
              response: "Using your Java preference and RAG notes.",
              memories_used: ["User prefers Java for competitive programming."],
              rag_chunks_used: ["FastAPI supports dependency injection."],
              applied_guidance: [
                "Always check competitive programming preferences.",
              ],
              memory_extracted: {
                should_remember: true,
                content: "User is practicing graph algorithms.",
                type: "goal",
                scope: "competitive programming",
              },
            });
          }
          return jsonResponse({
            interaction_id: "int-meta-2",
            response: "Plain answer without retrieval context.",
            memories_used: [],
            rag_chunks_used: [],
            applied_guidance: [],
            memory_extracted: { should_remember: false },
          });
        },
      });

      render(<Chat userId="demo_user" />);
      await screen.findByText("Start a conversation with your agent...");

      const input = screen.getByLabelText("Chat message input");
      await user.type(input, "First question");
      await user.click(screen.getByRole("button", { name: "Send message" }));

      expect(
        await screen.findByText("Using your Java preference and RAG notes.")
      ).toBeInTheDocument();
      expect(screen.getByText("Memory learned")).toBeInTheDocument();
      expect(screen.getByText("1 memory retrieved")).toBeInTheDocument();
      expect(screen.getByText("1 learned guideline")).toBeInTheDocument();
      expect(screen.getByText("1 RAG chunk retrieved")).toBeInTheDocument();

      const detailsBtn = screen.getByRole("button", { name: /Details/i });
      expect(detailsBtn).toHaveAttribute("aria-expanded", "false");
      await user.click(detailsBtn);
      expect(detailsBtn).toHaveAttribute("aria-expanded", "true");

      expect(
        screen.getByText("User is practicing graph algorithms.")
      ).toBeInTheDocument();
      expect(
        screen.getByText("Always check competitive programming preferences.")
      ).toBeInTheDocument();
      expect(
        screen.getByText("User prefers Java for competitive programming.")
      ).toBeInTheDocument();
      expect(
        screen.getByText("FastAPI supports dependency injection.")
      ).toBeInTheDocument();

      // Second response has no metadata -> no extra Details button rendered
      await user.type(input, "Second question");
      await user.click(screen.getByRole("button", { name: "Send message" }));

      expect(
        await screen.findByText("Plain answer without retrieval context.")
      ).toBeInTheDocument();
      expect(
        screen.getAllByRole("button", { name: /Hide details|Details/i })
      ).toHaveLength(1);
    });

    it("shows the historical metadata notice only on restored assistant messages without metadata, while keeping live empty turns silent and honoring restored metadata", async () => {
      const user = userEvent.setup();
      localStorage.setItem(
        "agent_active_session_id_demo_user",
        "sess_history_plain"
      );

      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options = {}) => {
        const target = String(url);
        const method = options.method || "GET";

        if (target.endsWith("/sessions/demo_user") && method === "GET") {
          return jsonResponse({
            user_id: "demo_user",
            count: 2,
            sessions: [
              {
                session_id: "sess_history_plain",
                user_id: "demo_user",
                message_count: 2,
                updated_at: "2026-12-06T12:00:00Z",
              },
              {
                session_id: "sess_history_with_meta",
                user_id: "demo_user",
                message_count: 2,
                updated_at: "2026-12-05T12:00:00Z",
              },
            ],
          });
        }
        if (target.endsWith("/sessions/demo_user/sess_history_plain")) {
          return jsonResponse({
            user_id: "demo_user",
            session_id: "sess_history_plain",
            count: 2,
            messages: [
              { role: "user", content: "Historical user question" },
              { role: "assistant", content: "Historical agent reply" },
            ],
          });
        }
        if (target.endsWith("/sessions/demo_user/sess_history_with_meta")) {
          return jsonResponse({
            user_id: "demo_user",
            session_id: "sess_history_with_meta",
            count: 2,
            messages: [
              { role: "user", content: "Restored question with meta" },
              {
                role: "assistant",
                content: "Restored answer with full metadata",
                memories_used: ["Restored memory entry."],
                rag_chunks_used: ["Restored RAG snippet."],
                applied_guidance: ["Stay concise."],
                memory_extracted: {
                  should_remember: true,
                  content: "Extracted historical goal.",
                  type: "goal",
                  scope: "learning",
                },
              },
            ],
          });
        }
        if (target.endsWith("/chat") && method === "POST") {
          return jsonResponse({
            interaction_id: "int-live-empty",
            response: "Live answer with genuinely zero retrieved items.",
            memories_used: [],
            rag_chunks_used: [],
            applied_guidance: [],
            memory_extracted: { should_remember: false },
          });
        }
        throw new Error(`Unexpected fetch: ${method} ${target}`);
      });

      const { unmount } = render(<Chat userId="demo_user" />);

      expect(
        await screen.findByText("Historical agent reply")
      ).toBeInTheDocument();

      // Notice appears once (on the restored assistant card, NOT on the user card)
      const notices = screen.getAllByText(
        "Restored from session history — retrieval metadata is not saved across reloads."
      );
      expect(notices).toHaveLength(1);
      const userCard = screen
        .getByText("Historical user question")
        .closest("div.bg-slate-800");
      expect(userCard).not.toHaveTextContent(
        "Restored from session history — retrieval metadata is not saved across reloads."
      );

      // No fake zero counts and no empty Details button
      expect(
        screen.queryByText(/0 (memory|memories|RAG|learned)/i)
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /Details|Hide details/i })
      ).not.toBeInTheDocument();

      // Send a live message whose /chat returns genuinely empty retrieval arrays ->
      // live message shows neither the notice nor retrieval pills
      await user.type(
        screen.getByLabelText("Chat message input"),
        "New live question"
      );
      await user.click(screen.getByRole("button", { name: "Send message" }));

      const liveReply = await screen.findByText(
        "Live answer with genuinely zero retrieved items."
      );
      const liveCard = liveReply.closest("div.bg-slate-800");
      expect(liveCard).not.toHaveTextContent(
        "Restored from session history — retrieval metadata is not saved across reloads."
      );
      expect(
        screen.getAllByText(
          "Restored from session history — retrieval metadata is not saved across reloads."
        )
      ).toHaveLength(1);
      expect(
        screen.queryByRole("button", { name: /Details|Hide details/i })
      ).not.toBeInTheDocument();

      unmount();

      // Forward compatibility: restored message containing metadata fields renders pills normally
      localStorage.setItem(
        "agent_active_session_id_demo_user",
        "sess_history_with_meta"
      );
      render(<Chat userId="demo_user" />);

      expect(
        await screen.findByText("Restored answer with full metadata")
      ).toBeInTheDocument();
      expect(
        screen.queryByText(
          "Restored from session history — retrieval metadata is not saved across reloads."
        )
      ).not.toBeInTheDocument();
      expect(screen.getByText("Memory learned")).toBeInTheDocument();
      expect(screen.getByText("1 memory retrieved")).toBeInTheDocument();
      expect(screen.getByText("1 learned guideline")).toBeInTheDocument();
      expect(screen.getByText("1 RAG chunk retrieved")).toBeInTheDocument();
    });
  });

  describe("G. Retrieval controls, cancellation, and response latency", () => {
    it("sends selected use_rag and use_memory flags and isolates preferences per user", async () => {
      const user = userEvent.setup();
      localStorage.setItem("agent_active_session_id_demo_user", "sess_prefs_demo");
      localStorage.setItem("agent_active_session_id_alice_dev", "sess_prefs_alice");

      const chatPayloads = [];
      mockChatFetch({
        chatRes: async (_url, options) => {
          chatPayloads.push(JSON.parse(options.body));
          return jsonResponse({
            interaction_id: `int-pref-${chatPayloads.length}`,
            response: "Context settings applied.",
            memories_used: [],
            rag_chunks_used: [],
            applied_guidance: [],
            memory_extracted: null,
          });
        },
      });

      const { rerender } = render(<Chat userId="demo_user" />);
      await screen.findByText("Start a conversation with your agent...");

      const ragToggle = screen.getByRole("button", {
        name: /Knowledge Docs \(RAG\)/i,
      });
      const memoryToggle = screen.getByRole("button", {
        name: /Memory Context/i,
      });

      expect(ragToggle).toHaveAttribute("aria-pressed", "true");
      expect(memoryToggle).toHaveAttribute("aria-pressed", "true");

      // Turn RAG off for demo_user while keeping Memory on
      await user.click(ragToggle);
      expect(ragToggle).toHaveAttribute("aria-pressed", "false");
      expect(memoryToggle).toHaveAttribute("aria-pressed", "true");

      const input = screen.getByLabelText("Chat message input");
      await user.type(input, "Check RAG disabled");
      await user.click(screen.getByRole("button", { name: "Send message" }));
      await screen.findByText("Context settings applied.");

      expect(chatPayloads[0]).toEqual({
        user_id: "demo_user",
        session_id: "sess_prefs_demo",
        message: "Check RAG disabled",
        use_rag: false,
        use_memory: true,
      });

      // Switch to alice_dev -> defaults should be fresh (both true), not demo_user's false RAG
      rerender(<Chat userId="alice_dev" />);
      await screen.findByText("Start a conversation with your agent...");
      expect(
        screen.getByRole("button", { name: /Knowledge Docs \(RAG\)/i })
      ).toHaveAttribute("aria-pressed", "true");
      expect(
        screen.getByRole("button", { name: /Memory Context/i })
      ).toHaveAttribute("aria-pressed", "true");

      // Turn Memory off for alice_dev
      await user.click(screen.getByRole("button", { name: /Memory Context/i }));
      await user.type(screen.getByLabelText("Chat message input"), "Alice query");
      await user.click(screen.getByRole("button", { name: "Send message" }));
      await screen.findByText("Context settings applied.");

      expect(chatPayloads[1]).toEqual({
        user_id: "alice_dev",
        session_id: "sess_prefs_alice",
        message: "Alice query",
        use_rag: true,
        use_memory: false,
      });

      // Switch back to demo_user -> demo_user's saved preference (useRag: false, useMemory: true) is restored
      rerender(<Chat userId="demo_user" />);
      await screen.findByText("Start a conversation with your agent...");
      expect(
        screen.getByRole("button", { name: /Knowledge Docs \(RAG\)/i })
      ).toHaveAttribute("aria-pressed", "false");
      expect(
        screen.getByRole("button", { name: /Memory Context/i })
      ).toHaveAttribute("aria-pressed", "true");
    });

    it("cancels an active request with Stop Generating without showing an error banner and ignores late responses", async () => {
      const user = userEvent.setup();
      const onInteractionCompleted = vi.fn();
      let capturedSignal = null;
      let resolveLateResponse;

      mockChatFetch({
        chatRes: async (_url, options) => {
          capturedSignal = options.signal;
          return new Promise((resolve) => {
            resolveLateResponse = resolve;
          });
        },
      });

      render(
        <Chat userId="demo_user" onInteractionCompleted={onInteractionCompleted} />
      );
      await screen.findByText("Start a conversation with your agent...");

      await user.type(
        screen.getByLabelText("Chat message input"),
        "Long running request"
      );
      await user.click(screen.getByRole("button", { name: "Send message" }));

      expect(await screen.findByText("Agent is thinking...")).toBeInTheDocument();
      const stopBtn = screen.getByRole("button", { name: "Stop generating" });
      await user.click(stopBtn);

      expect(capturedSignal?.aborted).toBe(true);
      expect(screen.queryByText("Agent is thinking...")).not.toBeInTheDocument();
      expect(screen.getByLabelText("Chat message input")).toBeEnabled();
      expect(
        screen.getByText("Response generation stopped.")
      ).toBeInTheDocument();
      expect(screen.queryByText(/Request Failed:/i)).not.toBeInTheDocument();
      expect(screen.queryByTestId("chat-response-latency")).not.toBeInTheDocument();

      // Even if a late response settles later, it must not render or count as completed
      resolveLateResponse(
        jsonResponse({
          interaction_id: "late-int-1",
          response: "Should never appear after cancel",
        })
      );
      await Promise.resolve();
      await Promise.resolve();

      expect(
        screen.queryByText("Should never appear after cancel")
      ).not.toBeInTheDocument();
      expect(onInteractionCompleted).not.toHaveBeenCalled();
    });

    it("renders client response time on success and omits it on failed requests", async () => {
      const user = userEvent.setup();
      let step = 0;

      mockChatFetch({
        chatRes: async () => {
          step += 1;
          if (step === 1) {
            return jsonResponse({
              interaction_id: "int-lat-1",
              response: "Measured response reply.",
              latency_ms: 820,
              memories_used: [],
              rag_chunks_used: [],
              applied_guidance: [],
              memory_extracted: null,
            });
          }
          return jsonResponse({ detail: "Upstream timeout." }, 504);
        },
      });

      render(<Chat userId="demo_user" />);
      await screen.findByText("Start a conversation with your agent...");

      const input = screen.getByLabelText("Chat message input");
      await user.type(input, "Measure latency");
      await user.click(screen.getByRole("button", { name: "Send message" }));

      expect(
        await screen.findByText("Measured response reply.")
      ).toBeInTheDocument();
      const latencyBadge = screen.getByTestId("chat-response-latency");
      expect(latencyBadge).toHaveTextContent(/^Response time: \d+(?:\.\d{2})? (ms|s)$/);

      // Second request fails -> count of latency badges remains 1 and error banner renders
      await user.type(input, "Trigger failure");
      await user.click(screen.getByRole("button", { name: "Send message" }));
      expect(await screen.findByText("Upstream timeout.")).toBeInTheDocument();
      expect(screen.getAllByTestId("chat-response-latency")).toHaveLength(1);
    });
  });

  describe("H. Session browser and session management", () => {
    it("loads session history, handles empty & error states with Retry, and isolates sessions per user", async () => {
      const user = userEvent.setup();
      let resolveDemoSessions;
      let demoAttempts = 0;

      localStorage.setItem("agent_active_session_id_demo_user", "sess_demo_1");
      localStorage.setItem("agent_active_session_id_alice", "sess_alice_1");

      vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        const target = String(url);
        if (target.endsWith("/sessions/demo_user")) {
          demoAttempts += 1;
          if (demoAttempts === 1) {
            return new Promise((resolve) => {
              resolveDemoSessions = resolve;
            });
          }
          if (demoAttempts === 2) {
            return jsonResponse({ detail: "Session store busy" }, 503);
          }
          return jsonResponse({
            user_id: "demo_user",
            count: 2,
            sessions: [
              {
                session_id: "sess_demo_1",
                user_id: "demo_user",
                message_count: 4,
                updated_at: "2026-12-06T12:00:00Z",
              },
              {
                session_id: "sess_demo_2",
                user_id: "demo_user",
                message_count: 1,
                updated_at: "2026-12-05T09:30:00Z",
              },
            ],
          });
        }
        if (target.endsWith("/sessions/alice")) {
          return jsonResponse({
            user_id: "alice",
            count: 0,
            sessions: [],
          });
        }
        if (target.includes("/sessions/")) {
          return jsonResponse({ count: 0, messages: [] });
        }
        throw new Error(`Unexpected fetch: ${target}`);
      });

      const { rerender } = render(<Chat userId="demo_user" />);

      const toggleBtn = screen.getByRole("button", {
        name: "Toggle conversation sessions",
      });
      await user.click(toggleBtn);
      expect(screen.getByText("Loading sessions...")).toBeInTheDocument();

      // 1st attempt fails on network/503 -> wait actually resolve 1st with 503 directly or test empty
      resolveDemoSessions(jsonResponse({ detail: "Temporary session error" }, 503));
      expect(
        await screen.findByText("Temporary session error")
      ).toBeInTheDocument();

      // Retry fails once more, then succeeds cleanly
      await user.click(
        screen.getByRole("button", { name: "Retry Loading Sessions" })
      );
      expect(await screen.findByText("Session store busy")).toBeInTheDocument();

      await user.click(
        screen.getByRole("button", { name: "Retry Loading Sessions" })
      );
      expect(
        await screen.findByTestId("session-item-sess_demo_1")
      ).toBeInTheDocument();
      const activeItem = screen.getByTestId("session-item-sess_demo_1");
      expect(activeItem).toHaveTextContent("Active");
      expect(activeItem).toHaveTextContent("4 messages");
      expect(screen.getByTestId("session-item-sess_demo_2")).toHaveTextContent(
        "1 message"
      );

      // Switching user isolates session list & renders empty state for alice
      rerender(<Chat userId="alice" />);
      expect(
        await screen.findByText("No saved sessions yet for alice.")
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("session-item-sess_demo_1")
      ).not.toBeInTheDocument();
    });

    it("selects a previous session, hydrates messages, warns on unsent drafts, supports New Chat, and aborts pending requests", async () => {
      const user = userEvent.setup();
      localStorage.setItem("agent_active_session_id_demo_user", "sess_cur");

      let chatAbortSignal = null;
      let resolvePendingChat;

      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options = {}) => {
        const target = String(url);
        const method = options.method || "GET";

        if (target.endsWith("/sessions/demo_user") && method === "GET") {
          return jsonResponse({
            user_id: "demo_user",
            count: 2,
            sessions: [
              {
                session_id: "sess_cur",
                user_id: "demo_user",
                message_count: 2,
                updated_at: "2026-12-06T12:00:00Z",
              },
              {
                session_id: "sess_older",
                user_id: "demo_user",
                message_count: 2,
                updated_at: "2026-12-05T10:00:00Z",
              },
            ],
          });
        }
        if (target.endsWith("/sessions/demo_user/sess_cur")) {
          return jsonResponse({
            user_id: "demo_user",
            session_id: "sess_cur",
            count: 1,
            messages: [{ role: "assistant", content: "Current session greeting." }],
          });
        }
        if (target.endsWith("/sessions/demo_user/sess_older")) {
          return jsonResponse({
            user_id: "demo_user",
            session_id: "sess_older",
            count: 2,
            messages: [
              { role: "user", content: "Old question?" },
              { role: "assistant", content: "Old hydrated answer!" },
            ],
          });
        }
        if (target.includes("/sessions/demo_user/")) {
          return jsonResponse({ count: 0, messages: [] });
        }
        if (target.endsWith("/chat") && method === "POST") {
          chatAbortSignal = options.signal;
          return new Promise((resolve) => {
            resolvePendingChat = resolve;
          });
        }
        throw new Error(`Unexpected fetch: ${method} ${target}`);
      });

      render(<Chat userId="demo_user" />);
      expect(
        await screen.findByText("Current session greeting.")
      ).toBeInTheDocument();

      await user.click(
        screen.getByRole("button", { name: "Toggle conversation sessions" })
      );
      const olderRow = await screen.findByTestId("session-item-sess_older");

      // Unsent draft warning: Keep Draft cancels switch
      const input = screen.getByLabelText("Chat message input");
      await user.type(input, "Important unsent draft");
      await user.click(
        within(olderRow).getByRole("button", { name: "Select session sess_older" })
      );

      const draftDialog = await screen.findByRole("dialog");
      expect(draftDialog).toHaveTextContent("Discard Unsent Draft?");
      await user.click(
        within(draftDialog).getByRole("button", { name: "Keep Draft" })
      );
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(input).toHaveValue("Important unsent draft");
      expect(screen.getByText("Current session greeting.")).toBeInTheDocument();

      // Confirm switching discards draft & hydrates older session
      await user.click(
        within(olderRow).getByRole("button", { name: "Select session sess_older" })
      );
      await user.click(
        screen.getByRole("button", { name: "Discard Draft & Switch" })
      );
      expect(await screen.findByText("Old hydrated answer!")).toBeInTheDocument();
      expect(
        screen.queryByText("Current session greeting.")
      ).not.toBeInTheDocument();
      expect(input).toHaveValue("");
      expect(localStorage.getItem("agent_active_session_id_demo_user")).toBe(
        "sess_older"
      );

      // Start an in-flight /chat request, then click New Chat -> aborts & ignores late response
      await user.type(input, "Slow in-flight message");
      await user.click(screen.getByRole("button", { name: "Send message" }));
      expect(await screen.findByText("Agent is thinking...")).toBeInTheDocument();

      await user.click(
        screen.getByRole("button", { name: "Start new chat session" })
      );
      expect(chatAbortSignal?.aborted).toBe(true);
      expect(
        await screen.findByText("Start a conversation with your agent...")
      ).toBeInTheDocument();
      expect(localStorage.getItem("agent_active_session_id_demo_user")).not.toBe(
        "sess_older"
      );

      resolvePendingChat(
        jsonResponse({ interaction_id: "late-1", response: "Late orphaned reply" })
      );
      await Promise.resolve();
      expect(
        screen.queryByText("Late orphaned reply")
      ).not.toBeInTheDocument();
    });

    it("deletes sessions via confirmation modal and switches cleanly when deleting the active session", async () => {
      const user = userEvent.setup();
      localStorage.setItem("agent_active_session_id_demo_user", "sess_del_active");

      let deletedIds = [];
      let deleteShouldFail = true;

      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options = {}) => {
        const target = String(url);
        const method = options.method || "GET";

        if (target.endsWith("/sessions/demo_user") && method === "GET") {
          return jsonResponse({
            user_id: "demo_user",
            count: 2,
            sessions: [
              {
                session_id: "sess_del_active",
                user_id: "demo_user",
                message_count: 2,
                updated_at: "2026-12-06T12:00:00Z",
              },
              {
                session_id: "sess_fallback",
                user_id: "demo_user",
                message_count: 1,
                updated_at: "2026-12-05T10:00:00Z",
              },
            ],
          });
        }
        if (target.endsWith("/sessions/demo_user/sess_del_active") && method === "GET") {
          return jsonResponse({
            user_id: "demo_user",
            session_id: "sess_del_active",
            count: 1,
            messages: [{ role: "assistant", content: "Active to delete." }],
          });
        }
        if (target.endsWith("/sessions/demo_user/sess_fallback") && method === "GET") {
          return jsonResponse({
            user_id: "demo_user",
            session_id: "sess_fallback",
            count: 1,
            messages: [{ role: "assistant", content: "Fallback session loaded." }],
          });
        }
        if (target.endsWith("/sessions/demo_user/sess_del_active") && method === "DELETE") {
          if (deleteShouldFail) {
            return jsonResponse({ detail: "Delete rejected" }, 500);
          }
          deletedIds.push("sess_del_active");
          return jsonResponse({
            success: true,
            user_id: "demo_user",
            session_id: "sess_del_active",
          });
        }
        throw new Error(`Unexpected fetch: ${method} ${target}`);
      });

      render(<Chat userId="demo_user" />);
      expect(await screen.findByText("Active to delete.")).toBeInTheDocument();

      await user.click(
        screen.getByRole("button", { name: "Toggle conversation sessions" })
      );
      await user.click(
        await screen.findByRole("button", { name: "Delete session sess_del_active" })
      );

      const deleteDialog = await screen.findByRole("dialog");
      expect(deleteDialog).toHaveTextContent("Delete Conversation Session?");

      // First delete attempt fails -> stays in dialog & displays readable error
      await user.click(
        within(deleteDialog).getByRole("button", { name: "Delete Session" })
      );
      expect(await within(deleteDialog).findByText("Delete rejected")).toBeInTheDocument();

      // Retry succeeds -> removes active session and automatically falls back to sess_fallback
      deleteShouldFail = false;
      await user.click(
        within(deleteDialog).getByRole("button", { name: "Delete Session" })
      );

      expect(deletedIds).toEqual(["sess_del_active"]);
      expect(
        await screen.findByText("Fallback session loaded.")
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("session-item-sess_del_active")
      ).not.toBeInTheDocument();
      expect(localStorage.getItem("agent_active_session_id_demo_user")).toBe(
        "sess_fallback"
      );
    });
  });
});
