// Issues a short-lived Deepgram token so the browser can stream audio
// straight to Deepgram without ever seeing the real API key.
import { checkAuth, sendJson } from "../lib/common.mjs";

export default async function handler(req, res) {
  if (!(await checkAuth(req, res))) return;
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) return sendJson(res, 500, { error: "DEEPGRAM_API_KEY is not set", code: "deepgram_missing" });
  try {
    const r = await fetch("https://api.deepgram.com/v1/auth/grant", {
      method: "POST",
      headers: { authorization: `Token ${key.trim()}`, "content-type": "application/json" },
      body: JSON.stringify({ ttl_seconds: 60 }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) {
      const detail = data.err_msg || data.message || data.reason || "";
      console.error("Deepgram grant failed", r.status, JSON.stringify(data).slice(0, 300));
      const code = r.status === 403 ? "deepgram_forbidden" : r.status === 401 ? "deepgram_unauthorized" : "deepgram_error";
      return sendJson(res, 502, { error: `Deepgram token request failed (HTTP ${r.status})${detail ? ": " + detail : ""}`, code });
    }
    console.log(JSON.stringify({ usage: "listen_start" }));
    sendJson(res, 200, { token: data.access_token, expires_in: data.expires_in });
  } catch (e) {
    sendJson(res, 502, { error: String(e.message || e), code: "deepgram_error" });
  }
}
