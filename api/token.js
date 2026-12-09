// Issues a short-lived Deepgram token so the browser can stream audio
// straight to Deepgram without ever seeing the real API key.
import { checkAuth, sendJson } from "../lib/common.mjs";

export default async function handler(req, res) {
  if (!checkAuth(req, res)) return;
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) return sendJson(res, 500, { error: "DEEPGRAM_API_KEY is not set" });
  try {
    const r = await fetch("https://api.deepgram.com/v1/auth/grant", {
      method: "POST",
      headers: { authorization: `Token ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ ttl_seconds: 60 }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) {
      return sendJson(res, 502, { error: `Deepgram token request failed (HTTP ${r.status})` });
    }
    sendJson(res, 200, { token: data.access_token, expires_in: data.expires_in });
  } catch (e) {
    sendJson(res, 502, { error: String(e.message || e) });
  }
}
