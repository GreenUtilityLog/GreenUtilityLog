import { nextReadingAt } from "./rules.js";

// Cooldown between paid submissions per utility — the server's (RULES.cooldownMs).
// The server also says when THIS wallet may submit again (/wallet/seen → nextAt),
// which covers payouts made elsewhere: another device, or a reader paid on arrival.
// Until it has answered, this device's own last payout is the guide.
export const SERVER_NEXT_AT = {};   // utility → epoch ms (0 = now), for the connected wallet

// Utilities whose meter this wallet's own reader reports for (/wallet/seen
// checkPhoto): a photo during the wait is taken as a check photo — no reward, it
// keeps the reader's automatic payouts going. The reader sends the moment the wait
// ends, so otherwise a photo never fitted in (the owner, 18 December).
export const SERVER_CHECK_PHOTO = {};

export const checkPhotoOk = (utilId) => getCooldownRemaining(utilId) > 0 && !!SERVER_CHECK_PHOTO[utilId];

// Which wallet SERVER_NEXT_AT and the local fallback belong to. Set by App while it
// renders (setCooldownWallet), so a switched-to wallet never sees the previous
// one's "next submission in 6h" — not even for the one render before an effect.
export let COOLDOWN_WALLET = "";

export function setCooldownWallet(wallet) {
  const w = String(wallet || "").toLowerCase();
  if (w === COOLDOWN_WALLET) return;
  COOLDOWN_WALLET = w;
  for (const k of Object.keys(SERVER_NEXT_AT)) delete SERVER_NEXT_AT[k];   // another wallet's
  for (const k of Object.keys(SERVER_CHECK_PHOTO)) delete SERVER_CHECK_PHOTO[k];
}

// Keyed by wallet: one wallet's payout says nothing about another's cooldown.
export const cooldownsKey = () => `greenlog_cooldowns_${COOLDOWN_WALLET}`;

export function getCooldowns() {
  try { return JSON.parse(localStorage.getItem(cooldownsKey()) || "{}"); } catch { return {}; }
}

export function setCooldown(utilId) {
  SERVER_NEXT_AT[utilId] = nextReadingAt(Date.now());
  const cd = getCooldowns(); cd[utilId] = Date.now();
  try { localStorage.setItem(cooldownsKey(), JSON.stringify(cd)); } catch {}
}

export function getCooldownRemaining(utilId) {
  if (Object.prototype.hasOwnProperty.call(SERVER_NEXT_AT, utilId)) {
    return Math.max(0, (SERVER_NEXT_AT[utilId] || 0) - Date.now());
  }
  const cd = getCooldowns();
  if (!cd[utilId]) return 0;
  const rem = nextReadingAt(cd[utilId]) - Date.now();
  return rem > 0 ? rem : 0;
}
