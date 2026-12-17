// Account actions, all optional (they need Supabase; see README).
//   GET  ?action=me        who am I, and am I an admin
//   POST ?action=link      tie this device (and its past usage) to my account; returns my saved profile
//   GET  ?action=profile   my saved profile
//   PUT  ?action=profile   save my profile
//   POST ?action=minutes   add listening minutes for this device (needs the access code)
//   GET  ?action=usage     usage per person for the last 30 days (admins only)
import { checkAuth, readBody, sendJson } from "../lib/common.mjs";
import { addMember, checkListeningAlert, currentUser, db, deviceOf, isAdmin, isMember, supa, track } from "../lib/accounts.mjs";

const MAX_PROFILE_BYTES = 20000;

export default async function handler(req, res) {
  const action = new URL(req.url, "http://x").searchParams.get("action") || "";
  if (!supa.enabled) return sendJson(res, 404, { error: "Accounts are not set up on this server" });
  try {
    if (action === "minutes") {
      const body = req.method === "POST" ? await readBody(req) : {};
      // sendBeacon can't set headers, so the code may also come in the body.
      if (body.code && !req.headers["x-access-code"]) req.headers["x-access-code"] = String(body.code);
      if (body.token && !req.headers.authorization) req.headers.authorization = `Bearer ${body.token}`;
      if (!(await checkAuth(req, res))) return;
      const minutes = Math.min(Math.max(Number(body.minutes) || 0, 0), 120);
      const sessions = body.sessions ? 1 : 0;
      if (minutes || sessions) await track(req, { minutes, sessions }, body);
      if (minutes) await checkListeningAlert(deviceOf(req, body)).catch((e) => console.warn("Alert check failed:", e.message));
      return sendJson(res, 200, { ok: true });
    }

    const user = await currentUser(req);
    if (!user) return sendJson(res, 401, { error: "Please sign in again" });

    // Entering the right access code while signed in makes this account a member,
    // so it never needs the code again on any device.
    const codeOk = Boolean(process.env.ACCESS_CODE) && req.headers["x-access-code"] === process.env.ACCESS_CODE;
    if (codeOk && !(await isMember(user))) await addMember(user);
    const member = !process.env.ACCESS_CODE || codeOk || (await isMember(user));

    if (action === "me") return sendJson(res, 200, { email: user.email, admin: isAdmin(user), member });

    if (action === "link" && req.method === "POST") {
      const body = await readBody(req);
      const device = deviceOf(req, body);
      if (device) {
        await db("devices?on_conflict=device_id", {
          method: "POST", prefer: "resolution=merge-duplicates,return=minimal",
          body: { device_id: device, user_id: user.id, email: user.email, linked_at: new Date().toISOString() },
        });
      }
      return sendJson(res, 200, { email: user.email, admin: isAdmin(user), member, profile: await loadProfile(user) });
    }

    if (action === "profile" && req.method === "GET") return sendJson(res, 200, { profile: await loadProfile(user) });

    if (action === "profile" && (req.method === "PUT" || req.method === "POST")) {
      const body = await readBody(req);
      const profile = body.profile;
      if (!profile || typeof profile !== "object" || JSON.stringify(profile).length > MAX_PROFILE_BYTES) {
        return sendJson(res, 400, { error: "Profile missing or too large" });
      }
      await db("profiles?on_conflict=user_id", {
        method: "POST", prefer: "resolution=merge-duplicates,return=minimal",
        body: { user_id: user.id, email: user.email, profile, updated_at: new Date().toISOString() },
      });
      return sendJson(res, 200, { ok: true });
    }

    if (action === "usage") {
      if (!isAdmin(user)) return sendJson(res, 403, { error: "Only admins can see usage" });
      const rows = await db("usage_by_person?select=*&order=est_cost_usd.desc");
      const daily = await db(`usage_daily_by_person?select=*&day=gte.${new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)}&order=day.desc`);
      return sendJson(res, 200, { people: rows, daily });
    }

    sendJson(res, 400, { error: "Unknown action" });
  } catch (e) {
    sendJson(res, 500, { error: String(e.message || e) });
  }
}

async function loadProfile(user) {
  const rows = await db(`profiles?select=profile&user_id=eq.${encodeURIComponent(user.id)}`);
  return rows?.[0]?.profile || null;
}
