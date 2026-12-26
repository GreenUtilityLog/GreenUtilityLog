import { ACTIVE_NODE, CONTRACTS, GM_PAGE, IS_MOBILE, PI_ICON, VEBETTER_APP_ID, appLink, pendingRef, shareLink, useDialog } from "../App.jsx";
import { getLang, t } from "../i18n.js";
import { fetchImpact } from "../leaderboard.js";
import { MAIN_APP_URL, NETWORK } from "../network.js";
import { Entry, Icon, PiItem } from "./ui.jsx";
import { useEffect, useState } from "react";
import { FONT } from "../theme.js";

// The screens before the app itself, all in the intro's look (the owner, 26 December:
// "renew everything"): connecting a wallet, whether it may take part, the impact page.

const shortWallet = (w) => (w ? `${w.slice(0, 6)}…${w.slice(-4)}` : "");

export function NoWalletHint() {
  const [copied, setCopied] = useState(false);
  if (!IS_MOBILE || typeof window === "undefined" || window.vechain) return null;
  // With the inviter's code, if someone's link brought them here: VeWorld's browser
  // doesn't know what this one kept.
  const ref = pendingRef();
  const link = appLink(ref ? `?ref=${ref}` : "");
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); } catch { window.prompt(t("nowallet.copy"), link); }
  };
  return (
    <div className="pi-card">
      <b style={{ marginBottom:4 }}>{t("nowallet.t")}</b>
      <p className="pi-s">{t("nowallet.d")}</p>
      <button type="button" className="pi-btn2" onClick={copy}>
        {copied ? t("nowallet.done") : <><Icon name="copy" size={16} />{t("nowallet.copy")}</>}
      </button>
    </div>
  );
}

export function WalletGate({ onConnect, online, onImpact }) {
  const dlg = useDialog(null, t("gate.title"));
  return (
    <Entry dlg={dlg} z={410} data-wallet-gate foot={<>
      <button type="button" className="intro-btn" onClick={onConnect} disabled={!online}>{online ? t("gate.button") : t("gate.offline")}</button>
      {/* The wallet dialog lists the options without saying which to pick. */}
      <p className="pi-note" style={{ textAlign:"center", margin:"12px 0 0" }}>{IS_MOBILE ? t("gate.pick.mobile") : t("gate.pick.desktop")}</p>
    </>}>
      <h1 className="pi-t">{t("gate.title")}</h1>
      <p className="pi-s">{t("gate.sub")}</p>
      <NoWalletHint />
      {/* What it takes, BEFORE connecting (the owner, 4 December: 13 of 23 wallets
          that connected got no further, 4 of them turned away by VeBetterDAO's rule).
          Mainnet only: that is where the rule applies. */}
      {NETWORK === "mainnet" && (
        <div data-gate-need>
          <h2 className="pi-h">{t("gate.need")}</h2>
          <ul className="pi-list">
            <PiItem icon="medal" title={t("intro.5.c1")} row />
            <PiItem icon="check" title={t("intro.5.c2")} row />
            <PiItem icon="passport" title={t("intro.5.c3")} row />
          </ul>
          <p className="pi-note"><a href={GM_PAGE} target="_blank" rel="noopener noreferrer">{t("noacc.gm.get")}</a></p>
        </div>
      )}
      <p className="pi-note">{t("gate.keys")}</p>
      {onImpact && <button type="button" data-gate-impact className="ob-link" style={{ width:"auto", padding:0, textAlign:"left" }} onClick={onImpact}>{t("gate.impact")}</button>}
    </Entry>
  );
}

// The public impact page (?impact, the owner, 4 December): what the app's
// households saved, read from the chain — to share, and as the proof for the grant's
// milestone 2. Opens without a wallet.
export function ImpactScreen({ onClose, onToast }) {
  const dlg = useDialog(onClose, t("imp.title"));
  const [st, setSt] = useState({ status: "loading" });
  useEffect(() => {
    const ac = new AbortController();
    fetchImpact({ node: ACTIVE_NODE, contract: CONTRACTS.X2EarnRewardsPool, appId: VEBETTER_APP_ID, signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setSt(r?.ok ? { status: "ok", ...r } : { status: "error" }); })
      .catch(() => { if (!ac.signal.aborted) setSt({ status: "error" }); });
    return () => ac.abort();
  }, []);
  const lang = getLang();
  const num = (n, d = 0) => Number(n || 0).toLocaleString(lang, { maximumFractionDigits: d, minimumFractionDigits: d });
  const tile = (id, value, label) => (
    <div data-impact={id} className="pi-card">
      <div className="pi-v">{value}</div>
      <p className="pi-note" style={{ marginTop:2 }}>{label}</p>
    </div>
  );
  const share = () => shareLink({
    url: appLink("?impact"),
    text: t("imp.shareText", { households: num(st.households), kwh: num(st.kwh) }),
    onToast, copied: t("imp.copied"),
  });
  return (
    <Entry dlg={dlg} z={430} data-impact-page foot={<>
      <button type="button" className="intro-btn" onClick={onClose}>{t("imp.join")}</button>
      <button type="button" className="pi-btn2" onClick={share} disabled={st.status !== "ok"}>{t("imp.share")}</button>
    </>}>
      <h1 className="pi-t">{t("imp.title")}</h1>
      <p className="pi-s">{t("imp.sub")}</p>
      {st.status !== "ok" && <p role="status" className="pi-card pi-s">{st.status === "loading" ? t("imp.loading") : t("imp.error")}</p>}
      {st.status === "ok" && (
        <>
          <div className="pi-tiles">
            {tile("households", num(st.households), t("imp.households"))}
            {tile("kwh", num(st.kwh, st.kwh < 100 ? 1 : 0), t("imp.kwh"))}
            {tile("payouts", num(st.payouts), t("imp.payouts"))}
            {tile("b3tr", num(st.b3tr, 2), t("imp.b3tr"))}
          </div>
          {/* The grant milestone figure: kWh saved for every B3TR paid out. */}
          {st.b3tr > 0 && st.kwh > 0 && <h2 data-imp-per-b3tr className="pi-h" style={{ marginBottom:0 }}>{t("imp.perB3tr", { kwh: num(st.kwh / st.b3tr, 2) })}</h2>}
          {st.since && <p className="pi-note">{t("imp.since", { date: new Date(st.since).toLocaleDateString(lang, { day: "numeric", month: "long", year: "numeric" }) })}</p>}
        </>
      )}
    </Entry>
  );
}

// Which wallet it is about, and the way to another one: under each of the screens below.
function OtherWallet({ wallet, onSwitch }) {
  return <button type="button" className="ob-link" onClick={onSwitch}>{t("noacc.switch")}{wallet ? ` (${shortWallet(wallet)})` : ""}</button>;
}

// The server is asked whether this wallet may take part; without an answer, a way to
// ask again.
export function CheckAccessScreen({ wallet, checking, onHelp, onSwitch, onRetry }) {
  const said = checking ? t("noacc.checking") : t("net.unreachable").replace(/^./u, (c) => c.toUpperCase());
  const dlg = useDialog(null, said);
  return (
    <Entry dlg={dlg} data-gate={checking ? "checking" : "unknown"} help={t("hdr.help")} onHelp={onHelp} foot={<>
      {!checking && <button type="button" className="intro-btn" onClick={onRetry}>{t("noacc.gm.retry")}</button>}
      <OtherWallet wallet={wallet} onSwitch={onSwitch} />
    </>}>
      <div role="status">
        {checking && <span className="spin-sm" aria-hidden="true" style={{ width:28, height:28, marginBottom:16 }} />}
        <h1 className="pi-t" style={{ fontSize:FONT.lg, lineHeight:1.35, letterSpacing:"-.2px" }}>{said}</h1>
      </div>
    </Entry>
  );
}

// Shown instead of the app to a wallet without a role, while this version is set
// to "Only with a role". The address is what the team needs to give one.
export function NoAccessScreen({ wallet, onHelp, onSwitch, onToast }) {
  const main = NETWORK === "mainnet";
  const dlg = useDialog(null, main ? t("noacc.titleMain") : t("noacc.titleTest"));
  const copy = async () => {
    try { await navigator.clipboard.writeText(wallet); onToast?.(t("noacc.copied")); }
    catch { onToast?.(t("noacc.copyFail")); }
  };
  return (
    <Entry dlg={dlg} data-gate="role" help={t("hdr.help")} onHelp={onHelp} foot={<>
      <button type="button" className="intro-btn" onClick={copy}>{t("noacc.copy")}</button>
      <OtherWallet wallet={wallet} onSwitch={onSwitch} />
    </>}>
      <h1 className="pi-t">{main ? t("noacc.titleMain") : t("noacc.titleTest")}</h1>
      <p className="pi-s">{main ? t("noacc.bodyMain") : t("noacc.bodyTest")} {t("noacc.ask")}</p>
      <div className="pi-addr">{wallet}</div>
      {MAIN_APP_URL && !main && <p className="pi-note">{t("noacc.lookingFor")} <a href={MAIN_APP_URL}>{t("noacc.open")}</a></p>}
    </Entry>
  );
}

// The gate when this version is for VeBetterDAO members ("gm" access): a wallet needs
// a Galaxy Member NFT and a VeBetterDAO Passport that counts it as a person. Shows
// which of the two is missing, where to get them, and a way to check again (the
// server remembers "no GM NFT" for 30 seconds, so a fresh mint shows up soon).
export function GmAccessScreen({ gm, wallet, onHelp, onSwitch, onRetry, onAsk }) {
  const dlg = useDialog(null, t("noacc.gm.title"));
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState(false);
  const row = (v, label, id) => (
    <li className="pi-li pi-row" data-check={id} data-ok={v === true ? "yes" : v === false ? "no" : "unknown"}>
      <span aria-hidden="true" className={`pi-ic${v === true ? "" : v === false ? " no" : " unk"}`}><svg viewBox="0 0 24 24">{PI_ICON[v === true ? "check" : v === false ? "cross" : "unknown"]}</svg></span>
      <div><b>{label}</b></div>
      <span className="pi-st">{v === true ? t("noacc.gm.has") : v === false ? t("noacc.gm.missing") : t("noacc.gm.unknown")}</span>
    </li>
  );
  const retry = () => { setBusy(true); onRetry?.(); setTimeout(() => setBusy(false), 2500); };
  // The one thing to do first, above the list (the audit, 20 December: half the
  // wallets stop here, and the list of crosses didn't say where to start). In the
  // order they build on each other: an NFT, the right wallet, a clean Passport, the
  // NFT's level, the vote, the Passport counting you as a person.
  const lvlLow = gm?.has === true && Number(gm?.level) > 0 && Number(gm.level) < 2;
  const next = !gm ? null
    : gm.has === false ? "has"
    : gm.main === false ? "main"
    : gm.clean === false ? "clean"
    : lvlLow ? "level"
    : gm.voted === false ? "voted"
    : gm.gm === false ? "level"
    : gm.has === true && gm.person === false ? "passport"
    : null;
  return (
    <Entry dlg={dlg} data-gate="gm" help={t("hdr.help")} onHelp={onHelp} foot={<>
      <button type="button" className={next ? "pi-btn2" : "intro-btn"} onClick={retry} disabled={busy} style={next ? { marginTop:0 } : undefined}>{busy ? "…" : t("noacc.gm.retry")}</button>
      <OtherWallet wallet={wallet} onSwitch={onSwitch} />
    </>}>
      <h1 className="pi-t">{t("noacc.gm.title")}</h1>
      <p className="pi-s">{t("noacc.gm.body2")}</p>
      {next && (
        <div data-gate-next={next} className="pi-card">
          <p className="pi-k">{t("noacc.next.label")}</p>
          <b>{t(`noacc.next.${next}`)}</b>
          {/* What it is and how to get there, in fixed words (the topics of lib/explain.js). */}
          {why && <p data-why={next} className="pi-s" style={{ whiteSpace:"pre-line", marginBottom:14 }}>{t(`why.${next}`)}</p>}
          {next === "main"
            ? <button type="button" className="intro-btn" onClick={onSwitch}>{t("noacc.switch")}</button>
            : <a className="intro-btn" href={GM_PAGE} target="_blank" rel="noopener noreferrer">{t("noacc.next.open")}</a>}
          {onAsk ? <button type="button" data-gate-ask className="pi-btn2" onClick={onAsk}>{t("ask.gate")}</button>
            : !why && <button type="button" data-gate-why className="pi-btn2" onClick={() => setWhy(true)}>{t("ask.explain")}</button>}
        </div>
      )}
      <ul className="pi-list">
        {/* VeBetterDAO's rule for app rewards, then the Passport (server: gmStatus). */}
        {row(gm?.has ?? null, t("noacc.gm.hasNft"), "nft")}
        {row(gm?.main ?? null, t("noacc.gm.main"), "main")}
        {row(gm?.clean ?? null, t("noacc.gm.clean"), "clean")}
        {row(gm?.voted ?? null, t("noacc.gm.voted"), "voted")}
        {row(gm?.gm ?? null, t("noacc.gm.level"), "level")}
        {row(gm?.has === true ? (gm?.person ?? null) : null, t("noacc.gm.passport"), "passport")}
      </ul>
      {gm?.gm === false && Number(gm?.level) > 0 && <p data-gm-level className="pi-note">{t("noacc.gm.levelIs", { level: gm.level })}</p>}
      {gm && ["has", "main", "clean", "voted", "gm"].some((k) => gm[k] === null) && <p className="pi-note">{t("noacc.gm.unread")}</p>}
      {!next && <p className="pi-note"><a href={GM_PAGE} target="_blank" rel="noopener noreferrer">{t("noacc.gm.get")}</a></p>}
    </Entry>
  );
}
