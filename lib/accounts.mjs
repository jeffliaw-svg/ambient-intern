// Optional accounts and usage tracking, backed by Supabase (hosted login +
// Postgres). Everything here switches itself off when the Supabase settings
// are missing, so the app works exactly as before without them.
//
// What is stored: email, the profile answers, and daily usage numbers per
// device (sessions, minutes, lookups, cost). Never transcripts or names heard.
import { waitUntil } from "@vercel/functions";

const env = (...names) => names.map((n) => process.env[n]).find((v) => v && v.trim())?.trim() || "";
export const supa = {
  get url() { return env("SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL").replace(/\/$/, ""); },
  // Public key: safe to hand to the browser (that's what it's for).
  get anonKey() { return env("SUPABASE_PUBLISHABLE_KEY", "SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"); },
  // Server-only key: never sent to the browser.
  get secretKey() { return env("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"); },
  get enabled() { return Boolean(this.url && this.anonKey && this.secretKey); },
};

function adminHeaders(extra = {}) {
  const key = supa.secretKey;
  // New-style secret keys go only in "apikey"; legacy service_role keys are JWTs and also go in Authorization.
  return { apikey: key, ...(key.startsWith("eyJ") ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json", ...extra };
}

export async function db(path, { method = "GET", body, prefer } = {}) {
  const r = await fetch(`${supa.url}/rest/v1/${path}`, {
    method, headers: adminHeaders(prefer ? { prefer } : {}), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`Database error (HTTP ${r.status}): ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

// Who is signed in, from the browser's login token. Cached briefly so it costs one call per few minutes.
const userCache = new Map();
export async function currentUser(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
  if (!m || !supa.enabled) return null;
  const token = m[1];
  const hit = userCache.get(token);
  if (hit && hit.until > Date.now()) return hit.user;
  const r = await fetch(`${supa.url}/auth/v1/user`, { headers: { apikey: supa.anonKey, authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  const u = await r.json();
  const user = u?.id ? { id: u.id, email: (u.email || "").toLowerCase() } : null;
  if (userCache.size > 500) userCache.clear();
  userCache.set(token, { user, until: Date.now() + 5 * 60e3 });
  return user;
}

export function isAdmin(user) {
  const list = env("ADMIN_EMAILS").toLowerCase().split(/[,\s]+/).filter(Boolean);
  return Boolean(user?.email && list.includes(user.email));
}

// A random id each browser makes for itself, so usage can be counted per
// device even when nobody signs in. Linked to an account on sign-in.
export function deviceOf(req, body) {
  const id = String(req.headers["x-device-id"] || body?.deviceId || "");
  return /^[a-zA-Z0-9-]{8,64}$/.test(id) ? id : "";
}

// Add to today's usage for this device. Runs after the response is sent so it adds no delay.
export function track(req, counts, body) {
  if (!supa.enabled) return;
  const device = deviceOf(req, body);
  if (!device) return;
  const p = db("rpc/track_usage", {
    method: "POST",
    body: {
      p_device: device,
      p_sessions: counts.sessions || 0,
      p_minutes: Math.round((counts.minutes || 0) * 100) / 100,
      p_spots: counts.spots || 0,
      p_lookups: counts.lookups || 0,
      p_deeper: counts.deeper || 0,
      p_cost: Math.round((counts.cost || 0) * 1e6) / 1e6,
    },
  }).catch((e) => console.warn("usage tracking failed:", e.message));
  try { waitUntil(p); } catch {}
  return p;
}
