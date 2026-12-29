// ── "Explain this": which explanation goes with a message ─────────────────────
// Help without an AI, so without a cost per question: the explanations are fixed
// texts in the app ("why.<topic>" in i18n.js and lang/), and this picks one by the
// server's English message (e.en in App.jsx; messages.js holds them all). A message
// that already says what to do has no topic, and then there is no button.
// server/test/explain.test.js checks every server message: a topic here, or on the
// test's own list of messages that speak for themselves.

const RULES = [
  // Access on VeBetterDAO, the same topics as the access screen (screens/access.jsx).
  [/needs a Galaxy Member \(GM\) NFT/i, "has"],
  [/linked to another VeBetterDAO Passport/i, "main"],
  [/has been signaled/i, "clean"],
  [/needs a vote in the last/i, "voted"],
  [/has to be level 2/i, "level"],
  [/doesn't count it as a person/i, "passport"],
  // Whose wallet, phone and meter.
  [/this phone is already used by/i, "phone"],
  [/registered to another wallet|one another wallet already submitted/i, "owner"],
  // The money.
  [/reward budget is used up/i, "budget"],
  // The meter's number and starting point.
  [/^meter number .* is not visible/i, "number"],
  [/meter number is required|register your meter number|invalid meter number|isn't registered to your wallet|has no starting point yet|submit one photo reading first|take one photo of your meter first/i, "start"],
  // Two tariffs.
  [/tariff register|meter registers?\b|registers add up|your meter shows two readings/i, "tariffs"],
  // The reading itself.
  [/reading you entered|too short to check|can't be lower than|outside the plausible range|exceeds the per-payout cap|invalid reading/i, "reading"],
  [/cooldown active/i, "wait"],
  [/of \S+ \S+ — recorded, no saving to reward|recorded, no reward this time/i, "nosave"],
  // The photo.
  [/duplicate photo|date is in the future|photo was taken .* days ago/i, "used"],
  [/not found in (the )?photo|could not be read|couldn't be checked — take|can't be read|not a recognised image|photo is too small|format can't be checked|invalid photo encoding/i, "photo"],
  // The signature.
  [/certificate|signature/i, "sign"],
  // An automatic reader.
  [/automatic reading is stale|no automatic reading yet|no reader paired|unknown device token/i, "reader"],
  // Ours, or the connection: nothing the user did.
  [/^no message from the server$|warming up|went wrong on the server|server is (busy|restarting|still confirming)|request couldn't be read|right now — (please )?try again|nothing was used up|payout (would revert|reverted|couldn't be)|payouts are paused (by|for|while the server)|reward pot is ready|still being confirmed|already processing|still being processed|took too long|recording it hit a problem/i, "later"],
];

// Said before the general "later" row: the server can't check the signature.
const SERVER_SIDE = /can't check this signature right now/i;

export function topicOf(english) {
  const s = String(english || "").trim();
  if (!s) return null;
  const rejected = /^photo rejected: (.*)$/is.exec(s);
  // Any other reason comes from the check on real photos, in its own words.
  if (rejected) { const why = topicOf(rejected[1]); return ["photo", "number", "reading", "used"].includes(why) ? why : "real"; }
  if (SERVER_SIDE.test(s)) return "later";
  return RULES.find(([re]) => re.test(s))?.[1] ?? null;
}

// The topic of an error the app caught: said by the code that threw it, or by the
// server's words.
export const whyOf = (e) => e?.why || topicOf(e?.en || e?.message);

export const TOPICS = ["photo", "real", "number", "reading", "tariffs", "used", "wait", "owner", "phone", "budget", "later", "sign", "start", "reader", "nosave", "has", "main", "clean", "voted", "level", "passport"];
// What the team can do nothing about: VeBetterDAO decides, or it is simply normal.
export const NO_MAIL = new Set(["wait", "budget", "nosave", "has", "main", "clean", "voted", "level", "passport"]);
