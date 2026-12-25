// "Explain this" without an AI (src/lib/explain.js): every message a user can get either
// has a fixed explanation or is listed here as one that says it all. A new message in
// messages.js fails this until someone has chosen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MESSAGES } from "../messages.js";
import { NO_MAIL, TOPICS, topicOf, whyOf } from "../../src/lib/explain.js";
import { TEXTS } from "../../src/i18n.js";

// No explanation: the message says what to do, or the user can do nothing about it.
const SAYS_IT_ALL = [
  "type your question first", "that was the last question for today", "the helpdesk has reached", "invalid wallet address",
  "too many attempts", "this wallet is not allowed to claim", "this wallet has no access pass yet", "too many photo attempts today",
  "the photo check has reached today's limit", "the app didn't say which phone", "this utility isn't available", "invalid baseline reading",
  "this week's reward budget is spread too thin", "captcha ", "this reading was already submitted", "this meter's registers have already",
  "could not reconcile this meter", "photo is required", "image is required", "photo is too large", "image too large",
  "photo reading limit reached", "your first reading sets your starting point", "almost no usage since", "readings are coming in too fast",
  "automatic payouts are paused", "this reader has already paid out once", "this meter's starting point has already",
  "your reader reports", "this automatic reading isn't newer", "the eco bonus has ended",
  // Linking an account, each on its own screen with its own steps.
  "Tibber ", "no Tibber Pulse", "your Pulse", "Powerfox ", "the Powerfox connection", "fill in the e-mail", "couldn't reach Powerfox", "this Powerfox account is already",
  "the MojElektro connection", "paste the ", "fill in your metering point", "this metering point is", "MojElektro ", "the Tibber connection", "this Tibber home is",
];

test("every message has an explanation, or says it all", () => {
  const english = MESSAGES.map((r) => r[0]);
  for (const en of english) {
    const listed = SAYS_IT_ALL.some((p) => en.startsWith(p));
    if (!topicOf(en)) assert.ok(listed, `no explanation for: ${en}`);
  }
  for (const p of SAYS_IT_ALL) assert.ok(english.some((en) => en.startsWith(p) && !topicOf(en)), `on the list for nothing: ${p}`);
  const used = new Set(english.map(topicOf).filter(Boolean));
  assert.deepEqual(TOPICS.filter((x) => !used.has(x)), [], "every topic belongs to a message");
  assert.deepEqual([...used].filter((x) => !TOPICS.includes(x)), []);
  for (const x of NO_MAIL) assert.ok(TOPICS.includes(x), x);
});

test("every topic has a text, and every text a topic", () => {
  assert.deepEqual(Object.keys(TEXTS).filter((k) => k.startsWith("why.")).map((k) => k.slice(4)).sort(), [...TOPICS].sort());
});

test("the messages users get most land on the right one", () => {
  const cases = {
    "photo rejected: the photo couldn't be checked — take it again, sharp and well lit": "photo",
    "photo rejected: the picture shows a computer screen, not a meter": "real",
    "photo rejected: this looks like a signature on paper": "real",
    "meter number E0012345 is not visible on the photo — include the sticker with the number, or check the number you registered": "number",
    "the reading you entered (1234) is not what the photo shows (it reads 1243) — check the number and try again": "reading",
    "usage 412 kWh is outside the plausible range": "reading",
    "cooldown active — try again in ~95 min": "wait",
    "this phone is already used by 2 other wallets — one person, one wallet": "phone",
    "this week's reward budget is used up — rewards resume after the next VeBetterDAO round (in about 3 days)": "budget",
    "you used 9.1 kWh in 1 day(s), against a target of 8 kWh — recorded, no saving to reward this time": "nosave",
    "certificate has expired — please submit again": "sign",
    "the server can't check this signature right now — please try again in a minute": "later",
    "automatic payouts are paused until you take one photo of your meter — once every 30 days keeps them going": null,
    "": null,
  };
  for (const [en, want] of Object.entries(cases)) assert.equal(topicOf(en), want, en);
  // The app reads the server's English next to the translation, and what it said itself.
  assert.equal(whyOf(Object.assign(new Error("wachttijd actief"), { en: "cooldown active — try again in ~5 min" })), "wait");
  assert.equal(whyOf(Object.assign(new Error("geen antwoord"), { why: "later" })), "later");
  assert.equal(whyOf(undefined), null);
});
