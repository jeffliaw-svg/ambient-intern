// Public settings the page needs at start-up: whether accounts are switched
// on (and the public login key), plus the rough location Vercel derives from
// the connection, so the app can offer it instead of asking.
import { sendJson } from "../lib/common.mjs";
import { supa } from "../lib/accounts.mjs";

function header(req, name) {
  const v = req.headers[name];
  try { return v ? decodeURIComponent(String(v)) : ""; } catch { return String(v || ""); }
}

export default async function handler(req, res) {
  const city = header(req, "x-vercel-ip-city");
  const region = header(req, "x-vercel-ip-country-region");
  const country = header(req, "x-vercel-ip-country");
  const guess = city ? [city, country === "US" ? region : country].filter(Boolean).join(", ") : "";
  sendJson(res, 200, {
    accounts: supa.enabled ? { url: supa.url, key: supa.anonKey } : null,
    location: guess,
  });
}
