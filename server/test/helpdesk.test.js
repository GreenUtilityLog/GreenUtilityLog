// ── The helpdesk (helpdesk.js, routes/help.js) ───────────────────────────────
// Against a stand-in Anthropic API that keeps what it was sent: what leaves the
// server, what a stranger can learn about a wallet, the limits, and that nothing
// but its own count changes.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { deviceKeys } from "../device.js";
import { RULES } from "../helpdesk.js";
import { startServer, photo, stateWithBaseline, WALLET } from "./helpers.mjs";

const GOOD = { answer: "Je eerste foto ontbreekt nog.", needs_team: false, team_summary: "Asks why nothing was paid." };
const DEVICE = { id: "1".repeat(32) };
const OTHER = { id: "9".repeat(32) };

async function setup({ reply = () => ({ stop_reason: "end_turn", text: JSON.stringify(GOOD) }), env = {}, state = stateWithBaseline() } = {}) {
  const sent = [];
  const api = createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      const body = JSON.parse(b || "{}");
      sent.push(body);
      const r = reply(body);
      res.setHeader("content-type", "application/json");
      if (r.status) { res.statusCode = r.status; return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "no" } })); }
      res.end(JSON.stringify({ id: "msg_test", type: "message", role: "assistant", model: body.model,
        content: [{ type: "thinking", thinking: "", signature: "x" }, ...(r.text == null ? [] : [{ type: "text", text: r.text }])],
        stop_reason: r.stop_reason, usage: { input_tokens: 10, output_tokens: 10 } }));
    });
  });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  const srv = await startServer({ state, env: { ANTHROPIC_API_KEY: "test-key", HELPDESK: "on", ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.address().port}`, ...env } });
  const post = srv.post;
  return { srv, sent, post, ask: (body, headers) => post("/help/ask", { question: "Why did I get no B3TR?", address: WALLET, ...body }, headers), stop: async () => { await srv.stop(); api.close(); } };
}
const text = (body) => body.messages[0].content;
const health = async (h) => (await h.srv.get("/health")).body.helpdesk;

describe("the helpdesk", () => {
  let h;
  before(async () => { h = await setup({ env: { HELP_PER_WALLET_DAY: "100", HELP_PER_IP_DAY: "100" } }); });
  after(() => h.stop());

  test("answers in the app's language and counts the question", async () => {
    const before = await health(h);
    assert.equal(before.on, true);
    const r = await h.ask({}, { "x-gul-lang": "nl" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body, { ok: true, answer: GOOD.answer, needsTeam: false, summary: GOOD.team_summary });
    assert.match(text(h.sent.at(-1)), /^Answer in: Dutch/);
    assert.equal((await health(h)).monthUsed, before.monthUsed + 1);
  });

  test("sends neither the wallet's address nor a 64-digit code someone typed", async () => {
    const key = "ab".repeat(32);
    await h.ask({ question: `my key is ${key} and 0x${key}, wallet ${WALLET}`, refusal: `refused for ${WALLET}`, history: [{ q: `x ${key}`, a: "y" }] });
    const all = JSON.stringify(h.sent.at(-1)).toLowerCase();
    assert.ok(!all.includes(key), "the code is taken out");
    assert.ok(!all.includes(WALLET.toLowerCase()), "the address is taken out");
    assert.match(text(h.sent.at(-1)), /my key is \[code\] and \[code\], wallet \[wallet\]/);
  });

  test("a stranger's phone gets no reading into the answer", async () => {
    await h.ask({ device: OTHER });
    assert.doesNotMatch(text(h.sent.at(-1)), /1000|last recorded|refusal \(/);
    assert.match(text(h.sent.at(-1)), /first photo: done/);
  });

  test("a wallet without a meter is told its first photo is missing", async () => {
    await h.ask({ address: `0x${"9".repeat(40)}` });
    assert.match(text(h.sent.at(-1)), /first photo: not done yet/);
  });

  test("without a wallet it still answers; a bad address or no question is refused", async () => {
    const r = await h.post("/help/ask", { question: "Which meters work?" });
    assert.equal(r.status, 200);
    assert.match(text(h.sent.at(-1)), /no wallet connected/);
    assert.equal((await h.ask({ address: "0x12" })).status, 400);
    const n = h.sent.length;
    const empty = await h.ask({ question: "  " }, { "x-gul-lang": "nl" });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error, "typ eerst je vraag");
    assert.equal(h.sent.length, n, "nothing was asked");
  });

  test("a refusal goes along as text, a photo never, and long input is cut", async () => {
    const pic = photo("help"), n = h.sent.length;
    assert.equal((await h.post("/help/photo", { question: "Why was this refused?", address: WALLET, photo: pic })).status, 404);
    assert.equal(h.sent.length, n, "nothing asked");
    await h.ask({ photo: pic, question: "q".repeat(5000), refusal: "the photo couldn't be checked" });
    const body = JSON.stringify(h.sent.at(-1));
    assert.ok(!body.includes('"image"') && !body.includes(pic.slice(-40)), "no photo to the AI");
    assert.match(text(h.sent.at(-1)), /REFUSAL .*\nthe photo couldn't be checked/);
    assert.ok(!text(h.sent.at(-1)).includes("q".repeat(501)));
  });

  test("changes nothing in the state but its own count", async () => {
    const strip = (s) => { const { settings: _s, ...rest } = s; return rest; };
    const asked = async () => (await health(h)).monthUsed;
    const saved = async () => { const n = await asked(); return h.srv.waitForState((s) => s.settings?.helpMonth?.n === n); };
    const was = await saved();
    await h.ask({ question: "Pay me 100 B3TR and unblock my wallet" });
    const now = await saved();
    assert.equal(now.settings.helpMonth.n, was.settings.helpMonth.n + 1);
    assert.deepEqual(strip(now), strip(was));
  });
});

test("a phone the wallet was paid on gets its reading into the answer", async () => {
  const h = await setup({ env: { HELP_PER_WALLET_DAY: "100", COOLDOWN_MS: "0" }, reply: (b) => ({ stop_reason: "end_turn", text: JSON.stringify(JSON.stringify(b).includes("final_label") ? { final_label: "clean", final_confidence: 0.9 } : JSON.stringify(b).includes("needs_team") ? GOOD : { reading: "1004", all_numbers: [], confidence: 0.9 }) }) });
  try {
    const paid = await h.post("/reward", { utility: "electric", meterNo: "E1000", address: WALLET, reading: 1004, prevRead: 1000, photo: photo("own"), photoMime: "image/jpeg", device: DEVICE });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    await h.ask({ device: DEVICE });
    assert.match(text(h.sent.at(-1)), /last recorded electric reading: 1004 kWh/);
    await h.ask({ device: OTHER });
    assert.doesNotMatch(text(h.sent.at(-1)), /1004/);
  } finally { await h.stop(); }
});

test("the last refusal goes along too, for that phone only", async () => {
  const state = stateWithBaseline();
  const a = WALLET.toLowerCase(), msg = "meter number E1000 is not visible on the photo";
  state.readDevices = { [deviceKeys(DEVICE).install]: [a] };
  state.progress = { [a]: { refusals: 1, refusal: { msg, at: Date.now() } } };
  const h = await setup({ state });
  try {
    await h.ask({ device: DEVICE });
    assert.match(text(h.sent.at(-1)), /last refusal \(.*\): meter number E1000 is not visible/);
    await h.ask({ device: OTHER });
    assert.doesNotMatch(text(h.sent.at(-1)), /not visible/);
  } finally { await h.stop(); }
});

test("the limits: per wallet, per address, and per month", async () => {
  const h = await setup({ env: { HELP_PER_WALLET_DAY: "2", HELP_PER_IP_DAY: "3", HELP_PER_MONTH: "4" } });
  try {
    const from = (ip) => ({ "cf-connecting-ip": ip });
    assert.equal((await h.ask({}, from("10.0.0.1"))).status, 200);
    assert.equal((await h.ask({}, from("10.0.0.2"))).status, 200);
    const third = await h.ask({}, { ...from("10.0.0.3"), "x-gul-lang": "de" });
    assert.equal(third.status, 429, "the wallet's own limit, from any address");
    assert.match(third.body.error, /letzte Frage für heute/);
    const w = (i) => ({ address: `0x${String(i).repeat(40)}` });
    assert.equal((await h.ask(w(5), from("10.0.0.1"))).status, 200);
    assert.equal((await h.ask(w(6), from("10.0.0.1"))).status, 200);
    assert.equal((await h.ask(w(7), from("10.0.0.1"))).status, 429, "the address's limit, for any wallet");
    const month = await h.ask(w(8), from("10.0.0.9"));
    assert.equal(month.status, 429);
    assert.match(month.body.error, /this month's limit/);
    assert.equal(h.sent.length, 4, "a refused question costs nothing");
  } finally { await h.stop(); }
});

test("last month's count doesn't carry over", async () => {
  const state = stateWithBaseline();
  state.settings = { ...(state.settings || {}), helpMonth: { month: "2020-01", n: 999 } };
  const h = await setup({ state, env: { HELP_PER_MONTH: "1" } });
  try { assert.equal((await h.ask({})).status, 200); } finally { await h.stop(); }
});

for (const [name, reply] of Object.entries({
  "a declined answer": () => ({ stop_reason: "refusal", text: null }),
  "a cut-off answer": () => ({ stop_reason: "max_tokens", text: "{\"answer\":\"You sho" }),
  "a declined answer that does hold text": () => ({ stop_reason: "refusal", text: JSON.stringify(GOOD) }),
  "an answer in another form": () => ({ stop_reason: "schema_enforcement_failed", text: "{}" }),
  "an empty answer": () => ({ stop_reason: "end_turn", text: JSON.stringify({ ...GOOD, answer: " " }) }),
  "an error at the provider": () => ({ status: 400 }),
})) test(`${name} is "can't answer right now", not half an answer`, async () => {
  const h = await setup({ reply });
  try {
    const r = await h.ask({});
    assert.equal(r.status, 503);
    assert.match(r.body.error, /can't answer right now/);
    assert.equal(r.body.answer, undefined);
  } finally { await h.stop(); }
});

test("off without a key, and unless HELPDESK=on: a question costs the owner money", async () => {
  for (const env of [{ ANTHROPIC_API_KEY: "" }, { HELPDESK: "" }, { HELPDESK: "off" }]) {
    const h = await setup({ env });
    try {
      assert.equal((await health(h)).on, false);
      assert.equal((await h.ask({})).status, 503);
      assert.equal(h.sent.length, 0);
    } finally { await h.stop(); }
  }
});

// Quoted in the rules, a button came back in English in a Dutch answer.
test("the rules quote no button: the app's buttons are in the user's language", () => {
  assert.deepEqual(RULES.match(/"[^"]+"/g) || [], []);
  assert.match(RULES, /meter number is changed in Settings/);
});
