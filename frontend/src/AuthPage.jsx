import { useState } from "react";
import {
  AUTH_ENDPOINTS,
  parseApiError,
  setAccessToken,
  setAuthSessionHint,
} from "./api";

function validateEmailInput(email) {
  const cleaned = (email || "").trim().toLowerCase();
  if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
    return "Please enter a valid email address.";
  }
  return "";
}

function validatePasswordInput(password, isRegister) {
  if (!password) {
    return "Password is required.";
  }
  if (isRegister) {
    if (password.length < 8) {
      return "Password must be at least 8 characters long.";
    }
    if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
      return "Password must include at least one letter and one number.";
    }
  }
  return "";
}

export default function AuthPage({
  mode = "login",
  authRequired = false,
  notice = "",
  onModeChange,
  onAuthSuccess,
  onContinueDemo,
}) {
  const isRegister = mode === "register";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");

    const emailErr = validateEmailInput(email);
    if (emailErr) {
      setError(emailErr);
      return;
    }

    const pwErr = validatePasswordInput(password, isRegister);
    if (pwErr) {
      setError(pwErr);
      return;
    }

    if (isRegister && password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = isRegister
        ? AUTH_ENDPOINTS.register()
        : AUTH_ENDPOINTS.login();
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password,
        }),
      });

      if (!res.ok) {
        const msg = await parseApiError(
          res,
          isRegister ? "Registration failed." : "Invalid email or password."
        );
        setError(msg);
        return;
      }

      const data = await res.json();
      if (!data?.access_token || !data?.user?.user_id) {
        setError("Authentication response was incomplete.");
        return;
      }

      setAccessToken(data.access_token);
      setAuthSessionHint(true);
      onAuthSuccess?.(data.user);
    } catch {
      setError("Unable to reach authentication server. Please retry.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 sm:p-8 shadow-xl space-y-6">
        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-teal-400">
            Self-Learning Personal AI Agent
          </p>
          <h1 className="text-2xl font-bold text-white">
            {isRegister ? "Create your account" : "Sign in to your account"}
          </h1>
          <p className="text-sm text-slate-400">
            {isRegister
              ? "Your sessions, memories, documents, and learned guidance are isolated to your account."
              : "Authenticate to access your private sessions, memories, RAG documents, and learning history."}
          </p>
        </div>

        {notice && !error && (
          <div
            role="status"
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
          >
            {notice}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <label
              htmlFor="auth-email"
              className="block text-sm font-medium text-slate-300"
            >
              Email address
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="auth-password"
              className="block text-sm font-medium text-slate-300"
            >
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              autoComplete={isRegister ? "new-password" : "current-password"}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={isRegister ? "At least 8 characters (letters & numbers)" : "Enter your password"}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </div>

          {isRegister && (
            <div className="space-y-1.5">
              <label
                htmlFor="auth-confirm-password"
                className="block text-sm font-medium text-slate-300"
              >
                Confirm password
              </label>
              <input
                id="auth-confirm-password"
                type="password"
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter your password"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-teal-600 hover:bg-teal-500 disabled:opacity-60 px-4 py-2.5 text-sm font-semibold text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400"
          >
            {submitting
              ? isRegister
                ? "Creating account..."
                : "Signing in..."
              : isRegister
              ? "Create Account"
              : "Sign In"}
          </button>
        </form>

        <div className="pt-2 border-t border-slate-800 flex flex-col gap-2 text-sm text-slate-400">
          <div className="flex items-center justify-between">
            <span>
              {isRegister ? "Already have an account?" : "Need a personal account?"}
            </span>
            <button
              type="button"
              onClick={() => {
                setError("");
                onModeChange?.(isRegister ? "login" : "register");
              }}
              className="font-medium text-teal-400 hover:text-teal-300"
            >
              {isRegister ? "Sign In" : "Create Account"}
            </button>
          </div>

          {!authRequired && onContinueDemo && (
            <button
              type="button"
              onClick={onContinueDemo}
              className="text-left text-xs text-slate-400 hover:text-slate-200 underline underline-offset-2"
            >
              Continue in local development demo mode
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
