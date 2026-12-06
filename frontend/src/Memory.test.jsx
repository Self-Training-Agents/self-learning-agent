import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Memory from "./Memory";

const SAMPLE_MEMORIES = [
  {
    id: 1,
    content: "User prefers Java for competitive programming.",
    type: "preference",
    scope: "competitive programming",
    source: "I use Java on Codeforces.",
    importance: 0.9,
    confidence: 0.95,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-02T10:00:00Z",
    last_used_at: "2026-12-03T12:00:00Z",
  },
  {
    id: 2,
    content: "User is learning Rust for systems engineering.",
    type: "goal",
    scope: "systems",
    source: "Want to build a CLI in Rust.",
    importance: 0.8,
    confidence: 0.85,
    created_at: "2026-12-01T11:00:00Z",
    updated_at: "2026-12-01T11:00:00Z",
    last_used_at: null,
  },
  {
    id: 3,
    content: "User enjoys playing weekend cricket.",
    type: "interest",
    scope: "hobbies",
    importance: 0.6,
    confidence: 0.7,
    created_at: "2026-11-01T08:00:00Z",
    updated_at: "2026-11-01T08:00:00Z",
    last_used_at: null,
  },
];

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Memory component", () => {
  it("shows a loading indicator while the initial request is pending and renders loaded memories", async () => {
    let resolveFetch;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        })
    );

    render(<Memory userId="demo_user" />);

    expect(screen.getAllByText("...")).toHaveLength(3);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toMatch(/\/memories\/demo_user$/);

    resolveFetch(
      jsonResponse({ user_id: "demo_user", count: 3, memories: SAMPLE_MEMORIES })
    );

    expect(
      await screen.findByText("User prefers Java for competitive programming.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("User is learning Rust for systems engineering.")
    ).toBeInTheDocument();
    expect(screen.getByText("Showing 3 of 3")).toBeInTheDocument();
  });

  it("displays a readable error on API failure and retries successfully", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse({ detail: "Database temporarily locked" }, 503)
      )
      .mockResolvedValueOnce(
        jsonResponse({
          user_id: "demo_user",
          count: 1,
          memories: [SAMPLE_MEMORIES[0]],
        })
      );

    render(<Memory userId="demo_user" />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Database temporarily locked");
    expect(
      screen.getByText('Unable to load memories for "demo_user".')
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByText("User prefers Java for competitive programming.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("filters memories by search query and category", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({ user_id: "demo_user", count: 3, memories: SAMPLE_MEMORIES })
    );

    render(<Memory userId="demo_user" />);

    await screen.findByText("User prefers Java for competitive programming.");

    const searchInput = screen.getByLabelText("Search memories");
    await user.type(searchInput, "Rust");

    expect(
      screen.getByText("User is learning Rust for systems engineering.")
    ).toBeInTheDocument();
    expect(
      screen.queryByText("User prefers Java for competitive programming.")
    ).not.toBeInTheDocument();
    expect(screen.getByText("Showing 1 of 3")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear search query" }));
    expect(screen.getByText("Showing 3 of 3")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Preference" }));
    expect(
      screen.getByText("User prefers Java for competitive programming.")
    ).toBeInTheDocument();
    expect(
      screen.queryByText("User is learning Rust for systems engineering.")
    ).not.toBeInTheDocument();
    expect(screen.getByText("Showing 1 of 3")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Goal" }));
    expect(
      screen.getByText("User is learning Rust for systems engineering.")
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Skill" }));
    expect(
      screen.getByText("No memories match your query or selected category.")
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Showing 3 of 3")).toBeInTheDocument();
  });

  it("loads the selected user's memories when switching users", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) => {
        if (String(url).endsWith("/memories/alice")) {
          return jsonResponse({
            user_id: "alice",
            count: 1,
            memories: [
              {
                id: 99,
                content: "Alice prefers TypeScript.",
                type: "preference",
                scope: "coding",
                importance: 0.9,
                created_at: "2026-12-03T10:00:00Z",
                updated_at: "2026-12-03T10:00:00Z",
              },
            ],
          });
        }
        return jsonResponse({
          user_id: "demo_user",
          count: 1,
          memories: [SAMPLE_MEMORIES[0]],
        });
      });

    function Harness() {
      const [uid, setUid] = useState("demo_user");
      return <Memory userId={uid} onUserIdChange={setUid} />;
    }

    render(<Harness />);

    await screen.findByText("User prefers Java for competitive programming.");

    const userInput = screen.getByLabelText("User ID");
    await user.clear(userInput);
    await user.type(userInput, "alice");
    await user.click(screen.getByRole("button", { name: "Switch" }));

    expect(
      await screen.findByText("Alice prefers TypeScript.")
    ).toBeInTheDocument();
    expect(
      screen.queryByText("User prefers Java for competitive programming.")
    ).not.toBeInTheDocument();
    expect(fetchSpy).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/memories\/alice$/),
      expect.objectContaining({ headers: expect.any(Object) })
    );
  });

  it("deletes a memory via the DELETE endpoint and updates the displayed list", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse({ user_id: "demo_user", count: 2, memories: SAMPLE_MEMORIES.slice(0, 2) })
      )
      .mockResolvedValueOnce(
        jsonResponse({ success: true, user_id: "demo_user", deleted_id: 1 })
      );

    render(<Memory userId="demo_user" />);

    const targetCardText = await screen.findByText(
      "User prefers Java for competitive programming."
    );
    const card = targetCardText.closest("div.rounded-xl");
    expect(card).not.toBeNull();

    await user.click(
      within(card).getByRole("button", { name: "Delete memory" })
    );

    await waitFor(() => {
      expect(
        screen.queryByText("User prefers Java for competitive programming.")
      ).not.toBeInTheDocument();
    });

    expect(
      screen.getByText("User is learning Rust for systems engineering.")
    ).toBeInTheDocument();
    expect(screen.getByText("Showing 1 of 1")).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      expect.stringMatching(/\/memories\/demo_user\/1$/),
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("displays a readable error when deletion fails with a FastAPI validation-error array", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse({ user_id: "demo_user", count: 1, memories: [SAMPLE_MEMORIES[0]] })
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            detail: [
              {
                loc: ["path", "memory_id"],
                msg: "Input should be a valid integer",
                type: "int_parsing",
              },
            ],
          },
          422
        )
      );

    render(<Memory userId="demo_user" />);

    await screen.findByText("User prefers Java for competitive programming.");
    await user.click(screen.getByRole("button", { name: "Delete memory" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Input should be a valid integer");
    expect(alert).not.toHaveTextContent("[object Object]");
    expect(
      screen.getByText("User prefers Java for competitive programming.")
    ).toBeInTheDocument();
  });

  it("displays the empty state when a user has no stored memories", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({ user_id: "new_user", count: 0, memories: [] })
    );

    render(<Memory userId="new_user" />);

    expect(
      await screen.findByText('No memories stored yet for "new_user"')
    ).toBeInTheDocument();
    expect(screen.getByText("Showing 0 of 0")).toBeInTheDocument();
  });

  it("paginates 20 memories per page with Next/Previous boundaries and resets page on filter/search", async () => {
    const user = userEvent.setup();
    const manyMemories = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      content: `Paged memory item #${i + 1}`,
      type: i < 22 ? "preference" : "skill",
      scope: i >= 20 ? "target-scope" : "general",
      importance: 0.7,
      confidence: 0.8,
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-01T10:00:00Z",
      last_used_at: null,
    }));

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({ user_id: "demo_user", count: 25, memories: manyMemories })
    );

    render(<Memory userId="demo_user" />);

    expect(await screen.findByText("Paged memory item #1")).toBeInTheDocument();
    expect(screen.getByText("Paged memory item #20")).toBeInTheDocument();
    expect(screen.queryByText("Paged memory item #21")).not.toBeInTheDocument();

    const paginationNav = screen.getByRole("navigation", {
      name: "Memory pagination",
    });
    expect(paginationNav).toHaveTextContent("Page 1 of 2");
    expect(paginationNav).toHaveTextContent("(1–20 of 25)");

    const prevBtn = screen.getByRole("button", { name: "Previous memories page" });
    const nextBtn = screen.getByRole("button", { name: "Next memories page" });
    expect(prevBtn).toBeDisabled();
    expect(nextBtn).toBeEnabled();

    await user.click(nextBtn);
    expect(screen.getByText("Paged memory item #21")).toBeInTheDocument();
    expect(screen.getByText("Paged memory item #25")).toBeInTheDocument();
    expect(screen.queryByText("Paged memory item #1")).not.toBeInTheDocument();
    expect(paginationNav).toHaveTextContent("Page 2 of 2");
    expect(paginationNav).toHaveTextContent("(21–25 of 25)");
    expect(prevBtn).toBeEnabled();
    expect(nextBtn).toBeDisabled();

    await user.click(prevBtn);
    expect(screen.getByText("Paged memory item #1")).toBeInTheDocument();
    expect(paginationNav).toHaveTextContent("Page 1 of 2");

    // Advance to page 2, then filter to Skill -> resets cleanly to page 1
    await user.click(nextBtn);
    expect(paginationNav).toHaveTextContent("Page 2 of 2");
    await user.click(screen.getByRole("button", { name: "Skill" }));
    expect(screen.getByText("Paged memory item #23")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Memory pagination" })).not.toBeInTheDocument();
    expect(screen.getByText("Showing 3 of 25")).toBeInTheDocument();

    // Reset category filter -> stays at page 1, search resets back to page 1 as well
    await user.click(screen.getByRole("button", { name: "All" }));
    await user.click(screen.getByRole("button", { name: "Next memories page" }));
    await user.type(screen.getByLabelText("Search memories"), "target-scope");
    expect(screen.getByText("Paged memory item #21")).toBeInTheDocument();
    expect(screen.getByText("Showing 5 of 25")).toBeInTheDocument();
  });

  it("clamps pagination back to the previous page when deleting the last item on Page 2", async () => {
    const user = userEvent.setup();
    const memories21 = Array.from({ length: 21 }, (_, i) => ({
      id: i + 1,
      content: `Deletable memory #${i + 1}`,
      type: "preference",
      scope: "general",
      importance: 0.5,
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-01T10:00:00Z",
    }));

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse({ user_id: "demo_user", count: 21, memories: memories21 })
      )
      .mockResolvedValueOnce(
        jsonResponse({ success: true, user_id: "demo_user", deleted_id: 21 })
      );

    render(<Memory userId="demo_user" />);

    await screen.findByText("Deletable memory #1");
    await user.click(screen.getByRole("button", { name: "Next memories page" }));
    expect(screen.getByText("Deletable memory #21")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete memory" }));

    await waitFor(() => {
      expect(screen.queryByText("Deletable memory #21")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Deletable memory #20")).toBeInTheDocument();
    expect(screen.getByText("Showing 20 of 20")).toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: "Memory pagination" })
    ).not.toBeInTheDocument();
  });

  describe("Knowledge Document Ingestion (RAG)", () => {
    it("renders server-side path form honestly without fake file upload or fake document listing controls", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        jsonResponse({ user_id: "demo_user", count: 0, memories: [] })
      );

      render(<Memory userId="demo_user" />);
      await screen.findByText(/Knowledge Document Ingestion \(RAG\)/i);

      expect(screen.getByText("Server-Side Path Only")).toBeInTheDocument();
      expect(
        screen.getByLabelText("Server-Side Document Path")
      ).toHaveAttribute("type", "text");
      expect(
        document.querySelector('input[type="file"]')
      ).toBeNull();
      expect(
        screen.getByText(/Browser file uploads and indexed document listing/i)
      ).toBeInTheDocument();
    });

    it("rejects invalid file extensions and traversal paths client-side without calling POST /ingest", async () => {
      const user = userEvent.setup();
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(
          jsonResponse({ user_id: "demo_user", count: 0, memories: [] })
        );

      render(<Memory userId="demo_user" />);
      const pathInput = await screen.findByLabelText("Server-Side Document Path");
      const ingestBtn = screen.getByRole("button", { name: "Ingest Document" });

      // Invalid extension
      await user.type(pathInput, "docs/diagram.png");
      await user.click(ingestBtn);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        /Unsupported file format '\.png'\. Allowed formats: \.txt, \.md, \.docx, \.pdf\./i
      );

      // Unsafe traversal segment
      await user.clear(pathInput);
      await user.type(pathInput, "../secrets.txt");
      await user.click(ingestBtn);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        /Parent directory traversal \('\.\.'\) is not allowed\./i
      );

      // Only the initial GET /memories call occurred
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("submits exact { file_path } payload, prevents duplicate submits while loading, handles success and clear", async () => {
      const user = userEvent.setup();
      let resolveIngest;
      let ingestCalls = 0;

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((url, options = {}) => {
        const target = String(url);
        if (target.endsWith("/memories/demo_user")) {
          return Promise.resolve(
            jsonResponse({ user_id: "demo_user", count: 0, memories: [] })
          );
        }
        if (target.endsWith("/ingest") && options.method === "POST") {
          ingestCalls += 1;
          return new Promise((resolve) => {
            resolveIngest = resolve;
          });
        }
        throw new Error(`Unexpected fetch: ${options.method} ${target}`);
      });

      render(<Memory userId="demo_user" />);
      const pathInput = await screen.findByLabelText("Server-Side Document Path");
      const ingestBtn = screen.getByRole("button", { name: "Ingest Document" });

      await user.type(pathInput, "documents/architecture.md");
      await user.click(ingestBtn);
      await user.click(ingestBtn);

      expect(ingestCalls).toBe(1);
      expect(ingestBtn).toBeDisabled();
      expect(ingestBtn).toHaveTextContent("Ingesting...");

      const ingestCall = fetchSpy.mock.calls.find(([u]) =>
        String(u).endsWith("/ingest")
      );
      expect(ingestCall).toBeDefined();
      expect(JSON.parse(ingestCall[1].body)).toEqual({
        file_path: "documents/architecture.md",
      });

      resolveIngest(
        jsonResponse({
          success: true,
          message: "Document ingested successfully.",
        })
      );

      const statusBox = await screen.findByRole("status");
      expect(statusBox).toHaveTextContent("Document ingested successfully.");
      expect(statusBox).toHaveTextContent("documents/architecture.md");
      expect(pathInput).toHaveValue("");

      // Clear button resets status message cleanly
      await user.click(
        screen.getByRole("button", { name: "Clear document path" })
      );
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });

    it("handles HTTP 200 success:false responses and HTTP 403/404 API errors accurately", async () => {
      const user = userEvent.setup();
      let attempt = 0;

      vi.spyOn(globalThis, "fetch").mockImplementation((url, options = {}) => {
        const target = String(url);
        if (target.endsWith("/memories/demo_user")) {
          return Promise.resolve(
            jsonResponse({ user_id: "demo_user", count: 0, memories: [] })
          );
        }
        if (target.endsWith("/ingest") && options.method === "POST") {
          attempt += 1;
          if (attempt === 1) {
            return Promise.resolve(
              jsonResponse({
                success: false,
                message:
                  "Failed to ingest document. Verify file content and model configuration.",
              })
            );
          }
          if (attempt === 2) {
            return Promise.resolve(
              jsonResponse(
                { detail: "File path is outside the allowed ingestion directory." },
                403
              )
            );
          }
          return Promise.resolve(
            jsonResponse({ detail: "File not found: docs/missing.pdf" }, 404)
          );
        }
        throw new Error(`Unexpected fetch: ${options.method} ${target}`);
      });

      render(<Memory userId="demo_user" />);
      const pathInput = await screen.findByLabelText("Server-Side Document Path");
      const ingestBtn = screen.getByRole("button", { name: "Ingest Document" });

      // 1. Backend returns HTTP 200 with success: false -> rendered as error alert, NOT success
      await user.type(pathInput, "documents/notes.txt");
      await user.click(ingestBtn);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Failed to ingest document. Verify file content and model configuration."
      );
      expect(screen.queryByRole("status")).not.toBeInTheDocument();

      // 2. Backend returns 403
      await user.click(ingestBtn);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "File path is outside the allowed ingestion directory."
      );

      // 3. Backend returns 404
      await user.clear(pathInput);
      await user.type(pathInput, "docs/missing.pdf");
      await user.click(ingestBtn);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "File not found: docs/missing.pdf"
      );
    });
  });
});
