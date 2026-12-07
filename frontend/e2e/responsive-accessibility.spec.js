import { expect, test } from "@playwright/test";

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "laptop", width: 1366, height: 768 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "mobile", width: 390, height: 844 },
  { name: "small_mobile", width: 360, height: 800 },
];

const MOCK_MEMORIES = [
  {
    id: 1,
    content: "User prefers Java for competitive programming and algorithmic interviews.",
    type: "preference",
    scope: "competitive programming",
    source: "I use Java on Codeforces and AtCoder.",
    importance: 0.9,
    confidence: 0.95,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-02T11:00:00Z",
    last_used_at: "2026-12-03T12:00:00Z",
  },
  {
    id: 2,
    content: "User is building FastAPI microservices with SQLite persistence.",
    type: "skill",
    scope: "backend",
    source: "Working on a local FastAPI service.",
    importance: 0.85,
    confidence: 0.88,
    created_at: "2026-12-01T09:00:00Z",
    updated_at: "2026-12-01T09:00:00Z",
    last_used_at: null,
  },
];

const MOCK_HISTORY = {
  statistics: {
    total_interactions: 18,
    total_feedback: 3,
    positive_feedback: 7,
    negative_feedback: 2,
    neutral_feedback: 0,
    total_proposals: 2,
    accepted_proposals: 1,
    rejected_proposals: 1,
    inconclusive_proposals: 0,
    active_rules_count: 1,
    acceptance_rate: 50,
    before_learning_avg_score: 72,
    after_learning_avg_score: 88,
    behavioral_consistency: 95,
    improvement_retention_rate: 100,
    repeated_mistake_frequency: { preference_conflict: 2 },
  },
  active_guidance: [
    "Always check competitive programming preferences for contest queries.",
  ],
  rejected_rules: [],
  proposals: [
    {
      proposal_id: "prop-a11y-1",
      timestamp: "2026-12-02T12:00:00Z",
      target_weakness: "Contest language mismatch",
      failure_category: "preference_conflict",
      proposed_rule:
        "Always check competitive programming preferences for contest queries.",
      rationale: "Improves contest adherence.",
      status: "accepted",
      rejection_reason: null,
      feedback_ids: ["fb-a11y-1"],
      validation_results: {
        baseline_score: 72,
        candidate_score: 88,
        improvement: 16,
        passed_cases: 9,
        total_cases: 10,
        regressions: [],
      },
    },
    {
      proposal_id: "prop-a11y-2",
      timestamp: "2026-12-01T12:00:00Z",
      target_weakness: "Overly verbose replies",
      failure_category: "verbosity",
      proposed_rule: "Limit every answer to one sentence.",
      rationale: "Rejected due to regressions.",
      status: "rejected",
      rejection_reason: "Caused regression on multi-step tutorials.",
      feedback_ids: ["fb-a11y-2"],
      validation_results: {
        baseline_score: 80,
        candidate_score: 65,
        improvement: -15,
        passed_cases: 6,
        total_cases: 10,
        regressions: ["case_02"],
      },
    },
  ],
};

const MOCK_GUIDANCE = {
  total: 2,
  active_count: 1,
  guidance: [
    {
      rule_id: 1,
      proposal_id: "prop-a11y-1",
      rule_text:
        "Always check competitive programming preferences for contest queries.",
      failure_category: "preference_conflict",
      is_active: true,
      created_at: "2026-12-02T12:00:00Z",
    },
    {
      rule_id: 2,
      proposal_id: "prop-a11y-2",
      rule_text: "Do not leak unrelated personal hobbies into factual answers.",
      failure_category: "irrelevant_memory_leakage",
      is_active: false,
      created_at: "2026-12-03T12:00:00Z",
    },
  ],
};

const MOCK_FEEDBACK = {
  total: 1,
  stats: { total_feedback: 1 },
  feedback: [
    {
      feedback_id: "fb-a11y-1",
      rating: "negative",
      failure_category: "preference_conflict",
      user_id: "demo_user",
      query: "Solve a Codeforces problem",
      comment: "Prefer Java for competitive programming.",
      timestamp: "2026-12-02T11:30:00Z",
    },
  ],
};

const MOCK_RETRIEVAL = {
  metrics: {
    baseline_success_rate: 53.33,
    contextual_success_rate: 100.0,
    baseline_ir: {
      k: 3,
      precision_at_k: 0.412,
      recall_at_k: 0.533,
      mrr: 0.556,
      hit_rate: 0.533,
    },
    contextual_ir: {
      k: 3,
      precision_at_k: 0.933,
      recall_at_k: 1.0,
      mrr: 1.0,
      hit_rate: 1.0,
    },
  },
  results: [],
};

const MOCK_HELD_OUT = {
  total_cases: 60,
  mode: "deterministic_rubric",
  active_guidance_count: 1,
  regression_rate: 5.0,
  baseline_score: 75.4,
  after_learning_score: 89.2,
  improvement: 13.8,
  criteria_comparison: [
    {
      metric: "query_relevance",
      baseline: 78.0,
      after_learning: 92.5,
      difference: 14.5,
    },
    {
      metric: "instruction_adherence",
      baseline: 72.0,
      after_learning: 88.0,
      difference: 16.0,
    },
  ],
};

function fulfillJson(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

/**
 * Fail-closed API sandbox so zero real DB writes or live Gemini requests
 * happen during responsive & accessibility browser audits.
 */
async function setupApiSandbox(page, customHandler = null) {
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

    if (customHandler) {
      const handled = await customHandler({ route, request, method, url, pathname });
      if (handled === true) return;
    }

    if (method === "GET" && pathname === "/health") {
      await fulfillJson(route, { status: "healthy", database: "connected" });
      return;
    }
    if (method === "GET" && pathname.startsWith("/memories/")) {
      await fulfillJson(route, {
        user_id: pathname.split("/")[2] || "demo_user",
        count: MOCK_MEMORIES.length,
        memories: MOCK_MEMORIES,
      });
      return;
    }
    if (method === "GET" && pathname === "/learning/history") {
      await fulfillJson(route, MOCK_HISTORY);
      return;
    }
    if (method === "GET" && pathname === "/learning/guidance") {
      await fulfillJson(route, MOCK_GUIDANCE);
      return;
    }
    if (method === "GET" && pathname === "/feedback") {
      await fulfillJson(route, MOCK_FEEDBACK);
      return;
    }
    if (method === "GET" && pathname === "/evaluation/retrieval") {
      await fulfillJson(route, MOCK_RETRIEVAL);
      return;
    }
    if (method === "GET" && pathname === "/documents") {
      await fulfillJson(route, { count: 0, documents: [] });
      return;
    }
    if (method === "GET" && pathname.startsWith("/sessions/")) {
      await fulfillJson(route, {
        user_id: "demo_user",
        session_id: "session_a11y",
        count: 0,
        messages: [],
      });
      return;
    }

    if (method === "POST" && pathname === "/chat") {
      await fulfillJson(route, {
        response: [
          "Here is a sample **Java** snippet and table for testing layout wrapping:",
          "",
          "```java",
          "public class Solution { public static void main(String[] args) { System.out.println(\"Ready_for_very_long_unbroken_token_check_01234567890123456789\"); } }",
          "```",
          "",
          "| Aspect | Detail | Status |",
          "| --- | --- | --- |",
          "| Language | Java 17 | Active |",
          "| LongReference | https://example.com/very/long/path/without/spaces/segment1/segment2/segment3 | Verified |",
        ].join("\n"),
        interaction_id: "int-a11y-1",
        memories_used: [MOCK_MEMORIES[0].content],
        applied_guidance: [MOCK_GUIDANCE.guidance[0].rule_text],
        rag_chunks_used: [],
        memory_extracted: {
          should_remember: true,
          content: "User tests long markdown code blocks.",
          type: "preference",
          scope: "testing",
        },
      });
      return;
    }

    if (method === "POST" && pathname === "/feedback") {
      await fulfillJson(route, { success: true, feedback_id: "fb-new-1" });
      return;
    }

    if (method === "POST" && pathname === "/evaluation/held-out") {
      await fulfillJson(route, MOCK_HELD_OUT);
      return;
    }

    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      unmockedMutations.push(`${method} ${pathname}`);
      await route.abort();
      return;
    }

    await fulfillJson(route, { detail: `Unhandled route ${method} ${pathname}` }, 404);
  });

  return {
    assertCleanRun: () => {
      expect(unmockedMutations).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    },
  };
}

/**
 * Inspects layout geometry at the current viewport:
 * - Zero unintended document/body horizontal overflow
 * - Visible interactive controls stay inside the viewport horizontally
 * - Visible interactive controls inside <main> do not overlap one another
 */
async function auditResponsiveGeometry(page, contextLabel) {
  const report = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docScrollWidth = document.documentElement.scrollWidth;
    const bodyScrollWidth = document.body.scrollWidth;

    const isActuallyVisible = (el) => {
      const style = window.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        parseFloat(style.opacity) === 0
      ) {
        return false;
      }
      if (el.closest('[aria-hidden="true"]')) return false;
      if (el.closest(".hidden")) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const getClippedRect = (el) => {
      const r = el.getBoundingClientRect();
      let left = r.left;
      let right = r.right;
      let top = r.top;
      let bottom = r.bottom;
      let ancestor = el.parentElement;
      while (ancestor && ancestor !== document.documentElement) {
        const st = window.getComputedStyle(ancestor);
        const clipsX = st.overflowX === "auto" || st.overflowX === "scroll" || st.overflowX === "hidden";
        const clipsY = st.overflowY === "auto" || st.overflowY === "scroll" || st.overflowY === "hidden";
        if (clipsX || clipsY) {
          const ar = ancestor.getBoundingClientRect();
          if (clipsX) {
            left = Math.max(left, ar.left);
            right = Math.min(right, ar.right);
          }
          if (clipsY) {
            top = Math.max(top, ar.top);
            bottom = Math.min(bottom, ar.bottom);
          }
        }
        ancestor = ancestor.parentElement;
      }
      if (right <= left || bottom <= top) return null;
      return { left, right, top, bottom };
    };

    const clippedElements = [];
    const checkClip = (el, kind) => {
      if (!isActuallyVisible(el)) return;
      const rect = getClippedRect(el);
      if (!rect) return;
      if (rect.left < -1 || rect.right > vw + 1) {
        clippedElements.push({
          kind,
          text: (
            el.getAttribute("aria-label") ||
            el.textContent ||
            el.tagName
          )
            .trim()
            .slice(0, 60),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          vw,
        });
      }
    };

    document
      .querySelectorAll("button, a, input, textarea, select, h1, h2, h3, h4")
      .forEach((el) => checkClip(el, el.tagName.toLowerCase()));

    // Check adjacent interactive controls inside <main> do not overlap
    const mainEl = document.querySelector("main");
    const overlaps = [];
    if (mainEl) {
      const controlBoxes = Array.from(
        mainEl.querySelectorAll("button, a, input, textarea, select")
      )
        .filter(isActuallyVisible)
        .map((el) => ({ el, box: getClippedRect(el) }))
        .filter((item) => item.box !== null);

      for (let i = 0; i < controlBoxes.length; i += 1) {
        const a = controlBoxes[i].box;
        for (let j = i + 1; j < controlBoxes.length; j += 1) {
          if (
            controlBoxes[i].el.contains(controlBoxes[j].el) ||
            controlBoxes[j].el.contains(controlBoxes[i].el)
          ) {
            continue;
          }
          const b = controlBoxes[j].box;
          const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (xOverlap > 2 && yOverlap > 2) {
            overlaps.push({
              a: (
                controlBoxes[i].el.textContent ||
                controlBoxes[i].el.getAttribute("aria-label") ||
                ""
              )
                .trim()
                .slice(0, 30),
              b: (
                controlBoxes[j].el.textContent ||
                controlBoxes[j].el.getAttribute("aria-label") ||
                ""
              )
                .trim()
                .slice(0, 30),
              xOverlap: Math.round(xOverlap),
              yOverlap: Math.round(yOverlap),
            });
          }
        }
      }
    }

    return {
      vw,
      vh,
      docScrollWidth,
      bodyScrollWidth,
      clippedElements,
      overlaps,
    };
  });

  expect(
    report.docScrollWidth,
    `${contextLabel}: document.documentElement.scrollWidth exceeded viewport width`
  ).toBeLessThanOrEqual(report.vw);
  expect(
    report.bodyScrollWidth,
    `${contextLabel}: document.body.scrollWidth exceeded viewport width`
  ).toBeLessThanOrEqual(report.vw);
  expect(
    report.clippedElements,
    `${contextLabel}: elements overflowed viewport bounds`
  ).toEqual([]);
  expect(
    report.overlaps,
    `${contextLabel}: interactive controls overlapped`
  ).toEqual([]);
}

/**
 * Manual DOM & ARIA accessibility audit (non-axe fallback since axe-core is not installed):
 * - Exactly one visible <h1> on the active screen
 * - No skipped heading levels (h1 -> h2 -> h3 -> h4)
 * - All visible buttons & form inputs have non-empty accessible names
 */
async function auditDomAccessibility(page, contextLabel) {
  const result = await page.evaluate(() => {
    const isActuallyVisible = (el) => {
      const style = window.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        parseFloat(style.opacity) === 0
      ) {
        return false;
      }
      if (el.closest('[aria-hidden="true"]')) return false;
      if (el.closest(".hidden")) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const headings = Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, h6"))
      .filter(isActuallyVisible)
      .map((el) => ({
        level: Number(el.tagName.slice(1)),
        text: (el.textContent || "").trim().slice(0, 60),
      }));

    const h1Count = headings.filter((h) => h.level === 1).length;
    const skippedHeadings = [];
    for (let i = 0; i < headings.length; i += 1) {
      if (i === 0) {
        if (headings[i].level !== 1) {
          skippedHeadings.push(`First heading is h${headings[i].level} (${headings[i].text})`);
        }
      } else if (headings[i].level > headings[i - 1].level + 1) {
        skippedHeadings.push(
          `h${headings[i - 1].level} (${headings[i - 1].text}) -> h${headings[i].level} (${headings[i].text})`
        );
      }
    }

    const unnamedButtons = [];
    document.querySelectorAll("button").forEach((btn) => {
      if (!isActuallyVisible(btn)) return;
      const ariaLabel = (btn.getAttribute("aria-label") || "").trim();
      const labelledBy = btn.getAttribute("aria-labelledby");
      const text = (btn.textContent || "").trim();
      if (!ariaLabel && !labelledBy && !text) {
        unnamedButtons.push(btn.outerHTML.slice(0, 80));
      }
    });

    const unnamedInputs = [];
    document.querySelectorAll("input, textarea, select").forEach((inp) => {
      if (!isActuallyVisible(inp)) return;
      const ariaLabel = (inp.getAttribute("aria-label") || "").trim();
      const labelledBy = inp.getAttribute("aria-labelledby");
      const id = inp.getAttribute("id");
      const explicitLabel = id
        ? document.querySelector(`label[for="${CSS.escape(id)}"]`)
        : null;
      const wrappedLabel = inp.closest("label");
      if (!ariaLabel && !labelledBy && !explicitLabel && !wrappedLabel) {
        unnamedInputs.push(inp.outerHTML.slice(0, 80));
      }
    });

    return {
      h1Count,
      headings,
      skippedHeadings,
      unnamedButtons,
      unnamedInputs,
    };
  });

  expect(
    result.h1Count,
    `${contextLabel}: expected exactly 1 visible h1, saw ${JSON.stringify(result.headings)}`
  ).toBe(1);
  expect(
    result.skippedHeadings,
    `${contextLabel}: skipped heading hierarchy levels`
  ).toEqual([]);
  expect(
    result.unnamedButtons,
    `${contextLabel}: buttons missing accessible names`
  ).toEqual([]);
  expect(
    result.unnamedInputs,
    `${contextLabel}: form fields missing accessible labels`
  ).toEqual([]);
}

async function navigateToPage(page, pageName, viewportWidth) {
  if (viewportWidth < 768) {
    await page.getByRole("button", { name: "Open navigation menu" }).click();
  }
  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  await nav.getByRole("button", { name: pageName }).click();
}

test.describe("Responsive design & accessibility browser audit", () => {
  for (const vp of VIEWPORTS) {
    test(`Responsive layout & geometry across all 5 views at ${vp.name} (${vp.width}x${vp.height})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const sandbox = await setupApiSandbox(page);

      await page.goto("/");
      await expect(page.getByText("Online & Operational")).toBeVisible();
      await auditResponsiveGeometry(page, `${vp.name} Dashboard`);

      // Mobile drawer open/fit/close check on < 768px (wait for 200ms slide transition)
      if (vp.width < 768) {
        await page.getByRole("button", { name: "Open navigation menu" }).click();
        await expect(async () => {
          const sidebarBox = await page.locator("#app-sidebar").boundingBox();
          expect(sidebarBox).not.toBeNull();
          expect(sidebarBox.x).toBeGreaterThanOrEqual(0);
          expect(sidebarBox.x + sidebarBox.width).toBeLessThanOrEqual(vp.width);
          expect(sidebarBox.height).toBeLessThanOrEqual(vp.height);
        }).toPass({ timeout: 2000 });
        await page.getByRole("button", { name: "Close navigation menu" }).click();
      }

      // Chat view + long markdown codeblock/table + modal viewport fit
      await navigateToPage(page, "Chat", vp.width);
      await expect(
        page.getByRole("heading", { level: 1, name: "Chat with Agent" })
      ).toBeVisible();
      await auditResponsiveGeometry(page, `${vp.name} Chat empty`);

      const chatInput = page.getByLabel("Chat message input");
      await chatInput.fill("Render code block and table");
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page.getByText("1 memory retrieved")).toBeVisible();
      await auditResponsiveGeometry(page, `${vp.name} Chat with markdown & table`);

      // Open Clear Chat modal & verify dialog fits comfortably inside viewport
      await page.getByRole("button", { name: "Clear chat conversation" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      const modalCard = dialog.locator(".modal-fade-in");
      const modalBox = await modalCard.boundingBox();
      expect(modalBox).not.toBeNull();
      expect(modalBox.x).toBeGreaterThanOrEqual(0);
      expect(modalBox.y).toBeGreaterThanOrEqual(0);
      expect(modalBox.x + modalBox.width).toBeLessThanOrEqual(vp.width);
      expect(modalBox.y + modalBox.height).toBeLessThanOrEqual(vp.height);
      await dialog.getByRole("button", { name: "Cancel" }).click();

      // Memory view
      await navigateToPage(page, "Memory", vp.width);
      await expect(page.getByText(MOCK_MEMORIES[0].content)).toBeVisible();
      await auditResponsiveGeometry(page, `${vp.name} Memory`);

      // Learning History view (both tabs)
      await navigateToPage(page, "Learning History", vp.width);
      await expect(page.getByText("Knowledge Evolution Timeline")).toBeVisible();
      await auditResponsiveGeometry(page, `${vp.name} Learning History (Memory tab)`);

      await page.getByRole("button", { name: /Behavioral Self-Improvement/i }).click();
      await expect(page.getByText("Behavioral Guidelines Control")).toBeVisible();
      await auditResponsiveGeometry(page, `${vp.name} Learning History (Behavioral tab)`);

      // Evaluation view (plus held-out table & expanded scenario)
      await navigateToPage(page, "Evaluation", vp.width);
      await expect(page.getByText("Precision@3")).toBeVisible();
      await page.getByRole("button", { name: /memory_scope_01/i }).click();
      await page.getByRole("button", { name: "Run Held-Out Suite (60)" }).click();
      await expect(page.getByText("Live Held-Out Suite Results (60 Scenarios)")).toBeVisible();
      await auditResponsiveGeometry(page, `${vp.name} Evaluation`);

      sandbox.assertCleanRun();
    });
  }

  test("Navigation accessibility: desktop keyboard Tab/Enter, aria-current, and mobile drawer focus/close", async ({
    page,
  }) => {
    const sandbox = await setupApiSandbox(page);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/");
    await expect(page.getByText("Online & Operational")).toBeVisible();

    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    const navLabels = [
      "Dashboard",
      "Chat",
      "Evaluation",
      "Memory",
      "Learning History",
    ];

    for (const label of navLabels) {
      await expect(nav.getByRole("button", { name: label })).toBeVisible();
    }

    await expect(nav.getByRole("button", { name: "Dashboard" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(nav.getByRole("button", { name: "Chat" })).not.toHaveAttribute(
      "aria-current",
      "page"
    );

    // Tab to the Memory button and verify visible focus styling & Enter navigation
    await nav.getByRole("button", { name: "Dashboard" }).focus();
    await page.keyboard.press("Tab");
    await expect(nav.getByRole("button", { name: "Chat" })).toBeFocused();

    // Keyboard Tab focus-visible indicator check
    const focusRing = await nav.getByRole("button", { name: "Chat" }).evaluate((el) => {
      const style = window.getComputedStyle(el);
      return { boxShadow: style.boxShadow, outlineStyle: style.outlineStyle };
    });
    expect(
      focusRing.boxShadow !== "none" || focusRing.outlineStyle !== "none"
    ).toBeTruthy();

    await page.keyboard.press("Tab");
    await expect(nav.getByRole("button", { name: "Evaluation" })).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(
      page.getByRole("heading", { level: 1, name: /Agent Evaluation & Benchmarks/i })
    ).toBeVisible();
    await expect(nav.getByRole("button", { name: "Evaluation" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    // Mobile drawer controls & focus handling
    await page.setViewportSize({ width: 390, height: 844 });
    const openBtn = page.getByRole("button", { name: "Open navigation menu" });
    await expect(openBtn).toHaveAttribute("aria-expanded", "false");
    await expect(openBtn).toHaveAttribute("aria-controls", "app-sidebar");

    await openBtn.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.locator('button[aria-controls="app-sidebar"]')
    ).toHaveAttribute("aria-expanded", "true");

    // Focus should enter the mobile navigation drawer and background header/main should be inert
    await expect(page.locator("header")).toHaveAttribute("inert", "");
    await expect(page.locator("main")).toHaveAttribute("inert", "");
    await expect(
      page.getByRole("button", { name: "Close navigation menu" })
    ).toBeFocused();
    const focusInsideDrawer = await page.evaluate(() =>
      Boolean(document.activeElement?.closest("#app-sidebar"))
    );
    expect(focusInsideDrawer).toBe(true);

    // Escape closes mobile drawer and restores focus to Open button
    await page.keyboard.press("Escape");
    await expect(openBtn).toHaveAttribute("aria-expanded", "false");
    await expect(openBtn).toBeFocused();
    await expect(page.locator("main")).not.toHaveAttribute("inert", "");

    sandbox.assertCleanRun();
  });

  test("Chat accessibility: input labels, keyboard submit, loading/disabled state, modal semantics, inert background & focus restore", async ({
    page,
  }) => {
    let releaseChat;
    const sandbox = await setupApiSandbox(page, async ({ method, pathname, route }) => {
      if (method === "POST" && pathname === "/chat") {
        await new Promise((resolve) => {
          releaseChat = () =>
            fulfillJson(route, {
              response: "Accessible agent response.",
              interaction_id: "int-a11y-chat",
              memories_used: [],
              rag_chunks_used: [],
              applied_guidance: [],
              memory_extracted: null,
            }).then(resolve);
        });
        return true;
      }
      return false;
    });

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/");
    await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("button", { name: "Chat" }).click();

    const input = page.getByLabel("Chat message input");
    const sendBtn = page.getByRole("button", { name: "Send message" });
    const clearBtn = page.getByRole("button", { name: "Clear chat conversation" });

    await expect(input).toBeVisible();
    await expect(sendBtn).toBeDisabled();
    await expect(clearBtn).toBeDisabled();

    // Submit with Enter key
    await input.focus();
    await input.fill("Check keyboard submission");
    await expect(sendBtn).toBeEnabled();
    await page.keyboard.press("Enter");

    // Pending loading + disabled state communicated
    await expect(page.getByText("Agent is thinking...")).toBeVisible();
    await expect(input).toBeDisabled();
    await expect(sendBtn).toBeDisabled();
    await expect(sendBtn).toContainText("Sending...");

    await releaseChat();
    await expect(page.getByText("Accessible agent response.")).toBeVisible();
    await expect(input).toBeEnabled();
    await expect(clearBtn).toBeEnabled();

    // Open Clear Chat modal from Clear button and check dialog semantics & inert background
    await clearBtn.focus();
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    await expect(dialog).toHaveAttribute("aria-labelledby", "clear-dialog-title");
    await expect(dialog).toHaveAttribute(
      "aria-describedby",
      "clear-dialog-description"
    );

    const backgroundContainer = page.locator("main div[inert]");
    await expect(backgroundContainer).toHaveCount(1);
    await expect(backgroundContainer).toHaveAttribute("aria-hidden", "true");
    await expect(
      page.getByRole("heading", { level: 1, name: "Chat with Agent" })
    ).toBeHidden();

    // Focus should trap between Cancel and Clear Chat inside dialog
    const cancelModalBtn = dialog.getByRole("button", { name: "Cancel" });
    const confirmModalBtn = dialog.getByRole("button", { name: "Clear Chat" });
    await expect(cancelModalBtn).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(confirmModalBtn).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(cancelModalBtn).toBeFocused();

    // Escape closes modal and restores focus to trigger button
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(clearBtn).toBeFocused();

    sandbox.assertCleanRun();
  });

  test("Memory & Learning History accessibility: labels, selected states, guideline controls, and keyboard use", async ({
    page,
  }) => {
    const sandbox = await setupApiSandbox(page);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/");

    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Memory" }).click();

    await expect(page.getByLabel("Search memories")).toBeVisible();
    await expect(page.getByLabel("User ID")).toBeVisible();
    await expect(page.getByRole("button", { name: "Refresh memories" })).toBeVisible();

    const allCat = page.getByRole("button", { name: "All" });
    const skillCat = page.getByRole("button", { name: "Skill" });
    await expect(allCat).toHaveAttribute("aria-pressed", "true");
    await expect(skillCat).toHaveAttribute("aria-pressed", "false");

    await skillCat.focus();
    await page.keyboard.press("Enter");
    await expect(skillCat).toHaveAttribute("aria-pressed", "true");
    await expect(allCat).toHaveAttribute("aria-pressed", "false");

    const deleteButtons = page.getByRole("button", { name: "Delete memory" });
    await expect(deleteButtons).toHaveCount(1);

    // Switch to Learning History
    await nav.getByRole("button", { name: "Learning History" }).click();

    const memoryTab = page.getByRole("button", { name: /Memory Learning \(/i });
    const behavioralTab = page.getByRole("button", {
      name: /Behavioral Self-Improvement \(/i,
    });
    await expect(memoryTab).toHaveAttribute("aria-pressed", "true");
    await expect(behavioralTab).toHaveAttribute("aria-pressed", "false");

    const allEventsBtn = page.getByRole("button", { name: "All Events" });
    await expect(allEventsBtn).toHaveAttribute("aria-pressed", "true");

    await behavioralTab.focus();
    await page.keyboard.press("Enter");
    await expect(behavioralTab).toHaveAttribute("aria-pressed", "true");
    await expect(memoryTab).toHaveAttribute("aria-pressed", "false");

    // Proposal filter pills expose aria-pressed
    const allProposals = page.getByRole("button", { name: /^All \(2\)$/ });
    const acceptedProposals = page.getByRole("button", { name: /^Accepted \(1\)$/ });
    await expect(allProposals).toHaveAttribute("aria-pressed", "true");
    await expect(acceptedProposals).toHaveAttribute("aria-pressed", "false");

    await acceptedProposals.focus();
    await page.keyboard.press("Enter");
    await expect(acceptedProposals).toHaveAttribute("aria-pressed", "true");

    // Guideline buttons have distinct accessible names referencing rule IDs
    await expect(
      page.getByRole("button", { name: "Deactivate rule 1" })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Activate rule 2" })
    ).toBeVisible();

    sandbox.assertCleanRun();
  });

  test("Evaluation & Dashboard heading hierarchy and DOM accessibility across all 5 pages", async ({
    page,
  }) => {
    const sandbox = await setupApiSandbox(page);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/");

    await expect(page.getByText("Online & Operational")).toBeVisible();
    await auditDomAccessibility(page, "Dashboard");

    // Dashboard Refresh & Quick Navigation keyboard accessibility
    const refreshDash = page.getByRole("button", { name: "Refresh Dashboard" });
    await refreshDash.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Online & Operational")).toBeVisible();

    const evalQuickCard = page.getByRole("button", { name: /Evaluation Benchmarks/i });
    await evalQuickCard.focus();
    await page.keyboard.press("Enter");

    await expect(
      page.getByRole("heading", { level: 1, name: /Agent Evaluation & Benchmarks/i })
    ).toBeVisible();
    await auditDomAccessibility(page, "Evaluation");

    // Scenario filters expose aria-pressed & scenarios expose aria-expanded
    const allScenariosBtn = page.getByRole("button", { name: /All \(15\)/i });
    const baselineFailedBtn = page.getByRole("button", {
      name: /Baseline Failed/i,
    });
    await expect(allScenariosBtn).toHaveAttribute("aria-pressed", "true");
    await expect(baselineFailedBtn).toHaveAttribute("aria-pressed", "false");

    const scenarioBtn = page.getByRole("button", { name: /memory_scope_01/i });
    await expect(scenarioBtn).toHaveAttribute("aria-expanded", "false");
    await scenarioBtn.focus();
    await page.keyboard.press("Enter");
    await expect(scenarioBtn).toHaveAttribute("aria-expanded", "true");

    // Check remaining 3 views via DOM accessibility audit
    const nav = page.getByRole("navigation", { name: "Primary navigation" });

    await nav.getByRole("button", { name: "Chat" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Chat with Agent" })
    ).toBeVisible();
    await auditDomAccessibility(page, "Chat");

    await nav.getByRole("button", { name: "Memory" }).click();
    await expect(page.getByText(MOCK_MEMORIES[0].content)).toBeVisible();
    await auditDomAccessibility(page, "Memory");

    await nav.getByRole("button", { name: "Learning History" }).click();
    await expect(page.getByText("Knowledge Evolution Timeline")).toBeVisible();
    await auditDomAccessibility(page, "Learning History (Memory tab)");
    await page.getByRole("button", { name: /Behavioral Self-Improvement/i }).click();
    await auditDomAccessibility(page, "Learning History (Behavioral tab)");

    sandbox.assertCleanRun();
  });
});
