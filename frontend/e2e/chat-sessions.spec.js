import { expect, test } from "@playwright/test";

function fulfillJson(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function setupSessionSandbox(page, { sessionsByUser, messagesBySession }) {
  const unmockedMutations = [];
  const deletedSessions = [];
  const pageErrors = [];
  const consoleErrors = [];

  page.on("pageerror", (err) => {
    pageErrors.push(err.message || String(err));
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });

  await page.route("http://127.0.0.1:8000/**", async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const pathname = url.pathname;

    if (method === "GET" && pathname === "/health") {
      return fulfillJson(route, {
        status: "healthy",
        database: "connected",
        gemini_configured: false,
      });
    }
    if (method === "GET" && pathname.startsWith("/memories/")) {
      return fulfillJson(route, { user_id: "demo_user", count: 0, memories: [] });
    }
    if (method === "GET" && pathname === "/learning/history") {
      return fulfillJson(route, {
        metrics: {},
        active_guidance: [],
        proposals: [],
      });
    }
    if (method === "GET" && pathname === "/learning/guidance") {
      return fulfillJson(route, { total: 0, active_count: 0, guidance: [] });
    }
    if (method === "GET" && pathname === "/feedback") {
      return fulfillJson(route, { total: 0, stats: {}, feedback: [] });
    }

    const sessionListMatch = pathname.match(/^\/sessions\/([^/]+)$/);
    if (method === "GET" && sessionListMatch) {
      const uid = decodeURIComponent(sessionListMatch[1]);
      const list = sessionsByUser[uid] || [];
      return fulfillJson(route, {
        user_id: uid,
        count: list.length,
        sessions: list,
      });
    }

    const sessionItemMatch = pathname.match(/^\/sessions\/([^/]+)\/([^/]+)$/);
    if (method === "GET" && sessionItemMatch) {
      const uid = decodeURIComponent(sessionItemMatch[1]);
      const sid = decodeURIComponent(sessionItemMatch[2]);
      const msgs = messagesBySession[`${uid}:${sid}`] || [];
      return fulfillJson(route, {
        user_id: uid,
        session_id: sid,
        count: msgs.length,
        messages: msgs,
      });
    }

    if (method === "DELETE" && sessionItemMatch) {
      const uid = decodeURIComponent(sessionItemMatch[1]);
      const sid = decodeURIComponent(sessionItemMatch[2]);
      deletedSessions.push(`${uid}:${sid}`);
      if (sessionsByUser[uid]) {
        sessionsByUser[uid] = sessionsByUser[uid].filter(
          (s) => s.session_id !== sid
        );
      }
      return fulfillJson(route, {
        success: true,
        user_id: uid,
        session_id: sid,
      });
    }

    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      unmockedMutations.push(`${method} ${pathname}`);
      await route.abort("failed");
      return;
    }

    return fulfillJson(route, {});
  });

  return {
    deletedSessions,
    assertNoErrors() {
      expect(unmockedMutations).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    },
  };
}

test.describe("Step 4I — Chat Session Browser and Session Management", () => {
  test("lists sessions, switches to a prior session with draft warning, starts New Chat, and deletes a session via mocked API", async ({
    page,
  }) => {
    const sessionsByUser = {
      demo_user: [
        {
          session_id: "sess_alpha",
          user_id: "demo_user",
          message_count: 2,
          updated_at: "2026-12-06T12:00:00Z",
        },
        {
          session_id: "sess_beta",
          user_id: "demo_user",
          message_count: 2,
          updated_at: "2026-12-05T11:00:00Z",
        },
        {
          session_id: "sess_future_meta",
          user_id: "demo_user",
          message_count: 2,
          updated_at: "2026-12-04T11:00:00Z",
        },
      ],
    };
    const messagesBySession = {
      "demo_user:sess_alpha": [
        { role: "user", content: "Alpha hello" },
        { role: "assistant", content: "Alpha reply from history" },
      ],
      "demo_user:sess_beta": [
        { role: "user", content: "Beta hello" },
        { role: "assistant", content: "Beta hydrated reply" },
      ],
      "demo_user:sess_future_meta": [
        { role: "user", content: "Question with saved history metadata" },
        {
          role: "assistant",
          content: "Restored reply with saved RAG metadata.",
          memories_used: ["Saved memory preference."],
          rag_chunks_used: [
            "[frontend_rag_verification_test.txt] Saved RAG chunk excerpt.",
          ],
          applied_guidance: [],
          memory_extracted: null,
        },
      ],
    };

    const sandbox = await setupSessionSandbox(page, {
      sessionsByUser,
      messagesBySession,
    });

    await page.addInitScript(() => {
      localStorage.setItem("agent_active_session_id_demo_user", "sess_alpha");
    });

    await page.goto("/chat");
    await expect(page.getByText("Alpha reply from history")).toBeVisible();
    await expect(
      page.getByText(
        "Restored from session history — retrieval metadata is not saved across reloads."
      )
    ).toBeVisible();
    const alphaUserCard = page.locator("div.bg-slate-800", {
      hasText: "Alpha hello",
    });
    await expect(alphaUserCard).not.toContainText(
      "Restored from session history — retrieval metadata is not saved across reloads."
    );
    await expect(
      page.getByRole("button", { name: /Details|Hide details/i })
    ).toHaveCount(0);
    await expect(
      page.getByText(/0 (memory|memories|RAG|learned)/i)
    ).toHaveCount(0);

    await page
      .getByRole("button", { name: "Toggle conversation sessions" })
      .click();

    await expect(page.getByTestId("session-item-sess_alpha")).toContainText(
      "Active"
    );
    await expect(page.getByTestId("session-item-sess_beta")).toContainText(
      "2 messages"
    );

    // Draft warning before switching to sess_beta
    const input = page.getByLabel("Chat message input");
    await input.fill("Unsent draft text");
    await page.getByRole("button", { name: "Select session sess_beta" }).click();

    await expect(page.getByText("Discard Unsent Draft?")).toBeVisible();
    await page.getByRole("button", { name: "Keep Draft" }).click();
    await expect(input).toHaveValue("Unsent draft text");
    await expect(page.getByText("Alpha reply from history")).toBeVisible();

    // Confirm switching to sess_beta
    await page.getByRole("button", { name: "Select session sess_beta" }).click();
    await page.getByRole("button", { name: "Discard Draft & Switch" }).click();
    await expect(page.getByText("Beta hydrated reply")).toBeVisible();
    await expect(
      page.getByText(
        "Restored from session history — retrieval metadata is not saved across reloads."
      )
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Details|Hide details/i })
    ).toHaveCount(0);

    // Switch to sess_future_meta -> future-compatible saved metadata renders pills cleanly without unavailable notice
    await page
      .getByRole("button", { name: "Select session sess_future_meta" })
      .click();
    await expect(
      page.getByText("Restored reply with saved RAG metadata.")
    ).toBeVisible();
    await expect(
      page.getByText(
        "Restored from session history — retrieval metadata is not saved across reloads."
      )
    ).toHaveCount(0);
    await expect(page.getByText("1 memory retrieved")).toBeVisible();
    await expect(page.getByText("1 RAG chunk retrieved")).toBeVisible();
    await page.getByRole("button", { name: "Details" }).click();
    await expect(
      page.getByText(/\[frontend_rag_verification_test\.txt\]/i)
    ).toBeVisible();

    // Delete sess_alpha (inactive) via confirmation modal
    await page
      .getByRole("button", { name: "Delete session sess_alpha" })
      .click();
    await expect(page.getByText("Delete Conversation Session?")).toBeVisible();
    await page.getByRole("button", { name: "Delete Session" }).click();

    await expect(page.getByTestId("session-item-sess_alpha")).toHaveCount(0);
    expect(sandbox.deletedSessions).toEqual(["demo_user:sess_alpha"]);

    // New Chat rotates active session cleanly
    await page.getByRole("button", { name: "Start new chat session" }).click();
    await expect(
      page.getByText("Start a conversation with your agent...")
    ).toBeVisible();

    sandbox.assertNoErrors();
  });
});
