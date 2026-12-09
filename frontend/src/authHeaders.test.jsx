import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("Protected GET endpoint authentication compatibility", () => {
  it("attaches Bearer Authorization headers across Dashboard, Memory, LearningHistory, Evaluation, and Chat when VITE_API_AUTH_TOKEN is configured", async () => {
    vi.stubEnv("VITE_API_AUTH_TOKEN", "configured-test-token");
    vi.resetModules();

    const [
      { default: Dashboard },
      { default: Memory },
      { default: LearningHistory },
      { default: Evaluation },
      { default: Chat },
    ] = await Promise.all([
      import("./Dashboard"),
      import("./Memory"),
      import("./LearningHistory"),
      import("./Evaluation"),
      import("./Chat"),
    ]);

    localStorage.setItem("agent_active_session_id_demo_user", "sess_auth_1");

    const capturedProtectedCalls = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
      const target = String(url);
      if (
        target.includes("/memories/") ||
        target.includes("/sessions/") ||
        target.endsWith("/documents") ||
        target.endsWith("/learning/history") ||
        target.endsWith("/learning/guidance") ||
        target.includes("/feedback") ||
        target.endsWith("/evaluation/retrieval")
      ) {
        capturedProtectedCalls.push({ target, headers: options?.headers });
      }

      if (target.endsWith("/health")) {
        return jsonResponse({ status: "healthy", database: "connected" });
      }
      if (target.endsWith("/documents")) {
        return jsonResponse({ count: 0, documents: [] });
      }
      if (target.includes("/memories/")) {
        return jsonResponse({
          user_id: "demo_user",
          count: 1,
          memories: [
            {
              id: 1,
              content: "Authenticated memory item.",
              type: "preference",
              scope: "general",
              importance: 0.8,
              created_at: "2026-12-01T10:00:00Z",
              updated_at: "2026-12-01T10:00:00Z",
            },
          ],
        });
      }
      if (target.endsWith("/learning/history")) {
        return jsonResponse({ statistics: {}, active_guidance: [], proposals: [] });
      }
      if (target.endsWith("/learning/guidance")) {
        return jsonResponse({ total: 0, active_count: 0, guidance: [] });
      }
      if (target.includes("/feedback")) {
        return jsonResponse({ total: 0, stats: {}, feedback: [] });
      }
      if (target.endsWith("/evaluation/retrieval")) {
        return jsonResponse({ metrics: null, results: [] });
      }
      if (target.endsWith("/sessions/demo_user")) {
        return jsonResponse({
          user_id: "demo_user",
          count: 1,
          sessions: [
            {
              session_id: "sess_auth_1",
              user_id: "demo_user",
              message_count: 1,
              updated_at: "2026-12-06T12:00:00Z",
            },
          ],
        });
      }
      if (target.endsWith("/sessions/demo_user/sess_auth_1")) {
        return jsonResponse({
          user_id: "demo_user",
          session_id: "sess_auth_1",
          count: 1,
          messages: [{ role: "assistant", content: "Authenticated session message." }],
        });
      }
      throw new Error(`Unexpected fetch URL: ${target}`);
    });

    render(<Dashboard userId="demo_user" />);
    await screen.findByText("Online & Operational");

    render(<Memory userId="demo_user" />);
    await screen.findByText("Authenticated memory item.");

    render(<LearningHistory userId="demo_user" />);
    await screen.findByText("Knowledge Evolution Timeline");

    render(<Evaluation userId="demo_user" />);
    await screen.findByText("Connected (Online)");

    render(<Chat userId="demo_user" />);
    await screen.findByText("Authenticated session message.");

    const memoryCalls = capturedProtectedCalls.filter((c) =>
      c.target.endsWith("/memories/demo_user")
    );
    const sessionListCalls = capturedProtectedCalls.filter((c) =>
      c.target.endsWith("/sessions/demo_user")
    );
    const sessionDetailCalls = capturedProtectedCalls.filter((c) =>
      c.target.endsWith("/sessions/demo_user/sess_auth_1")
    );
    const documentListCalls = capturedProtectedCalls.filter((c) =>
      c.target.endsWith("/documents")
    );
    const learningHistoryCalls = capturedProtectedCalls.filter((c) =>
      c.target.endsWith("/learning/history")
    );
    const learningGuidanceCalls = capturedProtectedCalls.filter((c) =>
      c.target.endsWith("/learning/guidance")
    );
    const feedbackCalls = capturedProtectedCalls.filter((c) =>
      c.target.includes("/feedback")
    );
    const retrievalEvalCalls = capturedProtectedCalls.filter((c) =>
      c.target.endsWith("/evaluation/retrieval")
    );

    expect(memoryCalls).toHaveLength(4);
    expect(sessionListCalls).toHaveLength(1);
    expect(sessionDetailCalls).toHaveLength(1);
    expect(documentListCalls).toHaveLength(1);
    expect(learningHistoryCalls).toHaveLength(3);
    expect(learningGuidanceCalls).toHaveLength(1);
    expect(feedbackCalls).toHaveLength(1);
    expect(retrievalEvalCalls).toHaveLength(1);

    for (const call of capturedProtectedCalls) {
      expect(call.headers).toEqual({
        Authorization: "Bearer configured-test-token",
      });
    }
  }, 15000);

  it("omits Authorization header in demo mode when no token is configured and renders 401 errors safely", async () => {
    vi.stubEnv("VITE_API_AUTH_TOKEN", "");
    vi.resetModules();

    const [{ default: Memory }, { default: Chat }] = await Promise.all([
      import("./Memory"),
      import("./Chat"),
    ]);

    localStorage.setItem("agent_active_session_id_demo_user", "sess_unauth_1");
    const calls = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
      const target = String(url);
      calls.push({ target, headers: options?.headers });
      return jsonResponse(
        { detail: "Invalid or missing authentication credentials." },
        401
      );
    });

    const { unmount } = render(<Memory userId="demo_user" />);
    expect(
      await screen.findByText("Invalid or missing authentication credentials.")
    ).toBeInTheDocument();
    unmount();

    render(<Chat userId="demo_user" />);
    await waitFor(() => {
      expect(
        calls.some((c) => c.target.endsWith("/sessions/demo_user/sess_unauth_1"))
      ).toBe(true);
    });
    expect(
      await screen.findByText("Invalid or missing authentication credentials.")
    ).toBeInTheDocument();

    for (const call of calls) {
      expect(call.headers).toEqual({});
    }
  });
});
