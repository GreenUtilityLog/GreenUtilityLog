// Scheduled social posts: Telegram, Discord and X (owner's request, 16 December).
//
// The queue is social/posts.json. A post goes out only when the owner has approved
// it ("approved": true), its time ("at", with a UTC offset) has come and it is at
// most WINDOW_HOURS old: a post missed for longer (the workflow didn't run, a
// channel was down all day) is left alone rather than posted out of the blue.
// Which channels a post reached is kept per channel in social-state/posted.json
// (restored and saved by the workflow's cache), so nothing goes out twice and a
// channel that failed is tried again on the next run, inside the window.
//
// Keys come only from the environment (GitHub secrets), never from a file:
//   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID      Telegram (a bot that is admin in the group)
//   DISCORD_WEBHOOK_URL                        Discord (a channel's webhook)
//   X_API_KEY, X_API_SECRET,                   X (an app with Read and write, and the
//   X_ACCESS_TOKEN, X_ACCESS_SECRET              account's own access token and secret)
// A channel without its keys is skipped with a notice. X gets the text only for
// now: its media upload needs more than these keys allow on every plan.
//
//   node social/post.mjs           post what is due
//   node social/post.mjs --check   check the queue (CI): ids, times, channels, lengths, images
//
// Telegram without TELEGRAM_CHAT_ID: the run lists the chats the bot has seen
// (getUpdates), so the owner can copy the group's id into the secret.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHmac, randomBytes } from "node:crypto";
import { dirname, resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
export const CHANNELS = ["telegram", "discord", "x"];
export const WINDOW_HOURS = 6;
const LIMITS = { telegramText: 4096, telegramCaption: 1024, discord: 2000, x: 280 };

// ── X's own length count: a link is 23, an emoji (and most symbols) 2 ──────────
export function xLength(text) {
  const s = String(text).replace(/https?:\/\/\S+/g, "x".repeat(23));
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if ((c >= 0xfe00 && c <= 0xfe0f) || c === 0x200d) continue; // variation selectors, joiners
    n += c > 0x10ff ? 2 : 1;
  }
  return n;
}

export const textFor = (post, channel) => String((channel === "x" && post.x) || post.text || "");

// ── The queue ─────────────────────────────────────────────────────────────────
export function checkQueue(queue, { root = ROOT } = {}) {
  const errors = [];
  const posts = Array.isArray(queue?.posts) ? queue.posts : null;
  if (!posts) return ["posts.json needs a \"posts\" list"];
  const ids = new Set();
  for (const p of posts) {
    const where = `post ${JSON.stringify(p?.id ?? "?")}`;
    if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(String(p?.id || ""))) errors.push(`${where}: id must be lower-case letters, digits and -`);
    if (ids.has(p?.id)) errors.push(`${where}: id used twice`);
    ids.add(p?.id);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/.test(String(p?.at || "")) || !Number.isFinite(Date.parse(p.at))) {
      errors.push(`${where}: "at" must be a time with its offset, e.g. 2026-12-17T09:30:00+01:00`);
    }
    if (!Array.isArray(p?.channels) || !p.channels.length || p.channels.some((c) => !CHANNELS.includes(c))) {
      errors.push(`${where}: "channels" must list ${CHANNELS.join(", ")}`);
    }
    if (typeof p?.approved !== "boolean") errors.push(`${where}: "approved" must be true or false`);
    if (!String(p?.text || "").trim()) errors.push(`${where}: "text" is empty`);
    for (const c of p?.channels || []) {
      const t = textFor(p, c);
      if (c === "x" && xLength(t) > LIMITS.x) errors.push(`${where}: X text is ${xLength(t)} of ${LIMITS.x}`);
      if (c === "discord" && t.length > LIMITS.discord) errors.push(`${where}: Discord text is ${t.length} of ${LIMITS.discord}`);
      if (c === "telegram" && t.length > LIMITS.telegramText) errors.push(`${where}: Telegram text is ${t.length} of ${LIMITS.telegramText}`);
    }
    if (p?.image != null) {
      if (!/^docs\/share\/[a-z0-9-]+\.(png|jpg|gif)$/.test(String(p.image))) errors.push(`${where}: "image" must be a file in docs/share/`);
      else if (!existsSync(resolve(root, p.image))) errors.push(`${where}: image ${p.image} not found`);
    }
  }
  return errors;
}

// What to send now: approved, due, inside the window, and not yet on that channel.
export function duePosts(queue, posted, now = Date.now(), windowHours = WINDOW_HOURS) {
  const out = [];
  for (const p of queue?.posts || []) {
    if (p?.approved !== true) continue;
    const at = Date.parse(p.at);
    if (!Number.isFinite(at) || at > now || now - at > windowHours * 3600e3) continue;
    const done = posted?.[p.id] || {};
    const channels = (p.channels || []).filter((c) => CHANNELS.includes(c) && !done[c]);
    if (channels.length) out.push({ post: p, channels });
  }
  return out;
}

// ── X: OAuth 1.0a (HMAC-SHA1) for the account's own token ─────────────────────
const pct = (s) => encodeURIComponent(String(s)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export function oauthSignature(method, url, params, consumerSecret, tokenSecret) {
  const norm = Object.keys(params).sort().map((k) => `${pct(k)}=${pct(params[k])}`).join("&");
  const base = [method.toUpperCase(), pct(url), pct(norm)].join("&");
  return createHmac("sha1", `${pct(consumerSecret)}&${pct(tokenSecret)}`).update(base).digest("base64");
}
export function oauthHeader({ method, url, keys, nonce = randomBytes(16).toString("hex"), timestamp = Math.floor(Date.now() / 1000) }) {
  const o = {
    oauth_consumer_key: keys.apiKey, oauth_nonce: nonce, oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(timestamp), oauth_token: keys.accessToken, oauth_version: "1.0",
  };
  // A JSON body isn't part of the signature: only the oauth_ parameters are.
  o.oauth_signature = oauthSignature(method, url, o, keys.apiSecret, keys.accessSecret);
  return "OAuth " + Object.keys(o).sort().map((k) => `${pct(k)}="${pct(o[k])}"`).join(", ");
}

// ── The channels: each returns a short receipt, or throws with the reason ─────
const X_TWEETS = "https://api.x.com/2/tweets";
async function sendX(post, env, fetchFn) {
  const keys = { apiKey: env.X_API_KEY, apiSecret: env.X_API_SECRET, accessToken: env.X_ACCESS_TOKEN, accessSecret: env.X_ACCESS_SECRET };
  const r = await fetchFn(X_TWEETS, {
    method: "POST",
    headers: { Authorization: oauthHeader({ method: "POST", url: X_TWEETS, keys }), "Content-Type": "application/json" },
    body: JSON.stringify({ text: textFor(post, "x") }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`X ${r.status}: ${body?.detail || body?.title || "refused"}`);
  return `tweet ${body?.data?.id ?? "?"}`;
}

const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif" };
const imageBlob = (path, root) => new Blob([readFileSync(resolve(root, path))], { type: MIME[extname(path)] || "application/octet-stream" });

async function sendTelegram(post, env, fetchFn, root) {
  const api = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}`;
  const text = textFor(post, "telegram");
  const call = async (method, body) => {
    const r = await fetchFn(`${api}/${method}`, { method: "POST", body });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.ok === false) throw new Error(`Telegram ${r.status}: ${j?.description || "refused"}`);
    return j;
  };
  if (post.image) {
    const fd = new FormData();
    fd.set("chat_id", env.TELEGRAM_CHAT_ID);
    fd.set("photo", imageBlob(post.image, root), post.image.split("/").pop());
    // A caption holds 1024 characters; a longer text follows as its own message.
    if (text.length <= LIMITS.telegramCaption) fd.set("caption", text);
    const j = await call("sendPhoto", fd);
    if (text.length > LIMITS.telegramCaption) await call("sendMessage", form({ chat_id: env.TELEGRAM_CHAT_ID, text }));
    return `message ${j?.result?.message_id ?? "?"}`;
  }
  const j = await call("sendMessage", form({ chat_id: env.TELEGRAM_CHAT_ID, text }));
  return `message ${j?.result?.message_id ?? "?"}`;
}
const form = (o) => { const fd = new FormData(); for (const [k, v] of Object.entries(o)) fd.set(k, String(v)); return fd; };

async function sendDiscord(post, env, fetchFn, root) {
  const fd = new FormData();
  // No @everyone or @here from a scheduled post.
  fd.set("payload_json", JSON.stringify({ content: textFor(post, "discord"), allowed_mentions: { parse: [] } }));
  if (post.image) fd.set("files[0]", imageBlob(post.image, root), post.image.split("/").pop());
  const r = await fetchFn(`${env.DISCORD_WEBHOOK_URL}?wait=true`, { method: "POST", body: fd });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Discord ${r.status}: ${j?.message || "refused"}`);
  return `message ${j?.id ?? "?"}`;
}

const NEEDS = {
  telegram: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"],
  discord: ["DISCORD_WEBHOOK_URL"],
  x: ["X_API_KEY", "X_API_SECRET", "X_ACCESS_TOKEN", "X_ACCESS_SECRET"],
};
const SEND = { telegram: sendTelegram, discord: sendDiscord, x: sendX };
export const configured = (channel, env) => NEEDS[channel].every((k) => String(env[k] || "").trim());

// One run: send what is due, return what happened. Never throws for a channel.
export async function run({ queue, posted = {}, env = process.env, now = Date.now(), fetchFn = fetch, root = ROOT, log = console.log }) {
  const next = JSON.parse(JSON.stringify(posted || {}));
  const results = [];
  for (const { post, channels } of duePosts(queue, next, now)) {
    for (const c of channels) {
      if (!configured(c, env)) { results.push({ id: post.id, channel: c, status: "skipped", detail: `${NEEDS[c].join(", ")} not set` }); continue; }
      try {
        const receipt = await SEND[c](post, env, fetchFn, root);
        (next[post.id] ||= {})[c] = new Date(now).toISOString();
        results.push({ id: post.id, channel: c, status: "sent", detail: receipt });
      } catch (e) {
        results.push({ id: post.id, channel: c, status: "failed", detail: String(e?.message || e).slice(0, 200) });
      }
    }
  }
  for (const r of results) {
    const level = r.status === "failed" ? "warning" : "notice";
    log(`::${level}::${r.id} → ${r.channel}: ${r.status} (${r.detail})`);
  }
  return { posted: next, results, changed: JSON.stringify(next) !== JSON.stringify(posted || {}) };
}

// The chats a Telegram bot has seen, so the owner can find the group's id.
async function listTelegramChats(env, fetchFn = fetch, log = console.log) {
  const r = await fetchFn(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getUpdates`);
  const j = await r.json().catch(() => ({}));
  const chats = new Map();
  for (const u of j?.result || []) {
    const chat = (u.message || u.channel_post || u.my_chat_member || u.edited_message || {}).chat;
    if (chat?.id != null) chats.set(chat.id, chat.title || chat.username || chat.type);
  }
  if (!chats.size) log("::notice::Telegram: the bot has seen no chat yet. Add it to the group as admin, send a message there, then run this again.");
  for (const [id, title] of chats) log(`::notice::Telegram chat ${JSON.stringify(title)}: TELEGRAM_CHAT_ID = ${id}`);
}

// ── Command line ──────────────────────────────────────────────────────────────
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const queue = JSON.parse(readFileSync(resolve(HERE, "posts.json"), "utf8"));
  if (process.argv.includes("--check")) {
    const errors = checkQueue(queue);
    for (const e of errors) console.log(`::error::social/posts.json: ${e}`);
    if (errors.length) process.exit(1);
    console.log(`social/posts.json: ${queue.posts.length} post(s), all fine`);
  } else {
    const stateFile = resolve(ROOT, "social-state/posted.json");
    let posted = {};
    try { posted = JSON.parse(readFileSync(stateFile, "utf8")); } catch { /* first run */ }
    if (String(process.env.TELEGRAM_BOT_TOKEN || "").trim() && !String(process.env.TELEGRAM_CHAT_ID || "").trim()) {
      await listTelegramChats(process.env);
    }
    const out = await run({ queue, posted });
    if (out.changed) {
      mkdirSync(dirname(stateFile), { recursive: true });
      writeFileSync(stateFile, JSON.stringify(out.posted, null, 2));
    }
    if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, `changed=${out.changed}\n`, { flag: "a" });
    if (!out.results.length) console.log("nothing due");
  }
}
