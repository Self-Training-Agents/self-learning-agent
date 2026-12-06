import { expect, test } from "@playwright/test";

function fulfillJson(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function setupIngestSandbox(page, onIngest) {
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

    if (pathname === "/ingest" && method === "POST" && onIngest) {
      await onIngest({ route, request });
      return;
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

test.describe("Step 4J — Knowledge Document Ingestion (RAG) UI", () => {
  test("validates path client-side, submits mocked POST /ingest with loading lock, and handles errors and success", async ({
    page,
  }) => {
    const ingestPayloads = [];
    let attempt = 0;
    let releaseSecondAttempt;

    const sandbox = await setupIngestSandbox(page, async ({ route, request }) => {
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
});
