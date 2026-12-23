// A deadline for the wallet's signature (src/lib/offline.js has the ones for our
// backend). No imports: server/test/sign.test.js runs it in Node.
// The wallet's signature gets one too. A signing request that never shows up in
// VeWorld (a dropped WalletConnect session, the app in the background) left the
// button on "Submitting on VeChain…" for good: nothing had been sent yet, and
// nothing ever would be (a user in Japan, 23 December).
export const SIGN_MS = 120000;
export class SignTimeout extends Error {}
export function signWithin(promise, ms = SIGN_MS) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new SignTimeout("wallet did not answer")), ms); }),
  ]).finally(() => clearTimeout(timer));
}
