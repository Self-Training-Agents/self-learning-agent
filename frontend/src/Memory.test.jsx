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

const SAMPLE_DOCUMENTS = [
  {
    document_id: "doc-1",
    filename: "architecture.md",
    source_path: "documents/architecture.md",
    doc_type: "md",
    chunk_count: 5,
    created_at: "2026-12-04T09:30:00Z",
  },
  {
    document_id: "doc-2",
    filename: "team notes v1.pdf",
    source_path: "documents/team notes v1.pdf",
    doc_type: "pdf",
    chunk_count: 1,
    created_at: "2026-12-03T15:15:00Z",
  },
];

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.restoreAllMocks();
});

describe("Memory component", () => {
  it("shows a loading indicator while the initial request is pending and renders loaded memories", async () => {
    let resolveMemories;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
      if (String(url).endsWith("/documents")) {
        return Promise.resolve(jsonResponse({ count: 0, documents: [] }));
      }
      return new Promise((resolve) => {
        resolveMemories = resolve;
      });
    });

    render(<Memory userId="demo_user" />);

    expect(screen.getAllByText("...")).toHaveLength(3);
    expect(
      fetchSpy.mock.calls.some(([u]) => String(u).endsWith("/memories/demo_user"))
    ).toBe(true);

    resolveMemories(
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
    let memoryAttempt = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const target = String(url);
      if (target.endsWith("/documents")) {
        return jsonResponse({ count: 0, documents: [] });
      }
      if (target.endsWith("/memories/demo_user")) {
        memoryAttempt += 1;
        if (memoryAttempt === 1) {
          return jsonResponse({ detail: "Database temporarily locked" }, 503);
        }
        return jsonResponse({
          user_id: "demo_user",
          count: 1,
          memories: [SAMPLE_MEMORIES[0]],
        });
      }
      throw new Error(`Unexpected fetch: ${target}`);
    });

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
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).endsWith("/documents")) {
        return jsonResponse({ count: 0, documents: [] });
      }
      return jsonResponse({
        user_id: "demo_user",
        count: 3,
        memories: SAMPLE_MEMORIES,
      });
    });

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
        const target = String(url);
        if (target.endsWith("/documents")) {
          return jsonResponse({ count: 0, documents: [] });
        }
        if (target.endsWith("/memories/alice")) {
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
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\/memories\/alice$/),
      expect.objectContaining({ headers: expect.any(Object) })
    );
  });

  it("deletes a memory via the DELETE endpoint and updates the displayed list", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, options = {}) => {
        const target = String(url);
        if (target.endsWith("/documents")) {
          return jsonResponse({ count: 0, documents: [] });
        }
        if (target.endsWith("/memories/demo_user/1") && options.method === "DELETE") {
          return jsonResponse({ success: true, user_id: "demo_user", deleted_id: 1 });
        }
        if (target.endsWith("/memories/demo_user")) {
          return jsonResponse({
            user_id: "demo_user",
            count: 2,
            memories: SAMPLE_MEMORIES.slice(0, 2),
          });
        }
        throw new Error(`Unexpected fetch: ${options.method} ${target}`);
      });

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
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\/memories\/demo_user\/1$/),
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("displays a readable error when deletion fails with a FastAPI validation-error array", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options = {}) => {
      const target = String(url);
      if (target.endsWith("/documents")) {
        return jsonResponse({ count: 0, documents: [] });
      }
      if (target.endsWith("/memories/demo_user/1") && options.method === "DELETE") {
        return jsonResponse(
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
        );
      }
      if (target.endsWith("/memories/demo_user")) {
        return jsonResponse({
          user_id: "demo_user",
          count: 1,
          memories: [SAMPLE_MEMORIES[0]],
        });
      }
      throw new Error(`Unexpected fetch: ${options.method} ${target}`);
    });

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
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).endsWith("/documents")) {
        return jsonResponse({ count: 0, documents: [] });
      }
      return jsonResponse({ user_id: "new_user", count: 0, memories: [] });
    });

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

    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).endsWith("/documents")) {
        return jsonResponse({ count: 0, documents: [] });
      }
      return jsonResponse({
        user_id: "demo_user",
        count: 25,
        memories: manyMemories,
      });
    });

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

    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options = {}) => {
      const target = String(url);
      if (target.endsWith("/documents")) {
        return jsonResponse({ count: 0, documents: [] });
      }
      if (target.endsWith("/memories/demo_user/21") && options.method === "DELETE") {
        return jsonResponse({ success: true, user_id: "demo_user", deleted_id: 21 });
      }
      return jsonResponse({ user_id: "demo_user", count: 21, memories: memories21 });
    });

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
    it("renders server-side path form without browser file upload and pairs with indexed document management", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        if (String(url).endsWith("/documents")) {
          return jsonResponse({ count: 0, documents: [] });
        }
        return jsonResponse({ user_id: "demo_user", count: 0, memories: [] });
      });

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
        screen.getByText(/Direct browser file uploads are not enabled/i)
      ).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { name: "Indexed Knowledge Documents" })
      ).toBeInTheDocument();
    });

    it("rejects invalid file extensions and traversal paths client-side without calling POST /ingest", async () => {
      const user = userEvent.setup();
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (url) => {
          if (String(url).endsWith("/documents")) {
            return jsonResponse({ count: 0, documents: [] });
          }
          return jsonResponse({ user_id: "demo_user", count: 0, memories: [] });
        });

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

      const ingestCalls = fetchSpy.mock.calls.filter(([u]) =>
        String(u).endsWith("/ingest")
      );
      expect(ingestCalls).toHaveLength(0);
    });

    it("submits exact { file_path } payload, refreshes indexed documents on success, prevents duplicate submits, and clears cleanly", async () => {
      const user = userEvent.setup();
      let resolveIngest;
      let ingestCalls = 0;
      let documentListCalls = 0;

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((url, options = {}) => {
        const target = String(url);
        if (target.endsWith("/memories/demo_user")) {
          return Promise.resolve(
            jsonResponse({ user_id: "demo_user", count: 0, memories: [] })
          );
        }
        if (target.endsWith("/documents")) {
          documentListCalls += 1;
          if (documentListCalls === 1) {
            return Promise.resolve(jsonResponse({ count: 0, documents: [] }));
          }
          return Promise.resolve(
            jsonResponse({
              count: 1,
              documents: [SAMPLE_DOCUMENTS[0]],
            })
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
      expect(await screen.findByText("architecture.md")).toBeInTheDocument();
      expect(documentListCalls).toBe(2);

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
        if (target.endsWith("/documents")) {
          return Promise.resolve(jsonResponse({ count: 0, documents: [] }));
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

  describe("Indexed Knowledge Documents (RAG)", () => {
    it("shows loading state while GET /documents is pending and renders document metadata and total count on success", async () => {
      let resolveDocs;
      vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
        if (String(url).endsWith("/memories/demo_user")) {
          return Promise.resolve(
            jsonResponse({ user_id: "demo_user", count: 0, memories: [] })
          );
        }
        if (String(url).endsWith("/documents")) {
          return new Promise((resolve) => {
            resolveDocs = resolve;
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      render(<Memory userId="demo_user" />);

      const docSection = screen.getByRole("region", {
        name: "Indexed Knowledge Documents",
      });
      expect(
        within(docSection).getByText("Loading indexed documents...")
      ).toBeInTheDocument();
      expect(within(docSection).getByText("Loading...")).toBeInTheDocument();
      expect(
        within(docSection).getByRole("button", {
          name: "Refresh indexed documents",
        })
      ).toBeDisabled();

      resolveDocs(
        jsonResponse({
          count: 3,
          documents: [
            ...SAMPLE_DOCUMENTS,
            {
              document_id: "doc-3",
              filename: "minimal.txt",
            },
          ],
        })
      );

      expect(
        await within(docSection).findByText("architecture.md")
      ).toBeInTheDocument();
      expect(within(docSection).getByText("3 documents")).toBeInTheDocument();
      expect(within(docSection).getByText("md")).toBeInTheDocument();
      expect(within(docSection).getByText("5 chunks")).toBeInTheDocument();
      expect(within(docSection).getByText("team notes v1.pdf")).toBeInTheDocument();
      expect(within(docSection).getByText("pdf")).toBeInTheDocument();
      expect(within(docSection).getByText("1 chunk")).toBeInTheDocument();
      expect(within(docSection).getByText("minimal.txt")).toBeInTheDocument();
      expect(within(docSection).getAllByText(/Indexed:/i)).toHaveLength(2);
    });

    it("renders the empty state and 0 documents when no documents are indexed", async () => {
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        if (String(url).endsWith("/documents")) {
          return jsonResponse({ count: 0, documents: [] });
        }
        return jsonResponse({ user_id: "demo_user", count: 0, memories: [] });
      });

      render(<Memory userId="demo_user" />);
      const docSection = screen.getByRole("region", {
        name: "Indexed Knowledge Documents",
      });

      expect(
        await within(docSection).findByText("No indexed documents yet")
      ).toBeInTheDocument();
      expect(within(docSection).getByText("0 documents")).toBeInTheDocument();
    });

    it("renders readable API failure on GET /documents and refreshes successfully on Retry and Refresh", async () => {
      const user = userEvent.setup();
      let docAttempt = 0;

      vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        if (String(url).endsWith("/memories/demo_user")) {
          return jsonResponse({ user_id: "demo_user", count: 0, memories: [] });
        }
        if (String(url).endsWith("/documents")) {
          docAttempt += 1;
          if (docAttempt === 1) {
            return jsonResponse({ detail: "Vector index unavailable" }, 500);
          }
          if (docAttempt === 2) {
            return jsonResponse({ count: 1, documents: [SAMPLE_DOCUMENTS[0]] });
          }
          return jsonResponse({ count: 2, documents: SAMPLE_DOCUMENTS });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      render(<Memory userId="demo_user" />);
      const docSection = screen.getByRole("region", {
        name: "Indexed Knowledge Documents",
      });

      const alert = await within(docSection).findByRole("alert");
      expect(alert).toHaveTextContent("Vector index unavailable");

      await user.click(
        within(docSection).getByRole("button", {
          name: "Retry loading indexed documents",
        })
      );

      expect(
        await within(docSection).findByText("architecture.md")
      ).toBeInTheDocument();
      expect(within(docSection).getByText("1 document")).toBeInTheDocument();

      await user.click(
        within(docSection).getByRole("button", {
          name: "Refresh indexed documents",
        })
      );

      expect(
        await within(docSection).findByText("team notes v1.pdf")
      ).toBeInTheDocument();
      expect(within(docSection).getByText("2 documents")).toBeInTheDocument();
    });

    it("handles HTTP 401 unauthorized responses on GET /documents and DELETE /documents/{filename}", async () => {
      const user = userEvent.setup();
      let docAttempt = 0;

      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options = {}) => {
        const target = String(url);
        if (target.endsWith("/memories/demo_user")) {
          return jsonResponse({ user_id: "demo_user", count: 0, memories: [] });
        }
        if (target.endsWith("/documents")) {
          docAttempt += 1;
          if (docAttempt === 1) {
            return jsonResponse(
              { detail: "Invalid or missing authentication credentials." },
              401
            );
          }
          return jsonResponse({ count: 1, documents: [SAMPLE_DOCUMENTS[0]] });
        }
        if (target.includes("/documents/architecture.md") && options.method === "DELETE") {
          return jsonResponse(
            { detail: "Invalid or missing authentication credentials." },
            401
          );
        }
        throw new Error(`Unexpected fetch: ${options.method} ${target}`);
      });

      render(<Memory userId="demo_user" />);
      const docSection = screen.getByRole("region", {
        name: "Indexed Knowledge Documents",
      });

      const loadAlert = await within(docSection).findByRole("alert");
      expect(loadAlert).toHaveTextContent("Unauthorized (401):");
      expect(loadAlert).toHaveTextContent(
        "Invalid or missing authentication credentials."
      );

      await user.click(
        within(docSection).getByRole("button", {
          name: "Retry loading indexed documents",
        })
      );
      await within(docSection).findByText("architecture.md");

      await user.click(
        within(docSection).getByRole("button", {
          name: "Delete document architecture.md",
        })
      );
      const dialog = await screen.findByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", { name: "Delete Document" })
      );

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });

      const deleteAlert = await within(docSection).findByRole("alert");
      expect(deleteAlert).toHaveTextContent("Unauthorized (401):");
      expect(deleteAlert).toHaveTextContent(
        "Invalid or missing authentication credentials."
      );
      expect(
        within(docSection).getByText("architecture.md")
      ).toBeInTheDocument();
    });

    it("cancels confirmation dialog via Cancel button and Escape key without issuing DELETE", async () => {
      const user = userEvent.setup();
      const deleteCalls = [];

      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options = {}) => {
        const target = String(url);
        if (options.method === "DELETE") {
          deleteCalls.push(target);
          return jsonResponse({ success: true });
        }
        if (target.endsWith("/documents")) {
          return jsonResponse({ count: 1, documents: [SAMPLE_DOCUMENTS[0]] });
        }
        return jsonResponse({ user_id: "demo_user", count: 0, memories: [] });
      });

      render(<Memory userId="demo_user" />);
      const docSection = screen.getByRole("region", {
        name: "Indexed Knowledge Documents",
      });
      await within(docSection).findByText("architecture.md");

      // Cancel via Cancel button -> restores focus to Delete button
      const deleteTriggerBtn = within(docSection).getByRole("button", {
        name: "Delete document architecture.md",
      });
      await user.click(deleteTriggerBtn);
      const dialog = await screen.findByRole("dialog");
      expect(dialog).toHaveAttribute("aria-modal", "true");
      expect(dialog).toHaveTextContent("architecture.md");
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();

      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(deleteTriggerBtn).toHaveFocus();

      // Cancel via Escape key -> restores focus to Delete button
      await user.click(deleteTriggerBtn);
      await screen.findByRole("dialog");
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(deleteTriggerBtn).toHaveFocus();

      expect(deleteCalls).toEqual([]);
      expect(
        within(docSection).getByText("architecture.md")
      ).toBeInTheDocument();
    });

    it("deletes document after confirmation, prevents duplicate DELETE requests, attaches auth headers, and refreshes the document list", async () => {
      vi.stubEnv("VITE_API_AUTH_TOKEN", "doc-secret-token");
      vi.resetModules();
      const { default: MemoryWithAuth } = await import("./Memory");

      const user = userEvent.setup();
      let resolveDelete;
      let deleteCount = 0;
      let documentListCount = 0;
      let capturedDeleteCall = null;

      vi.spyOn(globalThis, "fetch").mockImplementation((url, options = {}) => {
        const target = String(url);
        if (target.endsWith("/memories/demo_user")) {
          return Promise.resolve(
            jsonResponse({ user_id: "demo_user", count: 0, memories: [] })
          );
        }
        if (target.endsWith("/documents")) {
          documentListCount += 1;
          if (documentListCount === 1) {
            return Promise.resolve(
              jsonResponse({ count: 2, documents: SAMPLE_DOCUMENTS })
            );
          }
          return Promise.resolve(
            jsonResponse({ count: 1, documents: [SAMPLE_DOCUMENTS[0]] })
          );
        }
        if (
          target.endsWith("/documents/team%20notes%20v1.pdf") &&
          options.method === "DELETE"
        ) {
          deleteCount += 1;
          capturedDeleteCall = { target, headers: options.headers };
          return new Promise((resolve) => {
            resolveDelete = resolve;
          });
        }
        throw new Error(`Unexpected fetch: ${options.method} ${target}`);
      });

      render(<MemoryWithAuth userId="demo_user" />);
      const docSection = screen.getByRole("region", {
        name: "Indexed Knowledge Documents",
      });
      await within(docSection).findByText("team notes v1.pdf");

      await user.click(
        within(docSection).getByRole("button", {
          name: "Delete document team notes v1.pdf",
        })
      );

      const dialog = await screen.findByRole("dialog");
      const confirmBtn = within(dialog).getByRole("button", {
        name: "Delete Document",
      });

      await user.click(confirmBtn);
      await user.click(confirmBtn);

      expect(deleteCount).toBe(1);
      expect(confirmBtn).toBeDisabled();
      expect(confirmBtn).toHaveTextContent("Deleting...");
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
      expect(capturedDeleteCall.headers).toEqual({
        Authorization: "Bearer doc-secret-token",
      });

      resolveDelete(
        jsonResponse({ success: true, filename: "team notes v1.pdf" })
      );

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });

      expect(
        await within(docSection).findByRole("status")
      ).toHaveTextContent('Removed "team notes v1.pdf" from indexed documents.');
      await waitFor(() => {
        expect(documentListCount).toBe(2);
      });
      expect(
        within(docSection).queryByText("team notes v1.pdf")
      ).not.toBeInTheDocument();
      expect(
        within(docSection).getByText("architecture.md")
      ).toBeInTheDocument();
      expect(within(docSection).getByText("1 document")).toBeInTheDocument();
    });

    it("handles HTTP 404 and server failure during deletion without removing the document locally", async () => {
      const user = userEvent.setup();
      let deleteAttempt = 0;

      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options = {}) => {
        const target = String(url);
        if (target.endsWith("/memories/demo_user")) {
          return jsonResponse({ user_id: "demo_user", count: 0, memories: [] });
        }
        if (target.endsWith("/documents")) {
          return jsonResponse({ count: 1, documents: [SAMPLE_DOCUMENTS[0]] });
        }
        if (target.endsWith("/documents/architecture.md") && options.method === "DELETE") {
          deleteAttempt += 1;
          if (deleteAttempt === 1) {
            return jsonResponse({ detail: "Document not found." }, 404);
          }
          return jsonResponse({ detail: "SQLite constraint error" }, 500);
        }
        throw new Error(`Unexpected fetch: ${options.method} ${target}`);
      });

      render(<Memory userId="demo_user" />);
      const docSection = screen.getByRole("region", {
        name: "Indexed Knowledge Documents",
      });
      await within(docSection).findByText("architecture.md");

      // 404 failure
      await user.click(
        within(docSection).getByRole("button", {
          name: "Delete document architecture.md",
        })
      );
      let dialog = await screen.findByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", { name: "Delete Document" })
      );

      let alert = await within(docSection).findByRole("alert");
      expect(alert).toHaveTextContent("Document not found (404): Document not found.");
      expect(
        within(docSection).getByText("architecture.md")
      ).toBeInTheDocument();

      // Dismiss and retry -> 500 error
      await user.click(
        within(docSection).getByRole("button", {
          name: "Dismiss document delete error",
        })
      );
      await user.click(
        within(docSection).getByRole("button", {
          name: "Delete document architecture.md",
        })
      );
      dialog = await screen.findByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", { name: "Delete Document" })
      );

      alert = await within(docSection).findByRole("alert");
      expect(alert).toHaveTextContent("SQLite constraint error");
      expect(
        within(docSection).getByText("architecture.md")
      ).toBeInTheDocument();
    });

    it("moves focus cleanly to the surviving documents heading after confirmed deletion instead of falling back to document.body", async () => {
      const user = userEvent.setup();

      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options = {}) => {
        const target = String(url);
        if (target.endsWith("/memories/demo_user")) {
          return jsonResponse({ user_id: "demo_user", count: 0, memories: [] });
        }
        if (target.endsWith("/documents")) {
          return jsonResponse({ count: 1, documents: [SAMPLE_DOCUMENTS[0]] });
        }
        if (
          target.endsWith("/documents/architecture.md") &&
          options.method === "DELETE"
        ) {
          return jsonResponse({ success: true, filename: "architecture.md" });
        }
        throw new Error(`Unexpected fetch: ${options.method} ${target}`);
      });

      render(<Memory userId="demo_user" />);
      const docSection = screen.getByRole("region", {
        name: "Indexed Knowledge Documents",
      });
      await within(docSection).findByText("architecture.md");

      await user.click(
        within(docSection).getByRole("button", {
          name: "Delete document architecture.md",
        })
      );
      const dialog = await screen.findByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", { name: "Delete Document" })
      );

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });

      const heading = within(docSection).getByRole("heading", {
        name: "Indexed Knowledge Documents",
      });
      expect(heading).toHaveFocus();
      expect(document.activeElement).not.toBe(document.body);
    });

    it("keeps existing documents visible without skeleton flicker while refreshing after manual Refresh, POST /ingest, and DELETE", async () => {
      const user = userEvent.setup();
      let documentListAttempt = 0;
      let resolveManualRefresh;
      let resolvePostIngestRefresh;
      let resolvePostDeleteRefresh;

      vi.spyOn(globalThis, "fetch").mockImplementation((url, options = {}) => {
        const target = String(url);
        if (target.endsWith("/memories/demo_user")) {
          return Promise.resolve(
            jsonResponse({ user_id: "demo_user", count: 0, memories: [] })
          );
        }
        if (target.endsWith("/documents")) {
          documentListAttempt += 1;
          if (documentListAttempt === 1) {
            return Promise.resolve(
              jsonResponse({ count: 1, documents: [SAMPLE_DOCUMENTS[0]] })
            );
          }
          if (documentListAttempt === 2) {
            return new Promise((resolve) => {
              resolveManualRefresh = resolve;
            });
          }
          if (documentListAttempt === 3) {
            return new Promise((resolve) => {
              resolvePostIngestRefresh = resolve;
            });
          }
          return new Promise((resolve) => {
            resolvePostDeleteRefresh = resolve;
          });
        }
        if (target.endsWith("/ingest") && options.method === "POST") {
          return Promise.resolve(
            jsonResponse({
              success: true,
              message: "Document ingested successfully.",
            })
          );
        }
        if (
          target.endsWith("/documents/architecture.md") &&
          options.method === "DELETE"
        ) {
          return Promise.resolve(
            jsonResponse({ success: true, filename: "architecture.md" })
          );
        }
        throw new Error(`Unexpected fetch: ${options.method} ${target}`);
      });

      render(<Memory userId="demo_user" />);
      const docSection = screen.getByRole("region", {
        name: "Indexed Knowledge Documents",
      });
      await within(docSection).findByText("architecture.md");

      // 1. Manual Refresh keeps existing document visible and shows subtle Refreshing... indicator
      const refreshBtn = within(docSection).getByRole("button", {
        name: "Refresh indexed documents",
      });
      await user.click(refreshBtn);

      expect(within(docSection).getByText("architecture.md")).toBeInTheDocument();
      expect(
        within(docSection).queryByText("Loading indexed documents...")
      ).not.toBeInTheDocument();
      expect(within(docSection).getByText("Refreshing...")).toBeInTheDocument();
      expect(refreshBtn).toBeDisabled();

      resolveManualRefresh(
        jsonResponse({ count: 1, documents: [SAMPLE_DOCUMENTS[0]] })
      );
      await waitFor(() => {
        expect(
          within(docSection).queryByText("Refreshing...")
        ).not.toBeInTheDocument();
      });

      // 2. Post-ingest refresh keeps existing document visible without skeleton flicker
      await user.type(
        screen.getByLabelText("Server-Side Document Path"),
        "documents/team notes v1.pdf"
      );
      await user.click(screen.getByRole("button", { name: "Ingest Document" }));

      expect(await within(docSection).findByText("Refreshing...")).toBeInTheDocument();
      expect(within(docSection).getByText("architecture.md")).toBeInTheDocument();
      expect(
        within(docSection).queryByText("Loading indexed documents...")
      ).not.toBeInTheDocument();

      resolvePostIngestRefresh(
        jsonResponse({ count: 2, documents: SAMPLE_DOCUMENTS })
      );
      expect(
        await within(docSection).findByText("team notes v1.pdf")
      ).toBeInTheDocument();
      expect(
        within(docSection).queryByText("Refreshing...")
      ).not.toBeInTheDocument();

      // 3. Post-delete refresh keeps remaining document visible without skeleton flicker
      await user.click(
        within(docSection).getByRole("button", {
          name: "Delete document architecture.md",
        })
      );
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "Delete Document",
        })
      );

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
      expect(within(docSection).getByText("team notes v1.pdf")).toBeInTheDocument();
      expect(
        within(docSection).queryByText("architecture.md")
      ).not.toBeInTheDocument();
      expect(
        within(docSection).queryByText("Loading indexed documents...")
      ).not.toBeInTheDocument();
      expect(within(docSection).getByText("Refreshing...")).toBeInTheDocument();

      resolvePostDeleteRefresh(
        jsonResponse({ count: 1, documents: [SAMPLE_DOCUMENTS[1]] })
      );
      await waitFor(() => {
        expect(
          within(docSection).queryByText("Refreshing...")
        ).not.toBeInTheDocument();
      });
      expect(within(docSection).getByText("1 document")).toBeInTheDocument();
    });
  });
});
