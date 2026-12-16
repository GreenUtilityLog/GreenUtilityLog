// Tests for the scheduled social posts (social/post.mjs). No network: every call
// goes to a stand-in fetch that records what would have been sent.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { xLength, checkQueue, duePosts, oauthSignature, oauthHeader, run } from "./post.mjs";

const HOUR = 3600e3;
const NOW = Date.parse("2026-12-17T10:00:00+01:00");
const post = (o = {}) => ({ id: "vote-reminder", at: "2026-12-17T09:30:00+01:00", channels: ["telegram", "discord", "x"], text: "Vote for us 🗳️", approved: true, ...o });

describe("X's length count", () => {
  test("a link counts 23, an emoji 2", () => {
    assert.equal(xLength("hi"), 2);
    assert.equal(xLength("🗳️"), 2);
    assert.equal(xLength("see https://greenutilitylog.github.io/GreenUtilityLog/"), 4 + 23);
  });
});

describe("the queue check", () => {
  test("a good post passes", () => assert.deepEqual(checkQueue({ posts: [post()] }), []));
  test("each mistake is named", () => {
    const errs = checkQueue({ posts: [
      post({ id: "Bad Id" }), post({ id: "late", at: "17-12-2026 09:30" }), post({ id: "where", channels: ["facebook"] }),
      post({ id: "maybe", approved: "yes" }), post({ id: "long", x: "a".repeat(281) }), post({ id: "pic", image: "../secret.png" }),
      post({ id: "nopic", image: "docs/share/does-not-exist.png" }), post({ id: "late" }),
    ] });
    for (const m of [/id must be/, /"at" must be a time/, /"channels" must list/, /"approved" must be/, /X text is 281 of 280/, /must be a file in docs\/share/, /not found/, /id used twice/]) {
      assert.ok(errs.some((e) => m.test(e)), `expected ${m} in ${JSON.stringify(errs)}`);
    }
  });
  test("an image in docs/share that exists is fine", () => assert.deepEqual(checkQueue({ posts: [post({ image: "docs/share/vote.png" })] }), []));
});

describe("what is due", () => {
  test("approved, its time has come, inside the window", () => {
    assert.equal(duePosts({ posts: [post()] }, {}, NOW).length, 1);
  });
  test("not approved, not yet, or too old: nothing", () => {
    assert.equal(duePosts({ posts: [post({ approved: false })] }, {}, NOW).length, 0);
    assert.equal(duePosts({ posts: [post({ at: "2026-12-17T11:00:00+01:00" })] }, {}, NOW).length, 0);
    assert.equal(duePosts({ posts: [post()] }, {}, NOW + 7 * HOUR).length, 0);
  });
  test("a channel it already reached isn't sent again", () => {
    const due = duePosts({ posts: [post()] }, { "vote-reminder": { telegram: "x", x: "x" } }, NOW);
    assert.deepEqual(due[0].channels, ["discord"]);
  });
});

describe("X: OAuth 1.0a", () => {
  // The worked example in X's own documentation ("Creating a signature").
  test("the documented signature", () => {
    const params = {
      status: "Hello Ladies + Gentlemen, a signed OAuth request!", include_entities: "true",
      oauth_consumer_key: "xvz1evFS4wEEPTGEFPHBog", oauth_nonce: "kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg",
      oauth_signature_method: "HMAC-SHA1", oauth_timestamp: "1318622958",
      oauth_token: "370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb", oauth_version: "1.0",
    };
    assert.equal(
      oauthSignature("POST", "https://api.twitter.com/1.1/statuses/update.json", params, "kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw", "LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE"),
      "hCtSmYh+iHYCEqBWrE7C7hYmtUk=",
    );
  });
  test("the header carries every oauth field", () => {
    const h = oauthHeader({ method: "POST", url: "https://api.x.com/2/tweets", keys: { apiKey: "k", apiSecret: "s", accessToken: "t", accessSecret: "ts" }, nonce: "n", timestamp: 1 });
    for (const f of ["oauth_consumer_key=\"k\"", "oauth_nonce=\"n\"", "oauth_signature=", "oauth_signature_method=\"HMAC-SHA1\"", "oauth_timestamp=\"1\"", "oauth_token=\"t\"", "oauth_version=\"1.0\""]) {
      assert.ok(h.includes(f), `${f} in ${h}`);
    }
  });
});

// A stand-in for fetch: answers per host, records each call.
function fakeFetch(answers = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const host = new URL(url).hostname;
    const a = answers[host] || { status: 200, body: { ok: true, result: { message_id: 7 }, data: { id: "99" }, id: "55" } };
    return { ok: a.status < 300, status: a.status, json: async () => a.body };
  };
  fn.calls = calls;
  return fn;
}
const ENV = {
  TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_CHAT_ID: "-100200",
  DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/1/tok",
  X_API_KEY: "k", X_API_SECRET: "s", X_ACCESS_TOKEN: "t", X_ACCESS_SECRET: "ts",
};
const quiet = () => {};

describe("a run", () => {
  test("sends to all three, and remembers each", async () => {
    const f = fakeFetch();
    const out = await run({ queue: { posts: [post({ x: "Vote for us on X 🗳️" })] }, env: ENV, now: NOW, fetchFn: f, log: quiet });
    assert.deepEqual(out.results.map((r) => `${r.channel}:${r.status}`), ["telegram:sent", "discord:sent", "x:sent"]);
    assert.deepEqual(Object.keys(out.posted["vote-reminder"]).sort(), ["discord", "telegram", "x"]);
    const tg = f.calls.find((c) => c.url.includes("api.telegram.org"));
    assert.ok(tg.url.endsWith("/bot123:abc/sendMessage"));
    assert.equal(tg.init.body.get("chat_id"), "-100200");
    assert.equal(tg.init.body.get("text"), "Vote for us 🗳️");
    const dc = f.calls.find((c) => c.url.startsWith("https://discord.com/"));
    assert.equal(dc.url, "https://discord.com/api/webhooks/1/tok?wait=true");
    assert.deepEqual(JSON.parse(dc.init.body.get("payload_json")), { content: "Vote for us 🗳️", allowed_mentions: { parse: [] } });
    const x = f.calls.find((c) => c.url === "https://api.x.com/2/tweets");
    assert.deepEqual(JSON.parse(x.init.body), { text: "Vote for us on X 🗳️" }, "X gets its own text");
    assert.match(x.init.headers.Authorization, /^OAuth /);
  });

  test("with an image: a photo on Telegram, a file on Discord, text only on X", async () => {
    const f = fakeFetch();
    await run({ queue: { posts: [post({ image: "docs/share/vote.png" })] }, env: ENV, now: NOW, fetchFn: f, log: quiet });
    const tg = f.calls.find((c) => c.url.includes("api.telegram.org"));
    assert.ok(tg.url.endsWith("/sendPhoto"));
    assert.equal(tg.init.body.get("caption"), "Vote for us 🗳️");
    assert.ok(tg.init.body.get("photo").size > 1000, "the picture is sent");
    const dc = f.calls.find((c) => c.url.startsWith("https://discord.com/"));
    assert.ok(dc.init.body.get("files[0]").size > 1000);
    assert.ok(!f.calls.some((c) => c.url.includes("upload")), "no media upload on X");
  });

  test("a channel that fails is not remembered, so it is tried again; the others are", async () => {
    const f = fakeFetch({ "api.x.com": { status: 403, body: { detail: "You are not permitted to perform this action." } } });
    const logs = [];
    const out = await run({ queue: { posts: [post()] }, env: ENV, now: NOW, fetchFn: f, log: (l) => logs.push(l) });
    assert.equal(out.results.find((r) => r.channel === "x").status, "failed");
    assert.equal(out.posted["vote-reminder"].x, undefined);
    assert.ok(out.posted["vote-reminder"].telegram && out.posted["vote-reminder"].discord);
    assert.ok(logs.some((l) => l.startsWith("::warning::vote-reminder → x: failed (X 403: You are not permitted")));
    // The next run: only X again.
    const f2 = fakeFetch();
    const again = await run({ queue: { posts: [post()] }, posted: out.posted, env: ENV, now: NOW + 15 * 60e3, fetchFn: f2, log: quiet });
    assert.deepEqual(again.results.map((r) => r.channel), ["x"]);
  });

  test("a channel without its keys is skipped, not failed", async () => {
    const f = fakeFetch();
    const out = await run({ queue: { posts: [post()] }, env: { TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_CHAT_ID: "-1" }, now: NOW, fetchFn: f, log: quiet });
    assert.deepEqual(out.results.map((r) => `${r.channel}:${r.status}`), ["telegram:sent", "discord:skipped", "x:skipped"]);
    assert.equal(f.calls.length, 1);
  });

  test("nothing approved: nothing sent, nothing changed", async () => {
    const f = fakeFetch();
    const out = await run({ queue: { posts: [post({ approved: false })] }, env: ENV, now: NOW, fetchFn: f, log: quiet });
    assert.equal(f.calls.length, 0);
    assert.equal(out.changed, false);
  });
});
