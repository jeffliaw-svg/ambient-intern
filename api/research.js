// Step 3: research one item. Streams a stub (search results) right away,
// then a short summary written by the fast model.
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { anthropic, checkAuth, readBody, sendJson, startStream, sourcesBlock, tokenCost, webSearch, PRICES, tokens } from "../lib/common.mjs";
import { track } from "../lib/accounts.mjs";

const MODEL = "claude-haiku-5-5";

export const RESEARCH_SYSTEM = `You write instant background notes for a live research assistant shown on a second screen during a conversation.
Using ONLY the numbered search results, write:
Line 1: a one-sentence identification (who/what it is), no heading.
Then 3 to 5 bullets starting with "- " with the most useful specific facts: for a person, current roles, companies founded, board seats, notable work, where based (city only); for a company, what it does, size, ownership, key people, market cap or valuation if given; for a product, price, key features and how it compares; for a term, what it means, pros and cons, typical cost.
Cite sources inline like [1]. Keep it under 90 words. Never include home addresses, phone numbers, emails or family details.
If the results are about several different people or things with this name, say which one is most likely given the conversation and add one bullet "- Also possible: ...".
If the results don't identify it, say so in one line.`;

const Variants = z.object({
  variants: z.array(z.object({
    name: z.string().describe("A likely correct spelling of the misheard name"),
    query: z.string().describe("Web search query for that spelling, with context words"),
  })),
});

export const RESPELL_SYSTEM = `A speech-to-text transcript produced a name that web search can't find, so it is probably misheard or misspelled.
Using how it sounds and the conversation context (employer, field, city), propose up to 3 likely correct spellings of the real name, most likely first.
Keep first names unless they are clearly wrong. Return an empty list if you have no good guess.`;

// True when the search results actually mention the name (its most distinctive word).
export function resultsMention(results, name) {
  const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
  if (!words.length) return results.length > 0;
  const hay = results.map((r) => `${r.title} ${r.url} ${r.snippet}`).join(" ").toLowerCase();
  const key = words.reduce((a, b) => (b.length > a.length ? b : a)); // longest word, usually the surname
  return hay.includes(key);
}

// When the first search misses, ask the fast model for alternate spellings and search them in parallel.
async function respell({ name, type, context }) {
  const msg = await anthropic.messages.parse({
    model: MODEL,
    max_tokens: 400,
    system: RESPELL_SYSTEM,
    output_config: { effort: "low", format: zodOutputFormat(Variants) },
    messages: [{ role: "user", content: `CONVERSATION: ${context.slice(-1200)}\n\nHEARD AS: ${name} (${type})` }],
  });
  let cost = tokenCost(MODEL, msg.usage);
  const variants = (msg.parsed_output?.variants || [])
    .filter((v) => v.name && v.name.toLowerCase() !== name.toLowerCase()).slice(0, 3);
  const found = await Promise.all(variants.map((v) => webSearch(v.query || v.name, 5).catch(() => [])));
  cost += PRICES.search * variants.length;
  const i = variants.findIndex((v, k) => resultsMention(found[k], v.name));
  return { cost, hit: i >= 0 ? { name: variants[i].name, results: found[i] } : null, tried: variants.map((v) => v.name) };
}

export const ANSWER_SYSTEM = `You answer questions asked out loud during a live conversation, shown instantly on a second screen.
Using ONLY the numbered search results (plus the conversation for context):
Line 1: the direct answer in one or two sentences, no heading, no preamble.
Then 2 to 4 bullets starting with "- " with the key supporting facts and numbers (dates, percentages, amounts).
Cite sources inline like [1]. Keep it under 100 words.
If the results only partly answer it, give the best answer they support and say briefly what's uncertain.
If they don't answer it, say so in one line.`;

export default async function handler(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "POST only" });
  if (!(await checkAuth(req, res))) return;
  const t0 = Date.now();
  const { name = "", type = "other", query = "", context = "", profile = "" } = await readBody(req);
  const send = startStream(res);
  let cost = 0;
  try {
    const isQuestion = type === "question";
    let results = await webSearch(query || name, isQuestion ? 6 : 5);
    const searchMs = Date.now() - t0;
    cost += PRICES.search;
    let respellMs = 0;
    let shownName = name;
    if (!isQuestion && !resultsMention(results, name)) {
      // Nothing about this name came back: it was probably misheard. Try other spellings.
      const tr = Date.now();
      const r = await respell({ name, type, context }).catch(() => null);
      respellMs = Date.now() - tr;
      if (r) {
        cost += r.cost;
        if (r.hit) {
          shownName = r.hit.name;
          results = r.hit.results;
          send({ stage: "renamed", name: shownName, heard: name, ms: Date.now() - t0 });
        }
      }
    }
    send({ stage: "sources", sources: results.map(({ title, url }) => ({ title, url })), ms: Date.now() - t0 });

    const stream = anthropic.messages.stream({
      model: MODEL,
      max_tokens: 700,
      system: isQuestion ? ANSWER_SYSTEM : RESEARCH_SYSTEM,
      output_config: { effort: "low" },
      messages: [{
        role: "user",
        content: [
          profile ? `ABOUT THE USER: ${profile.slice(0, 1500)}` : "",
          `CONVERSATION SO FAR: ${context.slice(-1500)}`,
          isQuestion ? `QUESTION: ${name}` : shownName !== name ? `ITEM: ${shownName} (${type}); speech recognition heard it as "${name}"` : `ITEM: ${name} (${type})`,
          `SEARCH RESULTS:\n${sourcesBlock(results)}`,
        ].filter(Boolean).join("\n\n"),
      }],
    });
    const tModel = Date.now();
    let first = true, firstTextMs = 0;
    for await (const ev of stream) {
      if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
        if (first) firstTextMs = Date.now() - tModel;
        send({ stage: "delta", text: ev.delta.text, ...(first ? { ms: Date.now() - t0 } : {}) });
        first = false;
      }
    }
    const final = await stream.finalMessage();
    cost += tokenCost(MODEL, final.usage);
    if (final.stop_reason === "refusal") send({ stage: "delta", text: "\n(The model declined to summarize this one.)" });
    console.log(JSON.stringify({ usage: "research", type, respelled: shownName !== name, cost, ms: Date.now() - t0, searchMs, respellMs, firstTextMs, ...tokens(final.usage) }));
    track(req, { lookups: 1, cost });
    send({ stage: "done", cost, ms: Date.now() - t0 });
  } catch (e) {
    send({ stage: "error", error: String(e.message || e), cost });
  }
  res.end();
}
