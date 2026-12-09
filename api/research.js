// Step 3: research one item. Streams a stub (search results) right away,
// then a short summary written by the fast model.
import { anthropic, checkAuth, readBody, sendJson, startStream, sourcesBlock, tokenCost, webSearch, PRICES } from "../lib/common.mjs";

const MODEL = "claude-haiku-5-5";

export const RESEARCH_SYSTEM = `You write instant background notes for a live research assistant shown on a second screen during a conversation.
Using ONLY the numbered search results, write:
Line 1: a one-sentence identification (who/what it is), no heading.
Then 3 to 5 bullets starting with "- " with the most useful specific facts: for a person, current roles, companies founded, board seats, notable work, where based (city only); for a company, what it does, size, ownership, key people, market cap or valuation if given; for a product, price, key features and how it compares; for a term, what it means, pros and cons, typical cost.
Cite sources inline like [1]. Keep it under 90 words. Never include home addresses, phone numbers, emails or family details.
If the results are about several different people or things with this name, say which one is most likely given the conversation and add one bullet "- Also possible: ...".
If the results don't identify it, say so in one line.`;

export default async function handler(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "POST only" });
  if (!checkAuth(req, res)) return;
  const t0 = Date.now();
  const { name = "", type = "other", query = "", context = "", profile = "" } = await readBody(req);
  const send = startStream(res);
  let cost = 0;
  try {
    const results = await webSearch(query || name, 5);
    cost += PRICES.search;
    send({ stage: "sources", sources: results.map(({ title, url }) => ({ title, url })), ms: Date.now() - t0 });

    const stream = anthropic.messages.stream({
      model: MODEL,
      max_tokens: 700,
      system: RESEARCH_SYSTEM,
      output_config: { effort: "low" },
      messages: [{
        role: "user",
        content: [
          profile ? `ABOUT THE USER: ${profile.slice(0, 1500)}` : "",
          `CONVERSATION SO FAR: ${context.slice(-1500)}`,
          `ITEM: ${name} (${type})`,
          `SEARCH RESULTS:\n${sourcesBlock(results)}`,
        ].filter(Boolean).join("\n\n"),
      }],
    });
    let first = true;
    for await (const ev of stream) {
      if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
        send({ stage: "delta", text: ev.delta.text, ...(first ? { ms: Date.now() - t0 } : {}) });
        first = false;
      }
    }
    const final = await stream.finalMessage();
    cost += tokenCost(MODEL, final.usage);
    if (final.stop_reason === "refusal") send({ stage: "delta", text: "\n(The model declined to summarize this one.)" });
    send({ stage: "done", cost, ms: Date.now() - t0 });
  } catch (e) {
    send({ stage: "error", error: String(e.message || e), cost });
  }
  res.end();
}
