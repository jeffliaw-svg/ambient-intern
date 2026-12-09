// Shared helpers for the API routes: auth, body parsing, web search, pricing.
import Anthropic from "@anthropic-ai/sdk";

export const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY

// $ per 1M tokens (Anthropic price list, Nov 2026) and per search (Brave).
export const PRICES = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  "claude-sonnet-5-5": { in: 2.0, out: 10.0 },
  search: 0.005,
};

export function tokenCost(model, usage) {
  const p = PRICES[model];
  if (!p || !usage) return 0;
  const input =
    (usage.input_tokens || 0) +
    (usage.cache_creation_input_tokens || 0) * 1.25 +
    (usage.cache_read_input_tokens || 0) * 0.1;
  return (input * p.in + (usage.output_tokens || 0) * p.out) / 1e6;
}

// Simple shared passcode so a public URL can't spend the API keys.
export function checkAuth(req, res) {
  const expected = process.env.ACCESS_CODE;
  if (!expected) return true; // local use without a passcode
  const got = req.headers["x-access-code"];
  if (got && got === expected) return true;
  sendJson(res, 401, { error: "Wrong or missing access code" });
  return false;
}

export async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body; // Vercel parses JSON
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

export function sendJson(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}

// Newline-delimited JSON streaming, so the page can draw partial results.
export function startStream(res) {
  res.writeHead(200, {
    "content-type": "application/x-ndjson",
    "cache-control": "no-store",
    "x-accel-buffering": "no",
  });
  return (obj) => res.write(JSON.stringify(obj) + "\n");
}

export async function webSearch(query, count = 5) {
  const key = process.env.BRAVE_API_KEY;
  if (!key) throw new Error("BRAVE_API_KEY is not set");
  const url = new URL(process.env.BRAVE_ENDPOINT || "https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(count));
  const r = await fetch(url, {
    headers: { accept: "application/json", "x-subscription-token": key },
  });
  if (!r.ok) throw new Error(`Search failed: HTTP ${r.status}`);
  const data = await r.json();
  return (data.web?.results || []).slice(0, count).map((x) => ({
    title: x.title,
    url: x.url,
    snippet: stripTags(
      [x.description, ...(x.extra_snippets || [])].filter(Boolean).join(" ")
    ).slice(0, 700),
  }));
}

function stripTags(s) {
  return String(s || "").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'");
}

export function sourcesBlock(results) {
  return results
    .map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`)
    .join("\n\n");
}
