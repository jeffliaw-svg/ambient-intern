// Accounts and usage tracking, against a fake Supabase and fake Anthropic.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";

let fake, app, base, calls = [];
const tables = { profiles: new Map(), devices: new Map(), members: new Map(), alerts: new Set() };
const usage = [], emails = [];
let todayMinutes = 0;

before(async () => {
  fake = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ method: req.method, url: req.url, body, headers: req.headers });
    const json = (s, o) => { res.writeHead(s, { "content-type": "application/json" }); res.end(o === undefined ? "" : JSON.stringify(o)); };
    if (req.url === "/auth/v1/user") {
      if (req.headers.apikey !== "pub") return json(401, {});
      if (req.headers.authorization === "Bearer good") return json(200, { id: "u1", email: "Jeff@Example.com" });
      if (req.headers.authorization === "Bearer other") return json(200, { id: "u2", email: "friend@example.com" });
      return json(401, { msg: "bad jwt" });
    }
    if (req.url.startsWith("/rest/v1/")) {
      if (req.headers.apikey !== "sb_secret_x" || req.headers.authorization) return json(401, { message: "bad key" });
      const path = req.url.slice(9);
      if (path.startsWith("rpc/track_usage")) { usage.push(body); return json(200); }
      if (path.startsWith("devices?on_conflict")) { tables.devices.set(body.device_id, body); return json(201); }
      if (path.startsWith("profiles?on_conflict")) { tables.profiles.set(body.user_id, body); return json(201); }
      if (path.startsWith("profiles?select")) { const id = new URL(req.url, "http://x").searchParams.get("user_id").slice(3); const r = tables.profiles.get(id); return json(200, r ? [r] : []); }
      if (path.startsWith("members?select")) { const id = new URL(req.url, "http://x").searchParams.get("user_id").slice(3); return json(200, tables.members.has(id) ? [{ user_id: id }] : []); }
      if (path.startsWith("members?on_conflict")) { tables.members.set(body.user_id, body); return json(201); }
      if (path.startsWith("devices?select")) { const id = new URL(req.url, "http://x").searchParams.get("device_id").slice(3); const d = tables.devices.get(id); return json(200, d ? [{ email: d.email }] : []); }
      if (path.startsWith("usage_daily_by_person?select=*&day=eq.")) return json(200, [{ person: "jeff@example.com", listen_minutes: todayMinutes, sessions: 2, lookups: 40, est_cost_usd: 2.3 }]);
      if (path.startsWith("usage_alerts")) { const k = body.email + body.day; if (tables.alerts.has(k)) return json(201, []); tables.alerts.add(k); return json(201, [body]); }
      if (path.startsWith("usage_by_person")) return json(200, [{ person: "jeff@example.com", sessions: 2, listen_minutes: 30, lookups: 12, est_cost_usd: 0.4 }]);
      if (path.startsWith("usage_daily_by_person")) return json(200, []);
    }
    if (req.url === "/resend/emails") { emails.push({ body, auth: req.headers.authorization }); return json(200, { id: "e1" }); }
    if (req.url.startsWith("/v1/messages")) {
      return json(200, { id: "m", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", stop_sequence: null,
        usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: "text", text: JSON.stringify({ entities: [], questions: [] }) }] });
    }
    json(404, {});
  });
  await new Promise((r) => fake.listen(0, r));
  const f = `http://127.0.0.1:${fake.address().port}`;
  app = spawn(process.execPath, ["dev-server.mjs"], {
    env: { ...process.env, PORT: "3198", ACCESS_CODE: "abc", ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: f,
      SUPABASE_URL: f + "/", SUPABASE_PUBLISHABLE_KEY: "pub", SUPABASE_SECRET_KEY: "sb_secret_x", ADMIN_EMAILS: "jeff@example.com, boss@example.com",
      RESEND_API_KEY: "re_test", ALERT_EMAIL: "alerts@example.com", RESEND_ENDPOINT: f + "/resend/emails" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((r) => app.stdout.once("data", r));
  base = "http://127.0.0.1:3198";
});
after(() => { app?.kill(); fake?.close(); });

const DEV = "dev-1234abcd";
const H = (extra = {}) => ({ "content-type": "application/json", "x-device-id": DEV, ...extra });

test("config hands out only the public key, plus Vercel's location guess", async () => {
  const d = await (await fetch(base + "/api/config", { headers: { "x-vercel-ip-city": "San%20Francisco", "x-vercel-ip-country-region": "CA", "x-vercel-ip-country": "US" } })).json();
  assert.equal(d.accounts.key, "pub");
  assert.ok(!JSON.stringify(d).includes("sb_secret"));
  assert.equal(d.location, "San Francisco, CA");
});

test("profile endpoints need a valid sign-in", async () => {
  assert.equal((await fetch(base + "/api/account?action=profile", { headers: H() })).status, 401);
  assert.equal((await fetch(base + "/api/account?action=profile", { headers: H({ authorization: "Bearer junk" }) })).status, 401);
});

test("sign-in links the device and the profile round-trips", async () => {
  let r = await fetch(base + "/api/account?action=link", { method: "POST", headers: H({ authorization: "Bearer good" }), body: JSON.stringify({ deviceId: DEV }) });
  let d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(d.email, "jeff@example.com");
  assert.equal(d.admin, true);
  assert.equal(d.profile, null);
  assert.equal(tables.devices.get(DEV).user_id, "u1");
  const profile = { answers: { field: "investing" }, stats: {}, meta: {}, updatedAt: 5 };
  r = await fetch(base + "/api/account?action=profile", { method: "PUT", headers: H({ authorization: "Bearer good" }), body: JSON.stringify({ profile }) });
  assert.equal(r.status, 200);
  d = await (await fetch(base + "/api/account?action=profile", { headers: H({ authorization: "Bearer good" }) })).json();
  assert.deepEqual(d.profile, profile);
  r = await fetch(base + "/api/account?action=profile", { method: "PUT", headers: H({ authorization: "Bearer good" }), body: JSON.stringify({ profile: { big: "x".repeat(30000) } }) });
  assert.equal(r.status, 400);
});

test("lookups and listening minutes are counted per device", async () => {
  usage.length = 0;
  let r = await fetch(base + "/api/spot", { method: "POST", headers: H({ "x-access-code": "abc" }), body: JSON.stringify({ segment: "hello Blackstone" }) });
  assert.equal(r.status, 200);
  await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(usage.length, 1);
  assert.equal(usage[0].p_device, DEV);
  assert.equal(usage[0].p_spots, 1);
  assert.ok(usage[0].p_cost > 0);
  r = await fetch(base + "/api/account?action=minutes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ minutes: 4.5, sessions: 1, deviceId: DEV, code: "abc" }) });
  assert.equal(r.status, 200);
  assert.equal(usage[1].p_minutes, 4.5);
  assert.equal(usage[1].p_sessions, 1);
  r = await fetch(base + "/api/account?action=minutes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ minutes: 1, deviceId: DEV, code: "wrong" }) });
  assert.equal(r.status, 401);
});

test("usage report is for admins only", async () => {
  let r = await fetch(base + "/api/account?action=usage", { headers: H({ authorization: "Bearer other" }) });
  assert.equal(r.status, 403);
  r = await fetch(base + "/api/account?action=usage", { headers: H({ authorization: "Bearer good" }) });
  const d = await r.json();
  assert.equal(d.people[0].lookups, 12);
});

test("after entering the code once while signed in, sign-in alone is enough", async () => {
  // A signed-in account without the code can't run lookups.
  let r = await fetch(base + "/api/spot", { method: "POST", headers: H({ authorization: "Bearer other" }), body: JSON.stringify({ segment: "hi" }) });
  assert.equal(r.status, 401);
  // The same account sends the code once with any account call...
  const d = await (await fetch(base + "/api/account?action=me", { headers: H({ authorization: "Bearer other", "x-access-code": "abc" }) })).json();
  assert.equal(d.member, true);
  // ...and from then on the sign-in is enough, on any device.
  r = await fetch(base + "/api/spot", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer other", "x-device-id": "another-device-1" }, body: JSON.stringify({ segment: "hi" }) });
  assert.equal(r.status, 200);
  r = await fetch(base + "/api/token", { headers: { authorization: "Bearer other" } });
  assert.notEqual(r.status, 401);
  // A wrong code doesn't make anyone a member.
  const w = await (await fetch(base + "/api/account?action=me", { headers: H({ authorization: "Bearer good", "x-access-code": "nope" }) })).json();
  assert.equal(w.member, false);
});

test("emails once when a signed-in person passes 3 listening hours in a day", async () => {
  emails.length = 0;
  const send = () => fetch(base + "/api/account?action=minutes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ minutes: 5, deviceId: DEV, code: "abc" }) });
  todayMinutes = 170; await send();
  assert.equal(emails.length, 0);
  todayMinutes = 182; await send();
  assert.equal(emails.length, 1);
  assert.equal(emails[0].auth, "Bearer re_test");
  assert.deepEqual(emails[0].body.to, ["alerts@example.com"]);
  assert.match(emails[0].body.subject, /jeff@example.com has listened 3\.0 hours today/);
  todayMinutes = 200; await send();
  assert.equal(emails.length, 1);
  // Devices nobody signed in on aren't metered per person.
  await fetch(base + "/api/account?action=minutes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ minutes: 5, deviceId: "unlinked-dev-9", code: "abc" }) });
  assert.equal(emails.length, 1);
});
