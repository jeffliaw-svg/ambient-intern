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

// ---- members: entered the access code once while signed in ----
const memberCache = new Map();
export async function isMember(user) {
  if (!user || !supa.enabled) return false;
  const hit = memberCache.get(user.id);
  if (hit && hit.until > Date.now()) return hit.ok;
  const rows = await db(`members?select=user_id&user_id=eq.${encodeURIComponent(user.id)}`);
  const ok = rows.length > 0;
  memberCache.set(user.id, { ok, until: Date.now() + (ok ? 10 : 1) * 60e3 });
  return ok;
}
export async function addMember(user) {
  await db("members?on_conflict=user_id", {
    method: "POST", prefer: "resolution=ignore-duplicates,return=minimal",
    body: { user_id: user.id, email: user.email },
  });
  memberCache.set(user.id, { ok: true, until: Date.now() + 10 * 60e3 });
}

// ---- daily listening alert ----
// When a signed-in person's listening time today (UTC) passes ALERT_HOURS
// (default 3), email ALERT_EMAIL once for that person and day.
export async function checkListeningAlert(device) {
  const to = env("ALERT_EMAIL"), key = env("RESEND_API_KEY");
  if (!to || !key || !device) return null;
  const hours = Number(env("ALERT_HOURS")) || 3;
  const dev = await db(`devices?select=email&device_id=eq.${encodeURIComponent(device)}`);
  const email = dev?.[0]?.email;
  if (!email) return null; // only signed-in use is metered per person
  const day = new Date().toISOString().slice(0, 10);
  const rows = await db(`usage_daily_by_person?select=*&day=eq.${day}&person=eq.${encodeURIComponent(email)}`);
  const u = rows?.[0];
  if (!u || Number(u.listen_minutes) < hours * 60) return null;
  // Insert succeeds only the first time today, so the email goes out once.
  const fresh = await db("usage_alerts?on_conflict=email,day", {
    method: "POST", prefer: "resolution=ignore-duplicates,return=representation", body: { email, day },
  });
  if (!fresh?.length) return null;
  const hrs = (Number(u.listen_minutes) / 60).toFixed(1);
  const r = await fetch(env("RESEND_ENDPOINT") || "https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: env("ALERT_FROM") || "Context Chief <onboarding@resend.dev>",
      to: to.split(/[,\s]+/).filter(Boolean),
      subject: `Context Chief: ${email} has listened ${hrs} hours today`,
      text: `${email} passed ${hours} hours of listening today (UTC ${day}).\n\nToday so far: ${hrs} listening hours, ${u.sessions} sessions, ${u.lookups} lookups, about $${Number(u.est_cost_usd).toFixed(2)} estimated cost.\n\nUsage by person: ${env("APP_URL") || "https://www.contextchief.com"}/admin.html\n\nYou'll get at most one of these per person per day.`,
    }),
  });
  if (!r.ok) console.warn("Alert email failed:", r.status, (await r.text()).slice(0, 200));
  console.log(JSON.stringify({ usage: "alert", sent: r.ok }));
  return r.ok;
}
