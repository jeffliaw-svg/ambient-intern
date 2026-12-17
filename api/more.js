// "More" button: a deeper profile from several searches and a stronger model.
import { anthropic, checkAuth, readBody, sendJson, startStream, sourcesBlock, tokenCost, webSearch, PRICES, tokens } from "../lib/common.mjs";
import { track } from "../lib/accounts.mjs";

const MODEL = "claude-sonnet-5-5";

const MORE_SYSTEM = `You are a sharp research analyst briefing the user in real time. Using ONLY the numbered search results, write a deeper profile of the item in under 220 words: a two-sentence overview, then short sections with bold labels for the most decision-useful facts (for a person: career, companies and boards, notable deals or work, public commentary; for a company: business, scale, ownership, leadership, competitors, recent news; for a product or term: how it works, pros and cons, cost, alternatives). Tailor emphasis to the user and the conversation. Cite inline like [3]. Never include home addresses, phone numbers, emails or family details. Flag uncertainty when sources conflict or may be about a different person with the same name.
If the item is a QUESTION, instead give a fuller answer: the direct answer first, then the main drivers or reasons with numbers, then the counterpoints or risks.`;

export default async function handler(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "POST only" });
  if (!(await checkAuth(req, res))) return;
  const t0 = Date.now();
  const { name = "", type = "other", query = "", context = "", profile = "" } = await readBody(req);
  const send = startStream(res);
  let cost = 0;
  try {
    const q = query || name;
    const extra = type === "person" ? `${q} career board founder` : type === "company" ? `${q} revenue ownership competitors` : type === "question" ? `${q} analysis explained` : `${q} review pros cons`;
    const batches = await Promise.all([webSearch(q, 6), webSearch(extra, 6), webSearch(`${q} news`, 4)]);
    const searchMs = Date.now() - t0;
    cost += 3 * PRICES.search;
    const seen = new Set();
    const results = batches.flat().filter((r) => !seen.has(r.url) && seen.add(r.url)).slice(0, 12);
    send({ stage: "sources", sources: results.map(({ title, url }) => ({ title, url })) });

    // Server-side fallback: if the model declines, the API retries on a fallback model.
    const stream = anthropic.beta.messages.stream({
      model: MODEL,
      max_tokens: 2000,
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: MORE_SYSTEM,
      messages: [{
        role: "user",
        content: [
          profile ? `ABOUT THE USER: ${profile.slice(0, 1500)}` : "",
          `CONVERSATION SO FAR: ${context.slice(-2500)}`,
          type === "question" ? `QUESTION: ${name}` : `ITEM: ${name} (${type})`,
          `SEARCH RESULTS:\n${sourcesBlock(results)}`,
        ].filter(Boolean).join("\n\n"),
      }],
    });
    const tModel = Date.now();
    let firstTextMs = 0;
    for await (const ev of stream) {
      if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
        if (!firstTextMs) firstTextMs = Date.now() - tModel;
        send({ stage: "delta", text: ev.delta.text });
      }
    }
    const final = await stream.finalMessage();
    cost += tokenCost(MODEL, final.usage);
    if (final.stop_reason === "refusal") send({ stage: "delta", text: "\n(The model declined to write this one.)" });
    console.log(JSON.stringify({ usage: "more", type, cost, ms: Date.now() - t0, searchMs, firstTextMs, ...tokens(final.usage) }));
    track(req, { deeper: 1, cost });
    send({ stage: "done", cost, ms: Date.now() - t0 });
  } catch (e) {
    send({ stage: "error", error: String(e.message || e), cost });
  }
  res.end();
}
