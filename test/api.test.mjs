// End-to-end test of the API routes against fake Anthropic and search servers.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";

let fake, app, base, calls = [];

function sse(res, events) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end();
}

before(async () => {
  fake = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    calls.push({ url: req.url, body, headers: req.headers });
    if (req.url.startsWith("/brave") && req.url.includes("Surapeni")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ web: { results: [
        { title: "Raj Surapeni - Blackstone", url: "https://www.blackstone.com/people/raj-surapeni/", description: "Managing Director" },
      ] } }));
    }
    if (req.url.startsWith("/brave")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ web: { results: [
        { title: "Cologuard - Exact Sciences", url: "https://www.cologuard.com/", description: "A <strong>stool DNA</strong> test" },
        { title: "Cologuard vs colonoscopy", url: "https://example.org/compare", description: "Pros and cons" },
      ] } }));
    }
    if (req.url.startsWith("/v1/messages")) {
      const usage = { input_tokens: 1000, output_tokens: 100 };
      if (body.stream) {
        return sse(res, [
          { type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } } },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Cologuard is a stool DNA test [1].\n" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "- Less invasive than colonoscopy [2]" } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 100 } },
          { type: "message_stop" },
        ]);
      }
      res.writeHead(200, { "content-type": "application/json" });
      if (JSON.stringify(body.system || "").includes("misheard")) {
        return res.end(JSON.stringify({
          id: "m3", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", stop_sequence: null, usage,
          content: [{ type: "text", text: JSON.stringify({ variants: [
            { name: "Raj Suryapeni", query: "Raj Suryapeni Blackstone" },
            { name: "Raj Surapeni", query: "Raj Surapeni Blackstone" },
          ] }) }],
        }));
      }
      return res.end(JSON.stringify({
        id: "m2", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", stop_sequence: null, usage,
        content: [{ type: "text", text: JSON.stringify({ entities: [
          { name: "Cologuard", heard: "Cologuard", type: "product", query: "Cologuard stool DNA test", importance: 5 },
          { name: "Already Seen", heard: "already seen", type: "person", query: "x", importance: 2 },
        ], questions: [{ question: "How accurate is Cologuard?", query: "Cologuard accuracy", importance: 4 }] }) }],
      }));
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => fake.listen(0, r));
  const fport = fake.address().port;
  app = spawn(process.execPath, ["dev-server.mjs"], {
    env: { ...process.env, PORT: "3199", ACCESS_CODE: "abc", ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: `http://127.0.0.1:${fport}`, BRAVE_API_KEY: "test", BRAVE_ENDPOINT: `http://127.0.0.1:${fport}/brave` },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((r) => app.stdout.once("data", r));
  base = "http://127.0.0.1:3199";
});
after(() => { app?.kill(); fake?.close(); });

const H = { "content-type": "application/json", "x-access-code": "abc" };

test("rejects a wrong access code", async () => {
  const r = await fetch(base + "/api/spot", { method: "POST", headers: { ...H, "x-access-code": "nope" }, body: "{}" });
  assert.equal(r.status, 401);
});

test("spot returns entities, drops already-known ones, and reports cost", async () => {
  const r = await fetch(base + "/api/spot", { method: "POST", headers: H, body: JSON.stringify({ segment: "he said it beats Cologuard", context: "colonoscopy chat", known: ["already seen"] }) });
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.deepEqual(d.entities.map((e) => e.name), ["Cologuard"]);
  assert.deepEqual(d.questions.map((q) => q.question), ["How accurate is Cologuard?"]);
  assert.ok(d.cost > 0);
  const call = calls.findLast((c) => c.url.startsWith("/v1/messages"));
  assert.equal(call.body.model, "claude-haiku-5-5");
  assert.equal(call.body.output_config.effort, "low");
  assert.equal(call.body.output_config.format.type, "json_schema");
});

test("research streams sources, text deltas, then done", async () => {
  const r = await fetch(base + "/api/research", { method: "POST", headers: H, body: JSON.stringify({ name: "Cologuard", heard: "Cologuard", type: "product", query: "Cologuard stool DNA test", importance: 5 }) });
  const lines = (await r.text()).trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines[0].stage, "sources");
  assert.equal(lines[0].sources[0].url, "https://www.cologuard.com/");
  const text = lines.filter((l) => l.stage === "delta").map((l) => l.text).join("");
  assert.match(text, /stool DNA/);
  const done = lines.at(-1);
  assert.equal(done.stage, "done");
  assert.ok(Math.abs(done.cost - (0.005 + (1000 * 0.1 + 100 * 0.5) / 1e6)) < 1e-9);
  const search = calls.findLast((c) => c.url.startsWith("/brave"));
  assert.equal(new URL(search.url, "http://x").searchParams.get("q"), "Cologuard stool DNA test");
});

test("more uses Sonnet with server-side fallback and three searches", async () => {
  const before = calls.filter((c) => c.url.startsWith("/brave")).length;
  const r = await fetch(base + "/api/more", { method: "POST", headers: H, body: JSON.stringify({ name: "Cologuard", heard: "Cologuard", type: "product" }) });
  const lines = (await r.text()).trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.at(-1).stage, "done", JSON.stringify(lines.at(-1)));
  assert.equal(calls.filter((c) => c.url.startsWith("/brave")).length - before, 3);
  const call = calls.findLast((c) => c.url.startsWith("/v1/messages"));
  assert.equal(call.body.model, "claude-sonnet-5-5");
  assert.equal(call.body.fallbacks, "default");
  assert.match(call.headers["anthropic-beta"] || "", /server-side-fallback-2026-07-01/);
});

test("research retries alternate spellings when the name isn't found", async () => {
  calls.length = 0;
  const r = await fetch(`${base}/api/research`, { method: "POST", headers: { "content-type": "application/json", "x-access-code": "abc" },
    body: JSON.stringify({ name: "Raj Suryapini", type: "person", query: "Raj Suryapini Blackstone", context: "I met Raj Suryapini from Blackstone" }) });
  const lines = (await r.text()).trim().split("\n").map((l) => JSON.parse(l));
  const renamed = lines.find((l) => l.stage === "renamed");
  assert.equal(renamed?.name, "Raj Surapeni");
  assert.equal(renamed?.heard, "Raj Suryapini");
  const src = lines.find((l) => l.stage === "sources");
  assert.match(src.sources[0].url, /raj-surapeni/);
  assert.equal(calls.filter((c) => c.url.startsWith("/brave")).length, 3);
  assert.ok(lines.at(-1).stage === "done");
});

test("research does not respell when results mention the name", async () => {
  calls.length = 0;
  await (await fetch(`${base}/api/research`, { method: "POST", headers: { "content-type": "application/json", "x-access-code": "abc" },
    body: JSON.stringify({ name: "Cologuard", heard: "Cologuard", type: "product", query: "Cologuard" }) })).text();
  assert.equal(calls.filter((c) => c.url.startsWith("/brave")).length, 1);
  assert.equal(calls.filter((c) => c.url.startsWith("/v1/messages")).length, 1);
});

test("questions get an answer-first prompt and no respelling", async () => {
  calls.length = 0;
  const r = await fetch(`${base}/api/research`, { method: "POST", headers: { "content-type": "application/json", "x-access-code": "abc" },
    body: JSON.stringify({ name: "Why has Palo Alto Networks stock risen so much?", type: "question", query: "Palo Alto Networks stock rise reasons" }) });
  const lines = (await r.text()).trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(!lines.some((l) => l.stage === "renamed"));
  const llm = calls.filter((c) => c.url.startsWith("/v1/messages"));
  assert.equal(llm.length, 1);
  assert.match(JSON.stringify(llm[0].body.system), /direct answer/);
  assert.match(JSON.stringify(llm[0].body.messages), /QUESTION: Why has Palo Alto/);
});

test("Serper is used when SERPER_API_KEY is set, with answer box first", async () => {
  const { webSearch, PRICES } = await import("../lib/common.mjs");
  const srv = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    assert.equal(req.headers["x-api-key"], "sk");
    assert.equal(JSON.parse(raw).q, "Blackstone AUM");
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ answerBox: { title: "AUM", answer: "$1.2 trillion", link: "https://blackstone.com/aum" },
      organic: [{ title: "Blackstone", link: "https://blackstone.com", snippet: "Asset manager" }, { title: "Dup", link: "https://blackstone.com/aum", snippet: "x" }] }));
  });
  await new Promise((r) => srv.listen(0, r));
  process.env.SERPER_API_KEY = "sk"; process.env.SERPER_ENDPOINT = `http://127.0.0.1:${srv.address().port}`;
  try {
    const out = await webSearch("Blackstone AUM", 5);
    assert.deepEqual(out.map((x) => x.url), ["https://blackstone.com/aum", "https://blackstone.com"]);
    assert.match(out[0].snippet, /1\.2 trillion/);
    assert.equal(PRICES.search, 0.001);
  } finally { delete process.env.SERPER_API_KEY; delete process.env.SERPER_ENDPOINT; srv.close(); }
  assert.equal(PRICES.search, 0.005);
});
