// ── The wallet kit, loaded when it is needed ─────────────────────────────────
// dapp-kit (with WalletConnect) is about 525 KB of the 850 KB the app needed before
// its first screen. A first-time visitor doesn't need it to read the intro, so the
// app opens without it and the kit is fetched a moment later in the background, or
// at once when they tap "connect". A phone that is already connected gets it right
// away and the app waits for it, as before: the first screen then already knows the
// wallet, so nothing flips from "not connected" to connected.
//
// useWallet() and useWalletModal() give what dapp-kit's hooks of the same name give;
// until the kit is there: no account, and "connect" opens the dialog once it is.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";

const SAVED_KEYS = ["dappkit@vechain/v2/account", "dappkit@vechain/account"];
export function hasSavedWallet() {
  try { return SAVED_KEYS.some((k) => !!localStorage.getItem(k)); } catch { return false; }
}

// How long after the first screen the kit is fetched when nobody asked for it yet.
const IDLE_MS = 2500;

let kitModule = null;
function loadKit() {
  // A failed fetch (offline) is tried again on the next request, not remembered.
  if (!kitModule) kitModule = import("./walletKit.jsx").catch((e) => { kitModule = null; throw e; });
  return kitModule;
}
// A connected phone needs it before its first screen: asked for now, while React
// starts, not after the first render.
if (hasSavedWallet()) loadKit().catch(() => {});

const notReady = async () => { throw new Error("wallet not ready"); };
const Ctx = createContext(null);

export function WalletProvider({ config, children }) {
  const [savedAtStart] = useState(hasSavedWallet);
  const [want, setWant] = useState(savedAtStart);
  const [Kit, setKit] = useState(null);
  const [failed, setFailed] = useState(false);
  const [live, setLive] = useState(null); // { wallet, modal } from the kit
  const openWhenReady = useRef(false);
  // Fetched by itself once; after a failed fetch only when someone taps "connect"
  // (a browser can keep a failed module load failed until the page is reloaded).
  const idleDone = useRef(false);

  useEffect(() => {
    if (want || idleDone.current) return undefined;
    const id = setTimeout(() => { idleDone.current = true; setWant(true); }, IDLE_MS);
    return () => clearTimeout(id);
  }, [want]);

  useEffect(() => {
    if (!want || Kit) return undefined;
    let gone = false;
    loadKit()
      .then((m) => { if (!gone) { setFailed(false); setKit(() => m.default); } })
      .catch(() => { if (!gone) { idleDone.current = true; setFailed(true); setWant(false); } });
    return () => { gone = true; };
  }, [want, Kit]);

  useEffect(() => {
    if (live && openWhenReady.current) { openWhenReady.current = false; live.modal.open(); }
  }, [live]);

  const value = useMemo(() => live || {
    wallet: { account: null, accountDomain: null, requestTransaction: notReady, requestCertificate: notReady, disconnect: () => {} },
    modal: { open: () => { openWhenReady.current = true; setWant(true); }, close: () => { openWhenReady.current = false; } },
  }, [live]);

  // A connected phone waits for the kit, unless it can't be fetched: then the app
  // opens without it rather than not at all.
  const hold = savedAtStart && !live && !failed;
  return (
    <Ctx.Provider value={value}>
      {hold ? null : children}
      {Kit && <Kit config={config} onChange={setLive} />}
    </Ctx.Provider>
  );
}

export function useWallet() { return useContext(Ctx).wallet; }
export function useWalletModal() { return useContext(Ctx).modal; }
