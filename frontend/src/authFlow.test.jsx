import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import {
  clearAccessToken,
  getAccessToken,
  setAccessToken,
  setAuthSessionHint,
} from "./api";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearAccessToken();
  setAuthSessionHint(false);
  Element.prototype.scrollIntoView = vi.fn();
  window.history.replaceState({}, "", "/");
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  clearAccessToken();
  setAuthSessionHint(false);
  window.history.replaceState({}, "", "/");
});

describe("Frontend multi-user authentication & protected routes", () => {
  it("redirects protected routes to Login when auth_required=true, supports Registration, locks user profile, and logs out cleanly", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/chat");

    let loggedInUser = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options = {}) => {
      const target = String(url);

      if (target.endsWith("/auth/register")) {
        const body = JSON.parse(options.body || "{}");
        loggedInUser = {
          user_id: "usr_alice_001",
          email: body.email,
          role: "user",
        };
        return jsonResponse(
          {
            access_token: "jwt-access-alice",
            token_type: "bearer",
            expires_in: 900,
            user: loggedInUser,
          },
          201
        );
      }

      if (target.endsWith("/auth/logout")) {
        return jsonResponse({ success: true });
      }

      if (target.endsWith("/health")) {
        return jsonResponse({
          status: "healthy",
          database: "connected",
          auth_required: true,
        });
      }

      if (target.includes("/sessions/usr_alice_001")) {
        expect(options.headers?.Authorization).toBe("Bearer jwt-access-alice");
        return jsonResponse({
          user_id: "usr_alice_001",
          count: 0,
          sessions: [],
          messages: [],
        });
      }

      if (target.includes("/memories/usr_alice_001")) {
        return jsonResponse({
          user_id: "usr_alice_001",
          count: 0,
          memories: [],
        });
      }

      if (target.endsWith("/learning/history")) {
        return jsonResponse({
          statistics: {},
          active_guidance: [],
          proposals: [],
        });
      }

      return jsonResponse({ detail: "Authentication required." }, 401);
    });

    render(<App />);

    // Unauthenticated /chat hits 401 -> redirects to Sign In gate
    expect(
      await screen.findByRole("heading", { level: 1, name: "Sign in to your account" })
    ).toBeInTheDocument();

    // Switch to Create Account
    await user.click(screen.getByRole("button", { name: "Create Account" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Create your account" })
    ).toBeInTheDocument();

    // Validation catches weak password before network call
    await user.type(screen.getByLabelText("Email address"), "alice@example.com");
    await user.type(screen.getByLabelText("Password"), "weak");
    await user.type(screen.getByLabelText("Confirm password"), "weak");
    await user.click(screen.getByRole("button", { name: "Create Account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /at least 8 characters/i
    );

    // Valid registration authenticates and navigates to intended /chat route
    await user.clear(screen.getByLabelText("Password"));
    await user.clear(screen.getByLabelText("Confirm password"));
    await user.type(screen.getByLabelText("Password"), "AliceStrong123");
    await user.type(screen.getByLabelText("Confirm password"), "AliceStrong123");
    await user.click(screen.getByRole("button", { name: "Create Account" }));

    expect(
      await screen.findByRole("heading", { level: 1, name: "Chat with Agent" })
    ).toBeInTheDocument();
    expect(screen.getByText("alice@example.com")).toBeInTheDocument();
    expect(screen.queryByLabelText("Active profile")).not.toBeInTheDocument();

    // Tokens are NEVER persisted in localStorage
    expect(getAccessToken()).toBe("jwt-access-alice");
    expect(JSON.stringify(localStorage)).not.toContain("jwt-access-alice");

    // Sign Out clears token and returns to Sign In
    await user.click(screen.getByRole("button", { name: "Sign Out" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Sign in to your account" })
    ).toBeInTheDocument();
    expect(getAccessToken()).toBe("");
  });

  it("handles expired access tokens via silent refresh and redirects to Login when refresh fails", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/login");

    let failRefresh = false;
    let memAttempt = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options = {}) => {
      const target = String(url);

      if (target.endsWith("/auth/login")) {
        return jsonResponse({
          access_token: "expired-jwt-1",
          token_type: "bearer",
          expires_in: 900,
          user: { user_id: "usr_bob_002", email: "bob@example.com", role: "user" },
        });
      }

      if (target.endsWith("/auth/refresh")) {
        if (failRefresh) {
          return jsonResponse({ detail: "Refresh token has expired." }, 401);
        }
        return jsonResponse({
          access_token: "fresh-jwt-2",
          token_type: "bearer",
          expires_in: 900,
          user: { user_id: "usr_bob_002", email: "bob@example.com", role: "user" },
        });
      }

      if (target.endsWith("/health")) {
        return jsonResponse({ status: "healthy", auth_required: true });
      }

      if (target.includes("/memories/usr_bob_002")) {
        memAttempt += 1;
        if (options.headers?.Authorization === "Bearer expired-jwt-1") {
          return jsonResponse({ detail: "Access token has expired." }, 401);
        }
        if (options.headers?.Authorization === "Bearer fresh-jwt-2") {
          return jsonResponse({
            user_id: "usr_bob_002",
            count: 1,
            memories: [
              {
                id: 1,
                content: "Refreshed Bob memory",
                type: "preference",
                scope: "general",
                created_at: "2026-12-09T10:00:00Z",
                updated_at: "2026-12-09T10:00:00Z",
              },
            ],
          });
        }
      }

      if (target.endsWith("/learning/history")) {
        return jsonResponse({
          statistics: { total_interactions: 1 },
          active_guidance: [],
          proposals: [],
        });
      }

      return jsonResponse({ detail: "Unauthorized" }, 401);
    });

    render(<App />);
    await user.type(screen.getByLabelText("Email address"), "bob@example.com");
    await user.type(screen.getByLabelText("Password"), "BobStrong123");
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    // Dashboard loads after transparent refresh from expired-jwt-1 -> fresh-jwt-2
    expect(
      await screen.findByRole("heading", { level: 1, name: "Agent Dashboard" })
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(memAttempt).toBe(2);
      expect(getAccessToken()).toBe("fresh-jwt-2");
    });

    // Now simulate unrecoverable expiry: refresh fails -> redirects to Login with notice
    failRefresh = true;
    setAccessToken("expired-jwt-1");
    await user.click(screen.getByRole("button", { name: "Memory" }));

    expect(
      await screen.findByRole("heading", { level: 1, name: "Sign in to your account" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/session has expired/i)
    ).toBeInTheDocument();
  });
});
