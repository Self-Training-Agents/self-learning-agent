import { afterEach, describe, expect, it, vi } from "vitest";
import {
  API_BASE_URL,
  API_ENDPOINTS,
  buildApiHeaders,
  parseApiError,
} from "./api";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("API_ENDPOINTS", () => {
  it("exports all expected backend endpoint builders", () => {
    const expectedKeys = [
      "health",
      "chat",
      "ingest",
      "documents",
      "deleteDocument",
      "memories",
      "deleteMemory",
      "feedback",
      "learningOptimize",
      "learningHistory",
      "learningGuidance",
      "updateLearningGuidance",
      "sessions",
      "session",
      "evaluationRetrieval",
      "evaluationHeldOut",
    ];

    expect(Object.keys(API_ENDPOINTS)).toEqual(expectedKeys);
    expect(API_ENDPOINTS.health()).toBe(`${API_BASE_URL}/health`);
    expect(API_ENDPOINTS.chat()).toBe(`${API_BASE_URL}/chat`);
    expect(API_ENDPOINTS.ingest()).toBe(`${API_BASE_URL}/ingest`);
    expect(API_ENDPOINTS.documents()).toBe(`${API_BASE_URL}/documents`);
    expect(API_ENDPOINTS.deleteDocument("team notes v1.md")).toBe(
      `${API_BASE_URL}/documents/team%20notes%20v1.md`
    );
    expect(API_ENDPOINTS.memories("user@1")).toBe(
      `${API_BASE_URL}/memories/user%401`
    );
    expect(API_ENDPOINTS.deleteMemory("demo_user", 42)).toBe(
      `${API_BASE_URL}/memories/demo_user/42`
    );
    expect(API_ENDPOINTS.feedback("?limit=50&offset=0")).toBe(
      `${API_BASE_URL}/feedback?limit=50&offset=0`
    );
    expect(API_ENDPOINTS.learningOptimize()).toBe(
      `${API_BASE_URL}/learning/optimize`
    );
    expect(API_ENDPOINTS.learningHistory()).toBe(
      `${API_BASE_URL}/learning/history`
    );
    expect(API_ENDPOINTS.learningGuidance()).toBe(
      `${API_BASE_URL}/learning/guidance`
    );
    expect(API_ENDPOINTS.learningGuidance(true)).toBe(
      `${API_BASE_URL}/learning/guidance?active_only=true`
    );
    expect(API_ENDPOINTS.updateLearningGuidance(7)).toBe(
      `${API_BASE_URL}/learning/guidance/7`
    );
    expect(API_ENDPOINTS.sessions("demo_user")).toBe(
      `${API_BASE_URL}/sessions/demo_user`
    );
    expect(API_ENDPOINTS.session("demo_user", "sess_1")).toBe(
      `${API_BASE_URL}/sessions/demo_user/sess_1`
    );
    expect(API_ENDPOINTS.evaluationRetrieval()).toBe(
      `${API_BASE_URL}/evaluation/retrieval`
    );
    expect(API_ENDPOINTS.evaluationHeldOut()).toBe(
      `${API_BASE_URL}/evaluation/held-out`
    );
  });
});

describe("buildApiHeaders", () => {
  it("omits Authorization header when no token is configured", async () => {
    vi.stubEnv("VITE_API_AUTH_TOKEN", "");
    vi.resetModules();
    const { buildApiHeaders: buildHeadersNoToken } = await import("./api");

    expect(buildApiHeaders()).toEqual({});
    expect(buildHeadersNoToken({ "Content-Type": "application/json" })).toEqual({
      "Content-Type": "application/json",
    });
  });

  it("attaches Bearer Authorization header when VITE_API_AUTH_TOKEN is configured", async () => {
    vi.stubEnv("VITE_API_AUTH_TOKEN", "  test-only-token  ");
    vi.resetModules();
    const {
      API_AUTH_TOKEN: configuredToken,
      buildApiHeaders: buildHeadersWithToken,
    } = await import("./api");

    expect(configuredToken).toBe("test-only-token");
    expect(buildHeadersWithToken({ "Content-Type": "application/json" })).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer test-only-token",
    });
    expect(
      buildHeadersWithToken({
        "Content-Type": "application/json",
        Authorization: "Bearer explicit-caller-token",
      })
    ).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer explicit-caller-token",
    });
    expect(
      buildHeadersWithToken(new Headers({ "X-Request-Trace": "trace-1" }))
    ).toEqual({
      "x-request-trace": "trace-1",
      Authorization: "Bearer test-only-token",
    });
  });
});

describe("parseApiError", () => {
  it("extracts string detail from JSON responses", async () => {
    const res = new Response(
      JSON.stringify({ detail: "Invalid or missing authentication credentials." }),
      { status: 401, headers: { "Content-Type": "application/json" } }
    );

    await expect(parseApiError(res, "Fallback error")).resolves.toBe(
      "Invalid or missing authentication credentials."
    );
  });

  it("formats array detail from validation error responses", async () => {
    const res = new Response(
      JSON.stringify({
        detail: [
          { msg: "Input should be a valid boolean" },
          { detail: "rule_id must be >= 1" },
          "Extra detail",
        ],
      }),
      { status: 422, headers: { "Content-Type": "application/json" } }
    );

    await expect(parseApiError(res, "Validation failed")).resolves.toBe(
      "Input should be a valid boolean; rule_id must be >= 1; Extra detail"
    );
  });

  it("formats object detail payloads", async () => {
    const withMessage = new Response(
      JSON.stringify({ detail: { message: "Guidance rule 99 not found." } }),
      { status: 404, headers: { "Content-Type": "application/json" } }
    );
    await expect(parseApiError(withMessage, "Fallback")).resolves.toBe(
      "Guidance rule 99 not found."
    );

    const genericObject = new Response(
      JSON.stringify({ detail: { code: "E_CONFLICT", count: 2 } }),
      { status: 409, headers: { "Content-Type": "application/json" } }
    );
    await expect(parseApiError(genericObject, "Fallback")).resolves.toBe(
      '{"code":"E_CONFLICT","count":2}'
    );
  });

  it("returns readable plain-text error bodies", async () => {
    const res = new Response("Service temporarily unavailable", {
      status: 503,
      headers: { "Content-Type": "text/plain" },
    });

    await expect(parseApiError(res, "Fallback error")).resolves.toBe(
      "Service temporarily unavailable"
    );
  });

  it("falls back safely for empty, HTML, or invalid responses without throwing", async () => {
    const emptyRes = new Response("", { status: 500 });
    await expect(parseApiError(emptyRes, "Empty body fallback")).resolves.toBe(
      "Empty body fallback"
    );

    const htmlRes = new Response("<html><body>502 Bad Gateway</body></html>", {
      status: 502,
      headers: { "Content-Type": "text/html" },
    });
    await expect(parseApiError(htmlRes, "Gateway fallback")).resolves.toBe(
      "Gateway fallback"
    );

    const brokenRes = {
      status: 500,
      text: async () => {
        throw new Error("Stream read failed");
      },
    };
    await expect(parseApiError(brokenRes, "Stream fallback")).resolves.toBe(
      "Stream fallback"
    );

    await expect(parseApiError(null, "Missing response")).resolves.toBe(
      "Missing response"
    );
  });
});
