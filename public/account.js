// Optional sign-in (email code via Supabase), device id, and calls to /api/account.
// If the server has no Supabase settings, accounts stay hidden and nothing here runs.

const SESSION_KEY = "ai.session";
const events = new EventTarget();
let config = { accounts: null, location: "" };
let configReady = null;

export function onChange(fn) { events.addEventListener("change", fn); }
const changed = () => events.dispatchEvent(new Event("change"));

export function deviceId() {
  let id = localStorage.getItem("ai.device");
  if (!id) {
    id = (crypto.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`);
    localStorage.setItem("ai.device", id);
  }
  return id;
}

export function loadConfig() {
  configReady ||= fetch("/api/config").then((r) => (r.ok ? r.json() : {})).catch(() => ({}))
    .then((c) => { config = { accounts: c.accounts || null, location: c.location || "" }; return config; });
  return configReady;
}
export const accountsEnabled = () => Boolean(config.accounts);
export const locationGuess = () => config.location;

function readSession() { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch { return null; } }
function saveSession(s) {
  if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s)); else localStorage.removeItem(SESSION_KEY);
  changed();
}
export function signedInEmail() { return readSession()?.email || ""; }
// The current login token if it's still fresh (for request headers); accessToken() refreshes it.
export function cachedToken() {
  const s = readSession();
  return s && s.expiresAt - Date.now() > 30e3 ? s.access : "";
}

function fromAuthResponse(d, fallbackEmail = "") {
  if (!d?.access_token) return null;
  return {
    access: d.access_token, refresh: d.refresh_token,
    expiresAt: Date.now() + (Number(d.expires_in) || 3600) * 1000,
    email: (d.user?.email || fallbackEmail || "").toLowerCase(),
  };
}

async function auth(path, body) {
  const { url, key } = config.accounts;
  const r = await fetch(`${url}/auth/v1/${path}`, {
    method: "POST", headers: { apikey: key, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.msg || d.error_description || d.message || `Sign-in failed (HTTP ${r.status})`);
  return d;
}

// Step 1: email a 6-digit code (the same email also has a sign-in link).
export async function sendCode(email) {
  await loadConfig();
  if (!config.accounts) throw new Error("Accounts aren't switched on yet");
  const redirect = encodeURIComponent(location.origin + location.pathname);
  return auth(`otp?redirect_to=${redirect}`, { email: email.trim(), create_user: true });
}

// Step 2: the code from the email.
export async function verifyCode(email, code) {
  const d = await auth("verify", { type: "email", email: email.trim(), token: String(code).replace(/\D/g, "") });
  const s = fromAuthResponse(d, email);
  if (!s) throw new Error("That code didn't work. Request a new one.");
  saveSession(s);
  return s;
}

// The sign-in link in the email lands back here with the tokens after "#".
export function takeTokensFromLink() {
  if (!location.hash.includes("access_token=")) return false;
  const p = new URLSearchParams(location.hash.slice(1));
  const s = fromAuthResponse({ access_token: p.get("access_token"), refresh_token: p.get("refresh_token"), expires_in: p.get("expires_in") });
  history.replaceState(null, "", location.pathname + location.search);
  if (!s) return false;
  saveSession(s);
  return true;
}

let refreshing = null;
export async function accessToken() {
  const s = readSession();
  if (!s) return "";
  if (s.expiresAt - Date.now() > 60e3) return s.access;
  await loadConfig();
  if (!config.accounts) return "";
  refreshing ||= auth("token?grant_type=refresh_token", { refresh_token: s.refresh })
    .then((d) => { const n = fromAuthResponse(d, s.email); saveSession(n); return n?.access || ""; })
    .catch((e) => { if (/invalid|not found|revoked|expired/i.test(e.message)) saveSession(null); return ""; })
    .finally(() => { refreshing = null; });
  return refreshing;
}

export async function signOut() {
  const s = readSession();
  saveSession(null);
  if (s && config.accounts) {
    fetch(`${config.accounts.url}/auth/v1/logout`, { method: "POST", headers: { apikey: config.accounts.key, authorization: `Bearer ${s.access}` } }).catch(() => {});
  }
}

export async function api(action, { method = "GET", body } = {}) {
  const token = await accessToken();
  const r = await fetch(`/api/account?action=${action}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-device-id": deviceId(),
      "x-access-code": localStorage.getItem("ai.code") || "",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && token) saveSession(null);
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

// Listening minutes, for usage tracking. Uses sendBeacon when the page is closing.
export function reportMinutes(minutes, { newSession = false, closing = false } = {}) {
  if (!config.accounts || (!(minutes > 0.01) && !newSession)) return;
  const body = { minutes, sessions: newSession ? 1 : 0, deviceId: deviceId(), code: localStorage.getItem("ai.code") || "", token: cachedToken() };
  if (closing && navigator.sendBeacon) {
    navigator.sendBeacon("/api/account?action=minutes", new Blob([JSON.stringify(body)], { type: "application/json" }));
    return;
  }
  api("minutes", { method: "POST", body }).catch(() => {});
}
