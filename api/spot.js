// Step 2 of the pipeline: find what in the newest bit of speech is worth
// researching. Uses the cheapest, fastest model at low effort.
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { anthropic, checkAuth, readBody, sendJson, tokenCost } from "../lib/common.mjs";

const MODEL = "claude-haiku-5-5";

const Spotted = z.object({
  entities: z.array(
    z.object({
      name: z.string().describe("The name as it should be displayed, spelling corrected if obvious"),
      type: z.enum(["person", "company", "organization", "product", "place", "event", "media", "term", "other"]),
      query: z.string().describe("A web search query that will find this specific thing, using context to disambiguate"),
    })
  ),
});

export const SPOT_SYSTEM = `You are the spotter for a live research assistant. The user is listening to a conversation; a transcript streams in.
From the NEW SEGMENT only, list every proper noun or unfamiliar term the user might want instant background on: people, companies, organizations, products, places, events, books/films/songs, and specialized terms (medical, financial, technical).
Be generous: when in doubt, include it. Skip only filler, the user's own name, generic words, days, months, and anything in ALREADY COVERED.
The transcript comes from speech recognition, so names may be misspelled; correct the display name when the right spelling is obvious from context.
For each item write a search query that pins down the specific thing, adding context words from the conversation (for example an organization or city mentioned nearby) so a common name finds the right person.`;

export default async function handler(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "POST only" });
  if (!checkAuth(req, res)) return;
  const t0 = Date.now();
  try {
    const { segment = "", context = "", known = [], profile = "" } = await readBody(req);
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
    );
    sendJson(res, 200, { entities, cost: tokenCost(MODEL, msg.usage), ms: Date.now() - t0 });
  } catch (e) {
    sendJson(res, 500, { error: String(e.message || e) });
  }
}
