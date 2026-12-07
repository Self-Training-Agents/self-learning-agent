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

  test("verifies synthetic document deletion, Escape/focus restoration, duplicate-DELETE prevention, and failed refresh handling", async ({
    page,
  }) => {
    const initialDocs = [
      {
        document_id: "doc-del-1",
        filename: "frontend_delete_verification_test.txt",
        source_path: "scratch/frontend_delete_verification_test.txt",
        doc_type: "text/plain",
        chunk_count: 3,
        created_at: "2026-12-07T18:00:00Z",
      },
      {
        document_id: "doc-del-2",
        filename: "architecture.md",
        source_path: "documents/architecture.md",
        doc_type: "md",
        chunk_count: 4,
        created_at: "2026-12-05T10:00:00Z",
      },
    ];

    let documents = [...initialDocs];
    let nextGetError = null;
    let deleteArchitectureAttempt = 0;
    let releaseFirstDelete;
    const deleteCalls = [];

    const sandbox = await setupIngestSandbox(page, {
      onDocuments: async ({ route, method, pathname }) => {
        if (pathname === "/documents" && method === "GET") {
          if (nextGetError) {
            const detail = nextGetError;
            nextGetError = null;
            await fulfillJson(route, { detail }, 500);
            return true;
          }
          await fulfillJson(route, {
            count: documents.length,
            documents,
          });
          return true;
        }

        if (pathname.startsWith("/documents/") && method === "DELETE") {
          const name = decodeURIComponent(pathname.slice("/documents/".length));
          deleteCalls.push(pathname);

          if (name === "frontend_delete_verification_test.txt") {
            await new Promise((resolve) => {
              releaseFirstDelete = resolve;
            });
            documents = documents.filter((d) => d.filename !== name);
            await fulfillJson(route, { success: true, filename: name });
            return true;
          }

          if (name === "architecture.md") {
            deleteArchitectureAttempt += 1;
            if (deleteArchitectureAttempt === 1) {
              await fulfillJson(
                route,
                { detail: "Disk read-only error" },
                500
              );
              return true;
            }
            documents = documents.filter((d) => d.filename !== name);
            await fulfillJson(route, { success: true, filename: name });
            return true;
          }
        }
        return false;
      },
    });

    await page.goto("/memory");
    const docSection = page.getByRole("region", {
      name: "Indexed Knowledge Documents",
    });

    await expect(docSection.getByText("2 documents")).toBeVisible();
    await expect(
      docSection.getByText("frontend_delete_verification_test.txt", {
        exact: true,
      })
    ).toBeVisible();
    await expect(docSection.getByText("text/plain")).toBeVisible();
    await expect(docSection.getByText("3 chunks")).toBeVisible();

    // 1. Failed manual Refresh shows explicit error rather than silently succeeding, then Retry recovers
    nextGetError = "Refresh failed: vector store unavailable";
    await docSection
      .getByRole("button", { name: "Refresh indexed documents" })
      .click();
    await expect(docSection.getByRole("alert")).toContainText(
      "Refresh failed: vector store unavailable"
    );
    await docSection
      .getByRole("button", { name: "Retry loading indexed documents" })
      .click();
    await expect(
      docSection.getByText("frontend_delete_verification_test.txt", {
        exact: true,
      })
    ).toBeVisible();

    // 2. Cancel button and Escape close modal without issuing DELETE and restore focus
    const deleteTargetBtn = docSection.getByRole("button", {
      name: "Delete document frontend_delete_verification_test.txt",
    });
    await deleteTargetBtn.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("frontend_delete_verification_test.txt");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(deleteTargetBtn).toBeFocused();

    await deleteTargetBtn.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(deleteTargetBtn).toBeFocused();
    expect(deleteCalls).toEqual([]);

    // 3. Confirm delete -> disabled Deleting... state blocks duplicate clicks -> refreshed list + heading focus
    await deleteTargetBtn.click();
    const confirmBtn = dialog.getByRole("button", {
      name: /Delete Document|Deleting\.\.\./,
    });
    await confirmBtn.click();
    await expect(confirmBtn).toBeDisabled();
    await expect(confirmBtn).toHaveText("Deleting...");
    await confirmBtn.click({ force: true });

    expect(deleteCalls).toEqual([
      "/documents/frontend_delete_verification_test.txt",
    ]);

    releaseFirstDelete();
    await expect(dialog).toBeHidden();
    await expect(
      docSection.getByText(
        'Removed "frontend_delete_verification_test.txt" from indexed documents.'
      )
    ).toBeVisible();
    await expect(
      docSection.getByText("frontend_delete_verification_test.txt", {
        exact: true,
      })
    ).toBeHidden();
    await expect(docSection.getByText("1 document")).toBeVisible();

    // Focus moves cleanly to surviving heading rather than falling back to document.body
    await expect(
      docSection.getByRole("heading", { name: "Indexed Knowledge Documents" })
    ).toBeFocused();

    // 4. Failed DELETE renders meaningful error; post-delete GET failure surfaces error cleanly
    const deleteArchBtn = docSection.getByRole("button", {
      name: "Delete document architecture.md",
    });
    await deleteArchBtn.click();
    await dialog.getByRole("button", { name: "Delete Document" }).click();
    await expect(docSection.getByRole("alert")).toContainText(
      "Disk read-only error"
    );
    await expect(
      docSection.getByText("architecture.md", { exact: true })
    ).toBeVisible();

    nextGetError = "Post-delete reload failed";
    await deleteArchBtn.click();
    await dialog.getByRole("button", { name: "Delete Document" }).click();
    await expect(docSection.getByRole("alert")).toContainText(
      "Post-delete reload failed"
    );

    sandbox.assertNoErrors({ allowConsoleErrors: true });
  });
});
