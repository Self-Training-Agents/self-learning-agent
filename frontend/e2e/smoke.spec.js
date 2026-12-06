import { expect, test } from "@playwright/test";

test.describe("Read-only live smoke tour", () => {
  test("loads Dashboard, navigates across all five views, and revisits Dashboard without uncaught errors", async ({
    page,
  }) => {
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

    // 1. Initial load on Dashboard
    await page.goto("/");

    await expect(
      page.getByRole("heading", { level: 1, name: "Agent Dashboard" })
    ).toBeVisible();
    await expect(page.getByText("Online & Operational")).toBeVisible();
    await expect(
      page.getByRole("heading", {
        level: 2,
        name: "Active Learned Behavioral Guidelines",
      })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "Recent Knowledge Activity" })
    ).toBeVisible();

    const nav = page.getByRole("navigation", { name: "Primary navigation" });

    // 2. Navigate to Chat (read-only)
    await nav.getByRole("button", { name: "Chat" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Chat with Agent" })
    ).toBeVisible();
    await expect(page.getByLabel("Chat message input")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Send message" })
    ).toBeDisabled();

    // 3. Navigate to Memory (read-only)
    await nav.getByRole("button", { name: "Memory" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Agent Memory" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "Stored Memories" })
    ).toBeVisible();
    await expect(page.getByLabel("Search memories")).toBeVisible();
    await expect(page.getByText(/Showing \d+ of \d+/)).toBeVisible();

    // 4. Navigate to Learning History (read-only, including Behavioral tab view)
    await nav.getByRole("button", { name: "Learning History" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Learning History" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        level: 2,
        name: "Knowledge Evolution Timeline",
      })
    ).toBeVisible();

    await page
      .getByRole("button", { name: /Behavioral Self-Improvement/i })
      .click();
    await expect(
      page.getByRole("heading", {
        level: 2,
        name: "Behavioral Guidelines Control",
      })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        level: 2,
        name: "Improvement Proposals Audit Log",
      })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: "User Feedback History" })
    ).toBeVisible();

    // 5. Navigate to Evaluation (read-only)
    await nav.getByRole("button", { name: "Evaluation" }).click();
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: /Agent Evaluation & Benchmarks/i,
      })
    ).toBeVisible();
    await expect(page.getByText("Connected (Online)")).toBeVisible();
    await expect(
      page.getByRole("heading", {
        level: 3,
        name: /Live Retrieval IR Metrics/i,
      })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        level: 2,
        name: "Benchmark Scenario Explorer",
      })
    ).toBeVisible();
    await expect(page.getByText("memory_scope_01")).toBeVisible();

    // 6. Revisit Dashboard
    await nav.getByRole("button", { name: "Dashboard" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Agent Dashboard" })
    ).toBeVisible();
    await expect(page.getByText("Online & Operational")).toBeVisible();

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
