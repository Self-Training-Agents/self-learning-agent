import { expect, test } from "@playwright/test";

function fulfillJson(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function setupIngestSandbox(page, handlers = {}) {
  const unmockedMutations = [];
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

    if (pathname === "/ingest" && method === "POST" && handlers.onIngest) {
      await handlers.onIngest({ route, request });
      return;
    }

    if (
      (pathname === "/documents" || pathname.startsWith("/documents/")) &&
      handlers.onDocuments
    ) {
      const handled = await handlers.onDocuments({
        route,
        request,
        method,
        pathname,
      });
      if (handled) return;
    }

    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      unmockedMutations.push(`${method} ${pathname}`);
      await route.abort("failed");
      return;
    }

    if (pathname === "/health") {
      return fulfillJson(route, {
        status: "healthy",
        database: "connected",
        gemini_configured: true,
      });
    }
    if (pathname.startsWith("/memories/")) {
      return fulfillJson(route, {
        user_id: "demo_user",
        count: 0,
        memories: [],
      });
    }
    if (pathname === "/documents") {
      return fulfillJson(route, { count: 0, documents: [] });
    }

    return fulfillJson(route, {});
  });

  return {
    assertNoErrors({ allowConsoleErrors = false } = {}) {
      expect(unmockedMutations).toEqual([]);
      expect(pageErrors).toEqual([]);
      if (!allowConsoleErrors) {
        expect(consoleErrors).toEqual([]);
      }
    },
  };
}

test.describe("Step 4J — Knowledge Document Ingestion & Management (RAG) UI", () => {
  test("validates path client-side, submits mocked POST /ingest with loading lock, and handles errors and success", async ({
    page,
  }) => {
    const ingestPayloads = [];
    let attempt = 0;
    let releaseSecondAttempt;

    const sandbox = await setupIngestSandbox(page, {
      onIngest: async ({ route, request }) => {
        attempt += 1;
        ingestPayloads.push(request.postDataJSON());
        if (attempt === 1) {
          await fulfillJson(
            route,
            { detail: "File not found: docs/missing.md" },
            404
          );
          return;
        }
        await new Promise((resolve) => {
          releaseSecondAttempt = resolve;
        });
        await fulfillJson(route, {
          success: true,
          message: "Document ingested successfully.",
        });
      },
    });

    await page.goto("/memory");
    await expect(
      page.getByRole("heading", { name: "Knowledge Document Ingestion (RAG)" })
    ).toBeVisible();
    await expect(page.getByText("Server-Side Path Only")).toBeVisible();

    const pathInput = page.getByLabel("Server-Side Document Path");
    const submitBtn = page.getByRole("button", {
      name: /Ingest Document|Ingesting\.\.\./,
    });

    // Invalid extension is rejected without hitting backend
    await pathInput.fill("docs/photo.jpg");
    await submitBtn.click();
    await expect(
      page.getByText(/Unsupported file format '\.jpg'/i)
    ).toBeVisible();
    expect(ingestPayloads).toEqual([]);

    // 404 error from mocked /ingest displays readable alert
    await pathInput.fill("docs/missing.md");
    await submitBtn.click();
    await expect(
      page.getByText("File not found: docs/missing.md")
    ).toBeVisible();

    // Valid path -> loading lock -> mocked success
    await pathInput.fill("documents/guide.pdf");
    await submitBtn.click();
    await expect(submitBtn).toBeDisabled();
    await expect(submitBtn).toHaveText("Ingesting...");

    releaseSecondAttempt();
    await expect(
      page.getByText("Document ingested successfully.")
    ).toBeVisible();
    expect(ingestPayloads).toEqual([
      { file_path: "docs/missing.md" },
      { file_path: "documents/guide.pdf" },
    ]);

    sandbox.assertNoErrors({ allowConsoleErrors: true });
  });

  test("lists indexed documents, supports refresh and cancel confirmation, handles 404, and refreshes after mocked deletion", async ({
    page,
  }) => {
    let documents = [
      {
        document_id: "doc-e2e-1",
        filename: "architecture.md",
        source_path: "documents/architecture.md",
        doc_type: "md",
        chunk_count: 4,
        created_at: "2026-12-05T10:00:00Z",
      },
      {
        document_id: "doc-e2e-2",
        filename: "guide.pdf",
        source_path: "documents/guide.pdf",
        doc_type: "pdf",
        chunk_count: 2,
        created_at: "2026-12-04T08:00:00Z",
      },
    ];
    let deleteAttempt = 0;
    let documentGets = 0;

    const sandbox = await setupIngestSandbox(page, {
      onDocuments: async ({ route, method, pathname }) => {
        if (pathname === "/documents" && method === "GET") {
          documentGets += 1;
          await fulfillJson(route, {
            count: documents.length,
            documents,
          });
          return true;
        }
        if (pathname.startsWith("/documents/") && method === "DELETE") {
          deleteAttempt += 1;
          const name = decodeURIComponent(pathname.slice("/documents/".length));
          if (deleteAttempt === 1) {
            await fulfillJson(route, { detail: "Document not found." }, 404);
            return true;
          }
          documents = documents.filter((d) => d.filename !== name);
          await fulfillJson(route, { success: true, filename: name });
          return true;
        }
        return false;
      },
    });

    await page.goto("/memory");
    const docSection = page.getByRole("region", {
      name: "Indexed Knowledge Documents",
    });
    await expect(docSection.getByText("2 documents")).toBeVisible();
    await expect(docSection.getByText("architecture.md")).toBeVisible();
    await expect(docSection.getByText("4 chunks")).toBeVisible();
    await expect(docSection.getByText("guide.pdf")).toBeVisible();

    // Cancel confirmation keeps both documents intact
    await docSection
      .getByRole("button", { name: "Delete document guide.pdf" })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("guide.pdf");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(docSection.getByText("guide.pdf")).toBeVisible();

    // Failed 404 deletion keeps document intact and renders alert
    await docSection
      .getByRole("button", { name: "Delete document guide.pdf" })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Delete Document" })
      .click();
    await expect(docSection.getByRole("alert")).toContainText(
      "Document not found (404): Document not found."
    );
    await expect(docSection.getByText("guide.pdf")).toBeVisible();

    // Confirmed deletion succeeds and refreshes list from GET /documents
    const getsBeforeDelete = documentGets;
    await docSection
      .getByRole("button", { name: "Delete document guide.pdf" })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Delete Document" })
      .click();

    await expect(
      docSection.getByText('Removed "guide.pdf" from indexed documents.')
    ).toBeVisible();
    await expect(
      docSection.getByText("guide.pdf", { exact: true })
    ).toBeHidden();
    await expect(docSection.getByText("1 document")).toBeVisible();
    await expect(
      docSection.getByText("architecture.md", { exact: true })
    ).toBeVisible();
    await expect.poll(() => documentGets).toBeGreaterThan(getsBeforeDelete);

    // Manual Refresh works cleanly
    const getsBeforeManualRefresh = documentGets;
    await docSection
      .getByRole("button", { name: "Refresh indexed documents" })
      .click();
    await expect
      .poll(() => documentGets)
      .toBeGreaterThan(getsBeforeManualRefresh);

    sandbox.assertNoErrors({ allowConsoleErrors: true });
  });
});
