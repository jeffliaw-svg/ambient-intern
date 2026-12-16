// Step 2 of the pipeline: find what in the newest bit of speech is worth
// researching. Uses the cheapest, fastest model at low effort.
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { anthropic, checkAuth, readBody, sendJson, tokenCost, tokens } from "../lib/common.mjs";

const MODEL = "claude-haiku-5-5";

const Spotted = z.object({
  entities: z.array(
    z.object({
      name: z.string().describe("The name as it should be displayed, spelling corrected if obvious"),
      heard: z.string().describe("The same name copied exactly as it appears in the NEW SEGMENT, misspellings and all"),
      type: z.enum(["person", "company", "organization", "product", "place", "event", "media", "term", "other"]),
      query: z.string().describe("A web search query that will find this specific thing, using context to disambiguate"),
      importance: z.number().int().describe("1 to 5, how much this listener would want a card on it right now (see rubric)"),
    })
  ),
  questions: z.array(
    z.object({
      question: z.string().describe("The question, rewritten as one complete, self-contained question"),
      query: z.string().describe("A web search query that will find the answer"),
      importance: z.number().int().describe("1 to 5, how much this listener would want the answer right now (see rubric)"),
    })
  ).describe("Explicit questions asked out loud in the NEW SEGMENT"),
});

export const SPOT_SYSTEM = `You are the spotter for a live research assistant. The user is listening to a conversation; a transcript streams in.
From the NEW SEGMENT only, list every proper noun or unfamiliar term the user might want instant background on: people, companies, organizations, products, places, events, books/films/songs, and specialized terms (medical, financial, technical).
Be generous: when in doubt, include it. Skip only filler, the user's own name, generic words, days, months, and anything in ALREADY COVERED.
The transcript comes from speech recognition, so names may be misspelled; correct the display name when the right spelling is obvious from context.
Also list every explicit question someone asks out loud in the NEW SEGMENT that could be answered with facts (for example "why has Palo Alto's stock run so much?" or "how big is Blackstone's credit business?"). Speech recognition may split a question across lines, so use the recent conversation to complete it, and resolve pronouns so the question stands on its own. Skip small talk ("how are you?") and questions already in ALREADY COVERED.
For each item write a search query that pins down the specific thing, adding context words from the conversation (for example an organization or city mentioned nearby) so a common name finds the right person.
Rate every item's importance from 1 to 5. The app shows only the higher-rated items when the user wants less information, so rate honestly:
5 = central to what is being discussed and something this listener likely doesn't know well (a company being pitched, a person being evaluated, a direct factual question about the topic at hand).
4 = clearly relevant and specific; a card would probably help.
3 = relevant but secondary, or fairly well known.
2 = a passing mention, an aside, or something most listeners already know.
1 = household names (Apple, Google, New York), generic terms, or barely related.
Use ABOUT THE USER to judge what this listener already knows and cares about.`;

// Importance drives the app's sensitivity setting; keep it a whole number from 1 to 5.
export function rated(item) {
  const n = Math.round(Number(item.importance));
  return { ...item, importance: Number.isFinite(n) ? Math.min(5, Math.max(1, n)) : 3 };
}

export default async function handler(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "POST only" });
  if (!checkAuth(req, res)) return;
  const t0 = Date.now();
  try {
    const { segment = "", context = "", known = [], profile = "", queuedMs = 0 } = await readBody(req);
    if (!segment.trim()) return sendJson(res, 200, { entities: [], cost: 0, ms: 0 });
    const user = [
      profile ? `ABOUT THE USER: ${profile.slice(0, 1500)}` : "",
      `RECENT CONVERSATION (for context): ${context.slice(-2500)}`,
      `ALREADY COVERED: ${known.slice(-80).join(", ") || "(none)"}`,
      `NEW SEGMENT: ${segment}`,
    ].filter(Boolean).join("\n\n");
    const msg = await anthropic.messages.parse({
      model: MODEL,
      max_tokens: 1024,
      system: SPOT_SYSTEM,
      output_config: { effort: "low", format: zodOutputFormat(Spotted) },
      messages: [{ role: "user", content: user }],
    });
    const knownSet = new Set(known.map((k) => k.toLowerCase()));
    const entities = (msg.parsed_output?.entities || []).filter(
      (e) => e.name && !knownSet.has(e.name.toLowerCase())
    ).map(rated);
    const questions = (msg.parsed_output?.questions || []).filter(
      (q) => q.question && !knownSet.has(q.question.toLowerCase())
    ).map(rated);
    const cost = tokenCost(MODEL, msg.usage);
    console.log(JSON.stringify({ usage: "spot", words: segment.split(/\s+/).length, cards: entities.length + questions.length, cost, ms: Date.now() - t0, queuedMs: Math.max(0, Math.round(Number(queuedMs) || 0)), ...tokens(msg.usage) }));
    sendJson(res, 200, { entities, questions, cost, ms: Date.now() - t0 });
  } catch (e) {
    sendJson(res, 500, { error: String(e.message || e) });
  }
}
