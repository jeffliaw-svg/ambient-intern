// Shared helpers for the API routes: auth, body parsing, web search, pricing.
import Anthropic from "@anthropic-ai/sdk";
import { currentUser, isMember } from "./accounts.mjs";

export const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY

// $ per 1M tokens (Anthropic price list, Nov 2026) and per search (Brave).
export const PRICES = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  "claude-sonnet-5-5": { in: 2.0, out: 10.0 },
  // Serper (Google results) ~$1/1k at the starter pack; Brave $5/1k.
  get search() { return process.env.SERPER_API_KEY ? 0.001 : 0.005; },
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

// Token counts for the usage log (numbers only, never content).
export function tokens(usage) {
  if (!usage) return {};
  return {
    inTok: usage.input_tokens || 0,
    outTok: usage.output_tokens || 0,
    cacheReadTok: usage.cache_read_input_tokens || 0,
    cacheWriteTok: usage.cache_creation_input_tokens || 0,
  };
}

// Simple shared passcode so a public URL can't spend the API keys.
// Someone who entered the code once while signed in is a member, and their
// sign-in alone is enough from then on, on any device.
export async function checkAuth(req, res) {
  const expected = process.env.ACCESS_CODE;
  if (!expected) return true; // local use without a passcode
  const got = req.headers["x-access-code"];
  if (got && got === expected) return true;
  if (await isMember(await currentUser(req).catch(() => null)).catch(() => false)) return true;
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

// Search via Serper (Google results, cheaper) when SERPER_API_KEY is set,
// falling back to Brave if Serper is missing or fails.
export async function webSearch(query, count = 5) {
  if (process.env.SERPER_API_KEY) {
    try { return await serperSearch(query, count); }
    catch (e) { if (!process.env.BRAVE_API_KEY) throw e; console.warn("Serper failed, using Brave:", e.message); }
  }
  return braveSearch(query, count);
}

async function serperSearch(query, count) {
  const r = await fetch(process.env.SERPER_ENDPOINT || "https://google.serper.dev/search", {
    method: "POST",
    headers: { "x-api-key": process.env.SERPER_API_KEY.trim(), "content-type": "application/json" },
    body: JSON.stringify({ q: query, num: Math.min(10, Math.max(count, 5)) }),
  });
  if (!r.ok) throw new Error(`Search failed: HTTP ${r.status}`);
  const data = await r.json();
  const out = [];
  // Google's direct answer / knowledge panel, when present, is the most useful single result.
  const ab = data.answerBox;
  if (ab && (ab.answer || ab.snippet) && ab.link) out.push({ title: ab.title || query, url: ab.link, snippet: [ab.answer, ab.snippet].filter(Boolean).join(" ") });
  const kg = data.knowledgeGraph;
  if (kg && kg.description && (kg.descriptionLink || kg.website)) {
    const attrs = Object.entries(kg.attributes || {}).slice(0, 6).map(([k, v]) => `${k}: ${v}`).join("; ");
    out.push({ title: kg.title || query, url: kg.descriptionLink || kg.website, snippet: [kg.type, kg.description, attrs].filter(Boolean).join(". ") });
  }
  for (const x of data.organic || []) out.push({ title: x.title, url: x.link, snippet: stripTags([x.snippet, x.date].filter(Boolean).join(" ")).slice(0, 700) });
  const seen = new Set();
  return out.filter((x) => x.url && !seen.has(x.url) && seen.add(x.url)).slice(0, count);
}

async function braveSearch(query, count) {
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
