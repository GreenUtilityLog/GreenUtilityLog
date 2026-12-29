// The owner's admin screen, split out of App.jsx and loaded on demand (React.lazy).
// Dutch only (the owner asked for it): it is for the app's owner, not for users.
import { createContext, useContext, useState, useEffect, useRef } from "react";
import { endorsementLow } from "./lib/endorsement.js";
import { REWARD_API, NETWORK } from "./network.js";
import { flagNl } from "./adminFlags.js";
import { fetchOnChainLeaderboard, fetchWalletHistory, fetchPoolBalance, fetchDiagnostics } from "./leaderboard.js";
import { ACTIVE_NODE, CONTRACTS, VEBETTER_APP_ID, NETWORK_LABEL, EXPLORER, OVERLAY_INSET, UTIL_ICONS, getColorBg, fetchT, useDialog } from "./App.jsx";
import { fmtDay, normDecimal, shortAddr } from "./lib/format.js";
import { UTILS } from "./lib/rules.js";
import { Icon, IconTile } from "./screens/ui.jsx";
import { COLOR, DARK, FONT, TINTS, TINTS_DARK } from "./theme.js";

// A reading typed in: an empty field is not 0 (Number("") is 0, and "Set" with an
// emptied field used to set a meter's starting point to 0).
// Utility names in Dutch: UTILS (App.jsx) labels them in English, and rows carry the id.
// Each icon keeps one colour through the whole panel, from the app's own tints: drawn in
// the text's colour the panel had turned black on beige (the owner, 27 December).
const ICON_TINT = {
  ban: "orange", trash: "orange", flag: "amber", bolt: "amber", edit: "amber", coin: "green", check: "green", leaf: "green",
  camera: "blue", phone: "blue", info: "blue", search: "blue", refresh: "blue", drop: "blue", chart: "teal", receipt: "teal", clock: "teal", plus: "teal",
  users: "purple", user: "purple", invite: "purple", mail: "purple", shield: "green", lock: "amber", sliders: "purple",
};
const Theme = createContext(null);
// The app's line icon in a line of text. An icon without a tint (a warning), or one on a
// filled button (color="currentColor"), takes the text's colour.
const Em = ({ n, size = 14, color }) => {
  const dark = useContext(Theme) === DARK, tint = ICON_TINT[n];
  return <span data-em={n} style={{ display: "inline-block", verticalAlign: "-0.18em" }}><Icon name={n} size={size} color={color || (tint ? (dark ? TINTS_DARK : TINTS)[tint][0] : undefined)} /></span>;
};
const Tile = ({ n, size = 32 }) => <IconTile name={n} tint={ICON_TINT[n] || "grey"} T={useContext(Theme)} size={size} />;
// The warning colour: the light screen's brown was hard to read on the dark one.
const warnOf = (T) => (T === DARK ? T.electric : COLOR.warn);
const UTIL_NL = { electric: "Elektriciteit", gas: "Gas", water: "Water", solar: "Zonne-energie" };
const utilName = (id, fallback = id) => UTIL_NL[id] || fallback;

const isReading = (v) => String(v ?? "").trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0;

// Read-only admin overlay: every on-chain participant for this app, aggregated
// from RewardDistributed events. Monitoring only — payouts/blocking require the
// reward-distributor role (a backend), never the frontend.

// Admin actions on the wallet you've drilled into — block/unblock, reset its
// cooldown, and correct a meter's baseline right where you see the problem.
// Submissions the app's own photo checks couldn't confirm. They were all PAID —
// those checks false-positive on real phone photos, so they never hold a reward.
// This is the list that makes the word "noted" mean something: without it the app
// was telling users their submission was flagged while nothing was recorded.
function FlaggedPanel({ T, address, readApi, auto }) {
  const [state, setState] = useState({ status: "idle" });

  const load = async (opts) => {
    setState({ status: "loading" });
    try {
      const d = await readApi("/admin/flags", { targetWallet: address }, opts);
      setState({ status: "live", flags: d.flags || [] });
    } catch (e) {
      setState(e?.needsSession ? { status: "idle" } : { status: "error", error: e?.message || "verzoek mislukt" });
    }
  };

  useEffect(() => { if (auto) load({ sign: false }); }, []);

  const mono = "'SF Mono',Menlo,'Courier New',monospace";
  const btn = { background: "transparent", border: `1px solid ${T.border}`, borderRadius: 6, padding: "9px 12px", fontWeight: 700, fontSize: FONT.xs, color: T.textMid, cursor: "pointer" };

  if (state.status === "idle") {
    return (
      <div>
        <div style={{ fontSize:FONT.xs, color: T.textSoft, lineHeight: 1.6, marginBottom: 10 }}>
          Dingen om naar te kijken: een foto die de controles niet konden bevestigen, een walletcontrole, een uitbetaling die niet is vastgelegd, een verplaatst startpunt. Niets hiervan is tegengehouden.
        </div>
        <button onClick={() => load()} style={btn}>Bekijken</button>
      </div>
    );
  }
  if (state.status === "loading") return <div><div style={{ fontSize: FONT.xs, color: T.textSoft }}>Laden…</div></div>;
  if (state.status === "error") {
    return (
      <div>
        <div style={{ fontSize: FONT.xs, color: T.text, marginBottom: 10 }}><Em n="alert" /> {state.error}</div>
        <button onClick={() => load()} style={btn}>Opnieuw proberen</button>
      </div>
    );
  }

  const flags = state.flags || [];
  return (
    <div>
      {flags.length === 0 ? (
        <div style={{ fontSize: FONT.xs, color: T.textSoft, lineHeight: 1.6 }}>Geen voor deze wallet.</div>
      ) : flags.map((f) => (
        <div key={f.txid} style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, padding: "9px 11px", marginBottom: 6 }}>
          <div style={{ fontSize:FONT.xs, color: T.text, lineHeight: 1.5 }}>{flagNl(f.reason)}</div>
          <div style={{ fontSize:FONT.xs, color: T.textSoft, marginTop: 3, fontFamily: mono, wordBreak: "break-all" }}>
            {f.at ? new Date(f.at).toISOString().slice(0, 16).replace("T", " ") : "—"} · {String(f.txid).slice(0, 14)}…
          </div>
        </div>
      ))}
      <div style={{ fontSize:FONT.xs, color: T.textSoft, marginTop: 8, lineHeight: 1.6 }}>
        Deze zijn uitbetaald. Eén melding betekent meestal een wazige foto; veel van één wallet is het bekijken waard.
      </div>
    </div>
  );
}

// The access pass: what actually lets a wallet earn once passes are switched on.
// Not an NFT and deliberately so — it has to be revocable and cost nothing to issue,
// and an admin hands them out one wallet at a time.
//
// Note this is a different thing from the VeBetterDAO passport below: that one is
// VeBetterDAO's bot check on the whole ecosystem, this one is our own guest list.
// Who may use THIS version (this server; mainnet and the test copy each have their
// own): wallets with a GM NFT + Passport, only wallets with a role, or everyone.
// Admins always get in. Reading the
// current setting needs no signature (/health); changing it does.
function AccessModePanel({ T, onAdminApi, onToast }) {
  const [mode, setMode] = useState(null);   // "gm" | "roles" | "everyone" | null (unknown)
  const [busy, setBusy] = useState("");
  useEffect(() => {
    let stop = false;
    fetchT(`${REWARD_API.replace(/\/$/, "")}/health`).then(r => (r.ok ? r.json() : null))
      .then(h => { if (!stop && ["gm", "roles", "everyone"].includes(h?.access)) setMode(h.access); })
      .catch(() => {});
    return () => { stop = true; };
  }, []);
  const set = async (m) => {
    if (m === mode) return;
    setBusy(m);
    try {
      const d = await onAdminApi("/admin/access", { mode: m });
      setMode(d.access);
      onToast?.(d.access === "gm" ? "Alleen wallets met een GM NFT en een Passport kunnen deze versie nu gebruiken"
        : d.access === "roles" ? "Alleen wallets met een rol kunnen deze versie nu gebruiken" : "Iedereen kan deze versie nu gebruiken");
    } catch (e) {
      onToast?.(`❌ ${e?.message || "toegang kon niet worden gewijzigd"}`);
    } finally { setBusy(""); }
  };
  const opt = (m, label, sub) => {
    const on = mode === m;
    return (
      <button type="button" onClick={() => set(m)} disabled={!!busy} aria-pressed={on}
        style={{flex:1,minWidth:0,textAlign:"left",background:on ? (T.green5 || T.bgAlt) : T.card,border:`1px solid ${on ? (T.green3 || T.border) : T.border}`,borderRadius:6,padding:"9px 10px",cursor:busy ? "default" : "pointer",opacity:busy && busy !== m ? .6 : 1}}>
        <div style={{fontSize:FONT.xs,fontWeight:800,color:T.text}}>{busy === m ? "…" : (on ? "● " : "○ ")}{label}</div>
        <div style={{fontSize:FONT.xs,color:T.textSoft,marginTop:2,lineHeight:1.4}}>{sub}</div>
      </button>
    );
  };
  return (
    <div style={{background:T.card,border:`1px solid ${T.border}`,borderRadius:10,padding:"11px 12px",marginBottom:12}}>
      <div style={{fontSize:FONT.xs,fontWeight:800,textTransform:"uppercase",letterSpacing:".6px",color:T.textSoft,marginBottom:8}}>
        <Em n="lock" /> Wie kan deze versie gebruiken · {NETWORK_LABEL}
      </div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        {opt("gm", "GM NFT + Passport", "VeBetterDAO-leden: een Galaxy Member NFT en een Passport die ze als persoon telt. Rollen tellen niet mee.")}
        {opt("roles", "Alleen met een rol", "Testers en gebruikers die je hebt toegevoegd. Alle anderen zien een 'geen toegang'-scherm.")}
        {opt("everyone", "Iedereen", "Elke wallet kan de app gebruiken en verdienen.")}
      </div>
      <div style={{fontSize:FONT.xs,color:T.textSoft,marginTop:8,lineHeight:1.5}}>
        {mode ? "Admins komen er altijd in. Iemand een rol geven: tik op de wallet in de lijst → Details → Rol." : "Kon de huidige instelling niet lezen — kiezen werkt nog steeds."}
      </div>
    </div>
  );
}

const ROLE_OPTIONS = [
  { id: "tester", label: "Tester" },
  { id: "user",   label: "Gebruiker" },
];

function AccessPassPanel({ T, address, onAdminApi, onAdminRead = onAdminApi, auto, onToast }) {
  const [state, setState] = useState({ status: "idle" });
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");
  const [role, setRole] = useState("tester");

  const load = async (opts) => {
    setState({ status: "loading" });
    try {
      const d = await onAdminRead("/admin/lookup", { targetWallet: address }, opts);
      setState({ status: "live", pass: d.pass || null, requirePass: !!d.requirePass, access: d.access || "", kycReset: d.kycReset ?? null });
      if (ROLE_OPTIONS.some(r => r.id === d.pass?.tier)) setRole(d.pass.tier);
    } catch (e) {
      setState(e?.needsSession ? { status: "idle" } : { status: "error", error: e?.message || "verzoek mislukt" });
    }
  };

  const act = async (grant, tier = role) => {
    setBusy(grant ? "grant" : "revoke");
    try {
      const d = await onAdminApi("/admin/pass", { targetWallet: address, grant, ...(grant ? { tier } : {}), ...(grant && note.trim() ? { note: note.trim() } : {}) });
      setState((s) => ({ ...s, status: "live", pass: d.pass || null, requirePass: !!d.requirePass, access: d.access || s.access || "" }));
      onToast?.(grant ? `🎟️ Rol ${d.pass?.tier === "user" ? "gebruiker" : "tester"} gegeven (pas #${d.pass?.no})` : "🎟️ Rol ingetrokken");
      setNote("");
    } catch (e) {
      onToast?.(`❌ ${e?.message || "actie mislukt"}`);
    } finally { setBusy(""); }
  };

  useEffect(() => { if (auto) load({ sign: false }); }, []);

  const mono = "'SF Mono',Menlo,'Courier New',monospace";
  const btn = (bg, fg, dis) => ({ background: bg, color: fg, border: bg === "transparent" ? `1px solid ${T.border}` : "none", borderRadius: 6, padding: "9px 12px", fontWeight: 700, fontSize: FONT.xs, cursor: dis ? "default" : "pointer", opacity: dis ? 0.6 : 1, whiteSpace: "nowrap" });

  if (state.status === "idle") {
    return (
      <div>
        <div style={{ fontSize:FONT.xs, color: T.textSoft, lineHeight: 1.6, marginBottom: 10 }}>Tester of gebruiker. Met "Alleen met een rol" aan kunnen alleen wallets met een rol deze versie gebruiken en verdienen.</div>
        <button onClick={() => load()} style={btn("transparent", T.textMid, false)}>Bekijken</button>
      </div>
    );
  }
  if (state.status === "loading") return <div><div style={{ fontSize: FONT.xs, color: T.textSoft }}>Laden…</div></div>;
  if (state.status === "error") {
    return (
      <div>
        <div style={{ fontSize: FONT.xs, color: T.text, marginBottom: 10 }}><Em n="alert" /> {state.error}</div>
        <button onClick={() => load()} style={btn("transparent", T.textMid, false)}>Opnieuw proberen</button>
      </div>
    );
  }

  const p = state.pass;
  return (
    <div>
      {p ? (
        <div style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, padding: "10px 12px", marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ fontSize: FONT.sm, fontWeight: 800, color: T.green3, fontFamily: mono }}>Pas #{p.no}</div>
            <span style={{ background: T.gasBg, color: T.textMid, borderRadius: 6, padding: "3px 7px", fontSize:FONT.xs, fontWeight: 800, textTransform: "uppercase" }}>{ROLE_OPTIONS.find(r => r.id === p.tier)?.label || p.tier}</span>
          </div>
          <div style={{ fontSize:FONT.xs, color: T.textSoft, marginTop: 4 }}>
            Uitgegeven {p.issuedAt ? new Date(p.issuedAt).toISOString().slice(0, 10) : "—"}{p.issuedBy ? ` door ${shortAddr(p.issuedBy)}` : ""}
          </div>
          {p.note ? <div style={{ fontSize:FONT.xs, color: T.textMid, marginTop: 4 }}>{p.note}</div> : null}
        </div>
      ) : (
        <div style={{ fontSize: FONT.xs, color: T.textMid, marginBottom: 10, lineHeight: 1.6 }}>
          Geen rol. {state.requirePass && <b>Deze wallet kan deze versie niet gebruiken.</b>}
        </div>
      )}

      {/* Signals reset by the VeBetterDAO Foundation after KYC: allowed in, shown here. */}
      {state.kycReset?.reset && (
        <div data-kyc-reset style={{ fontSize: FONT.xs, color: T.textMid, background: T.gasBg, borderRadius: 6, padding: "7px 9px", marginBottom: 10, lineHeight: 1.5 }}>
          <Em n="alert" /> Signalen gereset door de VeBetterDAO Foundation na KYC{state.kycReset.at ? ` op ${new Date(state.kycReset.at).toISOString().slice(0, 10)}` : ""}. Deze wallet is eerder gesignaleerd; hij mag erin. Blokkeer hem hier als dat nodig is.
        </div>
      )}
      <div role="radiogroup" aria-label="Rol" style={{ display: "flex", gap: 6, marginBottom: 8 }}>
        {ROLE_OPTIONS.map(r => {
          const on = role === r.id;
          return (
            <button key={r.id} type="button" role="radio" aria-checked={on}
              onClick={() => { setRole(r.id); if (p && p.tier !== r.id) act(true, r.id); }}
              disabled={!!busy}
              style={{ ...btn(on ? T.green3 : "transparent", on ? T.bg : T.textMid, !!busy), flex: 1 }}>
              {r.label}
            </button>
          );
        })}
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {!p && (
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Notitie (optioneel)" maxLength={140}
            style={{ flex: 1, minWidth: 140, boxSizing: "border-box", background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, padding: "8px 10px", fontSize: FONT.xs, color: T.text, outline: "none" }} />
        )}
        {p
          ? <button disabled={busy === "revoke"} onClick={() => act(false)} style={btn("transparent", T.textMid, busy === "revoke")}>{busy === "revoke" ? "…" : "Rol intrekken"}</button>
          : <button disabled={busy === "grant"} onClick={() => act(true)} style={btn(T.green3, T.bg, busy === "grant")}>{busy === "grant" ? "…" : `Rol ${role === "user" ? "gebruiker" : "tester"} geven`}</button>}
      </div>

      {!state.requirePass && (
        <div style={{ fontSize:FONT.xs, color: T.textSoft, marginTop: 8, lineHeight: 1.6 }}>
          {state.access === "gm"
            ? "Deze versie staat op \"GM NFT + Passport\": een rol bepaalt hier niet wie erin komt. Zet onder Instellingen & controles \"Alleen met een rol\" aan om rollen mee te laten tellen."
            : "Deze versie is nu open voor iedereen. Zet onder Instellingen & controles \"Alleen met een rol\" aan om rollen mee te laten tellen."}
        </div>
      )}
    </div>
  );
}

// The reason is public and permanent, and other apps read it: ready-made ones in
// English, without anything personal in them.
const SIGNAL_REASONS = [
  ["Zelfde foto", "Same meter photo submitted from several wallets"],
  ["Zelfde meter", "Same meter registered by several wallets"],
  ["Foto van scherm", "Photo of a screen instead of a real meter"],
  ["Meer wallets", "Several wallets used by one person"],
];

// The server's own words about a signal or a block, in Dutch.
function adminNl(e, fallback) {
  const m = String(e?.message || fallback);
  if (e?.why === "later") return "geen antwoord van de server. Het kan toch gelukt zijn: kijk over een minuut bij deze wallet voor je het opnieuw doet";
  if (/still being sent/.test(m)) return "het vorige signaal is nog onderweg. Kijk over tien minuten bij deze wallet";
  if (/already signalled/.test(m)) return "deze app heeft deze wallet al gesignaleerd";
  if (/^refusing to (signal|ban) an admin/.test(m)) return "een adminwallet kun je niet signaleren of blokkeren";
  if (/^signal reverted/.test(m)) return "het signaal is op de blockchain mislukt; er is niets vastgelegd";
  const revert = m.match(/^signal would revert: (.*)$/);
  return revert ? `het contract weigert dit signaal: ${revert[1]}` : m;
}

// Signal one wallet as a bot: pick a reason, confirm, sign once. `signaling` comes with
// the signals (/admin/signals) and says whether the server may do it yet.
function SignalForm({ T, address, already = false, signaling = null, onAdminApi, onAssignSignaler, onSignalled, onToast }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const small = { fontSize: FONT.xs, color: T.textMid, lineHeight: 1.6 };

  if (signaling?.authorized === false) {
    return (
      <div data-signal-off style={{ ...small, background: T.gasBg, border: `1px solid ${T.gasBorder}`, borderRadius: 6, padding: "10px 12px" }}>
        <Em n="info" /> <b>Signaleren staat nog niet aan.</b> Zet het één keer aan met de app-admin-wallet; daarna mag de server (<span style={{ fontFamily: "'SF Mono',Menlo,'Courier New',monospace", wordBreak: "break-all" }}>{signaling.signaler || "onbekend"}</span>) signalen indienen.
        {onAssignSignaler && signaling.contract && signaling.signaler && (
          <button data-signal-enable disabled={busy}
            onClick={async () => { setBusy(true); try { const tx = await onAssignSignaler({ passport: signaling.contract, signaler: signaling.signaler }); if (tx) await onSignalled?.(); } finally { setBusy(false); } }}
            style={{ display: "block", width: "100%", minHeight: 44, marginTop: 10, background: T.green3, color: T.bg, border: "none", borderRadius: 6, padding: "9px 12px", fontWeight: 700, fontSize: FONT.xs, cursor: busy ? "default" : "pointer", opacity: busy ? 0.6 : 1 }}>
            {busy ? "…" : "Signaleren aanzetten"}
          </button>
        )}
      </div>
    );
  }

  const text = reason.trim(), ready = text.length >= 3 && !busy;
  const send = async () => {
    if (!window.confirm(`${address} ${already ? "NOG EEN KEER" : "als bot"} signaleren?\n\nReden: ${text}\n\nDit geldt voor alle VeBetter-apps, is voor iedereen te zien en kun je zelf niet terugdraaien. Alleen hier laten stoppen? Gebruik dan Blokkeren.`)) return;
    setBusy(true);
    try {
      const d = await onAdminApi("/admin/signal", { targetWallet: address, reason: text, ...(already ? { again: true } : {}) }, { ms: 120000 });
      onToast?.(d.already ? "🚩 Deze wallet was net al gesignaleerd; er is geen tweede signaal verstuurd" : `🚩 Gesignaleerd — tx ${String(d.txid || "").slice(0, 10)}…`);
      setReason("");
      await onSignalled?.();
    } catch (e) {
      onToast?.(`❌ ${adminNl(e, "signaleren mislukt")}`);
      // It may have gone out, or been there already: show what the chain says now.
      onSignalled?.();
    }
    finally { setBusy(false); }
  };
  return (
    <div data-signal-form>
      {already && <div style={{ ...small, color: warnOf(T), marginBottom: 8 }}><Em n="alert" /> Deze app heeft deze wallet al gesignaleerd. Nog een keer telt extra mee.</div>}
      <div style={{ ...small, fontWeight: 700, color: T.text, marginBottom: 6 }}>Waarom? Kies een reden of typ er zelf een</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))", gap: 6, marginBottom: 8 }}>
        {SIGNAL_REASONS.map(([label, en]) => (
          <button key={label} data-signal-reason aria-pressed={reason === en} onClick={() => setReason(reason === en ? "" : en)}
            style={{ minHeight: 40, background: reason === en ? (T.green5 || T.card) : T.card, border: `1px solid ${reason === en ? (T.green4 || T.green3) : T.border}`, borderRadius: 6, padding: "8px 6px", fontSize: FONT.xs, fontWeight: 700, color: reason === en ? T.green3 : T.textMid, cursor: "pointer" }}>{label}</button>
        ))}
      </div>
      <textarea data-signal-text aria-label="Reden" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={256} placeholder="Reden, liefst in het Engels"
        style={{ width: "100%", boxSizing: "border-box", resize: "vertical", background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, padding: "8px 10px", font: "inherit", fontSize: FONT.xs, lineHeight: 1.5, color: T.text, outline: "none" }} />
      <div style={{ ...small, color: T.textSoft, margin: "4px 0 8px" }}>Voor iedereen te zien en blijvend: zet er geen namen, adressen of meternummers in.</div>
      <button data-signal-send disabled={!ready} onClick={send}
        style={{ width: "100%", minHeight: 44, background: COLOR.danger, color: COLOR.white, border: "none", borderRadius: 6, padding: "9px 12px", fontWeight: 700, fontSize: FONT.xs, cursor: ready ? "pointer" : "default", opacity: ready ? 1 : 0.5 }}>
        {busy ? "Bezig…" : <><Em n="flag" color="currentColor" /> Signaleer als bot</>}
      </button>
    </div>
  );
}

// VeBetterDAO's own sybil defence, for one wallet. Reading it needs no permission
// and is the useful half: the passport's verdict on a wallet is ecosystem-wide, so
// a tester who isn't counted as a person here isn't counted anywhere.
//
// Signalling is the other half and is a genuine accusation — it costs the wallet
// standing across every VeBetter app, not just this one. Blocking someone locally
// is /admin/ban; this is not that, and the UI says so.
function PassportPanel({ T, address, self = false, signals = null, signaling = null, onSignalled, onAdminApi, onAssignSignaler, onToast }) {
  return (
    <div>
      {signals && <div style={{ fontSize: FONT.xs, color: warnOf(T), lineHeight: 1.6, marginBottom: 10 }}><SignalList T={T} signal={signals} /></div>}
      {!self && <SignalForm T={T} address={address} already={!!signals?.by?.some((x) => x.own)} signaling={signaling} onAdminApi={onAdminApi} onAssignSignaler={onAssignSignaler} onSignalled={onSignalled} onToast={onToast} />}
      <div style={self ? undefined : { borderTop: `1px solid ${T.border}`, marginTop: 14, paddingTop: 12 }}><PassportVerdict T={T} address={address} onAdminApi={onAdminApi} /></div>
    </div>
  );
}

function PassportVerdict({ T, address, onAdminApi }) {
  const [state, setState] = useState({ status: "idle" });

  const load = async () => {
    setState({ status: "loading" });
    try {
      const d = await onAdminApi("/admin/passport", { wallets: [address] });
      setState({ status: "live", status_: d.status, p: (d.passports || {})[address.toLowerCase()] || null });
    } catch (e) {
      setState({ status: "error", error: e?.message || "verzoek mislukt" });
    }
  };

  const mono = "'SF Mono',Menlo,'Courier New',monospace";
  const btn = (bg, fg, dis) => ({ background: bg, color: fg, border: bg === "transparent" ? `1px solid ${T.border}` : "none", borderRadius: 6, padding: "9px 12px", fontWeight: 700, fontSize: FONT.xs, cursor: dis ? "default" : "pointer", opacity: dis ? 0.6 : 1, whiteSpace: "nowrap" });

  if (state.status === "idle") {
    return (
      <div>
        <div style={{ fontSize:FONT.xs, color: T.textSoft, lineHeight: 1.6, marginBottom: 10 }}>
          Telt VeBetterDAO deze wallet nog als persoon? Bekijken vraagt één handtekening.
        </div>
        <button data-passport-load onClick={load} style={btn("transparent", T.textMid, false)}>Bekijken</button>
      </div>
    );
  }
  if (state.status === "loading") return <div><div style={{ fontSize: FONT.xs, color: T.textSoft }}>Laden…</div></div>;
  if (state.status === "error") {
    return (
      <div>
        <div style={{ fontSize: FONT.xs, color: T.text, lineHeight: 1.5, marginBottom: 10 }}><Em n="alert" /> Kon het Passport-contract niet lezen ({state.error}).</div>
        <button onClick={load} style={btn("transparent", T.textMid, false)}>Opnieuw proberen</button>
      </div>
    );
  }

  const { p } = state;
  const st = state.status_ || {};
  // null means the node didn't answer — say "unknown" rather than implying a verdict.
  const person = p?.isPerson;
  const pill = (bg, fg, text) => <span style={{ background: bg, color: fg, borderRadius: 6, padding: "3px 7px", fontSize:FONT.xs, fontWeight: 800 }}>{text}</span>;

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        {person === true && pill(T.green1, T.green3, "✓ Telt als persoon")}
        {person === false && pill(COLOR.wine, COLOR.white, "✕ Telt niet als persoon")}
        {person == null && pill(T.gasBg, T.textMid, "? Onbekend — node gaf geen antwoord")}
        {p?.blacklisted === true && pill(COLOR.wine, COLOR.white, "Op de zwarte lijst")}
      </div>

      {p?.reason ? (
        <div style={{ fontSize:FONT.xs, color: T.textMid, lineHeight: 1.6, marginBottom: 8 }}>
          Reden van het contract: <span style={{ fontFamily: mono }}>{p.reason}</span>
        </div>
      ) : null}

      <div style={{ display: "flex", gap: 16 }}>
        <div><span style={{ fontSize: FONT.md, fontWeight: 600, color: T.text, fontFamily: mono }}>{p?.signals ?? "–"}</span> <span style={{ fontSize:FONT.xs, color: T.textSoft }}>signalen totaal</span></div>
        <div><span style={{ fontSize: FONT.md, fontWeight: 600, color: T.text, fontFamily: mono }}>{p?.appSignals ?? "–"}</span> <span style={{ fontSize:FONT.xs, color: T.textSoft }}>van deze app</span></div>
        {st.threshold != null && <div><span style={{ fontSize: FONT.md, fontWeight: 600, color: T.textSoft, fontFamily: mono }}>{st.threshold}</span> <span style={{ fontSize:FONT.xs, color: T.textSoft }}>drempel</span></div>}
      </div>
    </div>
  );
}

// What the admin can do with one wallet, folded: four long cards under each other were
// hard to oversee (the owner, 26 December). One open at a time; opening loads it.
function WalletTools({ T, tools }) {
  const [open, setOpen] = useState(null);
  return (
    <div style={{ marginTop: 16, background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, overflow: "hidden" }}>
      {tools.map(([id, icon, label, body], i) => (
        <div key={id} style={i ? { borderTop: `1px solid ${T.border}` } : undefined}>
          <button data-wallet-tool={id} aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}
            style={{ width: "100%", minHeight: 48, display: "flex", alignItems: "center", gap: 10, background: "transparent", border: "none", padding: "10px 14px", font: "inherit", fontSize: FONT.sm, fontWeight: 700, color: T.text, textAlign: "left", cursor: "pointer" }}>
            <Tile n={icon} /><span style={{ flex: 1 }}>{label}</span><span style={{ color: T.textSoft, fontSize: FONT.xs }}>{open === id ? "▲" : "▼"}</span>
          </button>
          {open === id && <div style={{ padding: "12px 14px 14px", background: T.bgAlt, borderTop: `1px solid ${T.border}` }}>{body}</div>}
        </div>
      ))}
    </div>
  );
}

function WalletAdminActions({ T, address, meters, onAdminApi, onAdminRead = onAdminApi, onToast }) {
  const [busy, setBusy] = useState("");
  const [vals, setVals] = useState({});         // baseline inputs per meter
  const [renameVals, setRenameVals] = useState({}); // new-number inputs per meter
  const [add, setAdd] = useState({ meterNo: "", utility: "electric", reading: "" }); // register-a-meter form
  const [backendMeters, setBackendMeters] = useState(null); // meters registered on the backend (incl. just-added)
  // Show the on-chain-derived meters PLUS any backend-registered ones, deduped — so a
  // meter added via admin (no submission yet) is visible here too.
  const norm = (m) => `${m.utility}:${String(m.meterNo).toLowerCase()}`;
  const shown = (() => {
    const map = new Map();
    for (const m of (meters || [])) map.set(norm(m), m);
    for (const m of (backendMeters || [])) map.set(norm(m), { ...m, ...(map.get(norm(m)) || {}), numberOk: !!m.numberOk });
    return [...map.values()];
  })();
  const run = async (key, fn, okMsg) => {
    setBusy(key);
    try { const d = await fn(); onToast?.(okMsg(d)); }
    catch (e) { onToast?.(`❌ ${e?.message || "actie mislukt"}`); }
    finally { setBusy(""); }
  };
  const mono = "'SF Mono',Menlo,'Courier New',monospace";
  const btn = (bg, fg, dis) => ({ background: bg, color: fg, border: bg === "transparent" ? `1px solid ${T.border}` : "none", borderRadius: 6, padding: "9px 12px", fontWeight: 700, fontSize: FONT.xs, cursor: "pointer", opacity: dis ? 0.6 : 1, whiteSpace: "nowrap" });
  const inp = { flex: 1, minWidth: 0, boxSizing: "border-box", background: T.card, border: `1px solid ${T.border}`, borderRadius: 10, padding: "8px 10px", fontSize: FONT.xs, color: T.text, fontFamily: mono, outline: "none" };

  return (
    <div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button disabled={busy === "ban"} onClick={() => run("ban", () => onAdminApi("/admin/ban", { targetWallet: address, ban: true }), () => "🚫 Wallet geblokkeerd — hij kan niet meer claimen")} style={btn(COLOR.danger, COLOR.white, busy === "ban")}>{busy === "ban" ? "…" : <><Em n="ban" color="currentColor" /> Wallet blokkeren</>}</button>
        <button disabled={busy === "unban"} onClick={() => run("unban", () => onAdminApi("/admin/ban", { targetWallet: address, ban: false }), () => "✅ Wallet gedeblokkeerd")} style={btn("transparent", T.textMid, busy === "unban")}>{busy === "unban" ? "…" : "Deblokkeren"}</button>
        <button disabled={busy === "cd"} onClick={() => run("cd", () => onAdminApi("/admin/reset-cooldown", { targetWallet: address, utility: "electric" }), () => "✅ Wachttijd gereset")} style={btn("transparent", T.textMid, busy === "cd")}>{busy === "cd" ? "…" : <><Em n="clock" /> Wachttijd resetten</>}</button>
        {/* Reset wallet (the owner, 6 December): the server forgets its meters,
            starting points, reader links, cooldowns and progress; payouts on chain,
            flags, bans and passes stay. Asks first, then needs a signature. */}
        <button data-reset-wallet disabled={busy === "reset"} onClick={() => {
          if (!window.confirm(`${address.slice(0, 6)}…${address.slice(-4)} resetten?\n\nDe server vergeet de meters, startpunten, uitlezerkoppelingen, wachttijden en voortgang, zodat de wallet opnieuw begint als nieuw. Uitbetalingen on-chain, meldingen, blokkades en passen blijven.`)) return;
          run("reset", () => onAdminApi("/admin/reset-wallet", { targetWallet: address }), (d) => { setBackendMeters([]); return `✅ Wallet gereset — ${(d.meters || []).length} meter(s), ${d.readerLinks || 0} uitlezerkoppeling(en) en ${d.cloudLinks || 0} cloudkoppeling(en) verwijderd`; });
        }} style={btn("transparent", COLOR.danger, busy === "reset")}>{busy === "reset" ? "…" : "↺ Wallet resetten"}</button>
        <button disabled={busy === "load"} onClick={() => run("load", () => onAdminRead("/admin/lookup", { targetWallet: address }), (d) => { setBackendMeters(d.meters || []); return `✅ ${(d.meters || []).length} meter(s) geregistreerd op de backend`; })} style={btn("transparent", T.textMid, busy === "load")}>{busy === "load" ? "…" : <><Em n="search" /> Meters laden</>}</button>
      </div>

      {shown.length === 0 && (
        <div style={{ fontSize:FONT.xs, color: T.textSoft, marginTop: 10, lineHeight: 1.5 }}>Nog geen meters uit on-chain inzendingen. Tik op <b><Em n="search" /> Meters laden</b> om de meters op de backend te tonen, of voeg er hieronder een toe.</div>
      )}

      {shown.map((m, i) => (
        <div key={i} style={{ marginTop: 10, paddingTop: 10, borderTop: `1px solid ${T.border}` }}>
          <div style={{ fontSize:FONT.xs, color: T.textSoft, marginBottom: 5 }}><span style={{ fontFamily: mono, color: T.text }}>{m.meterNo}</span> · {utilName(m.utility)}{m.last != null ? ` · laatste stand ${m.last}` : ""}</div>
          <div style={{ display: "flex", gap: 8 }}>
            <input value={vals[m.meterNo] ?? ""} onChange={e => setVals(v => ({ ...v, [m.meterNo]: normDecimal(e.target.value) }))} type="text" inputMode="decimal" autoComplete="off" placeholder={`Stand corrigeren${m.last != null ? ` (bijv. ${m.last})` : ""}`} style={inp} />
            <button disabled={busy === "base" + i || !isReading(vals[m.meterNo])} onClick={() => run("base" + i, () => onAdminApi("/admin/set-baseline", { meterNo: m.meterNo, utility: m.utility, reading: Number(vals[m.meterNo]), targetWallet: address }), (d) => `✅ Startpunt gezet: ${d.meterNo} → ${d.baseline}`)} style={btn(T.green3, T.bg, busy === "base" + i || !isReading(vals[m.meterNo]))}>{busy === "base" + i ? "…" : "Zetten"}</button>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
            <input value={renameVals[m.meterNo] ?? ""} onChange={e => setRenameVals(v => ({ ...v, [m.meterNo]: e.target.value }))} placeholder="Meternummer wijzigen →" spellCheck={false} style={inp} />
            <button disabled={busy === "ren" + i || !(renameVals[m.meterNo] || "").trim()} onClick={() => run("ren" + i, () => onAdminApi("/admin/rename-meter", { oldMeterNo: m.meterNo, newMeterNo: (renameVals[m.meterNo] || "").trim(), utility: m.utility, targetWallet: address }), (d) => { setBackendMeters(prev => (prev || []).map(x => x.meterNo === m.meterNo && x.utility === m.utility ? { ...x, meterNo: d.meterNo } : x)); setRenameVals(v => ({ ...v, [m.meterNo]: "" })); return `✅ Meternummer gewijzigd → ${d.meterNo}`; })} style={btn("transparent", T.textMid, busy === "ren" + i || !(renameVals[m.meterNo] || "").trim())}>{busy === "ren" + i ? "…" : "Wijzigen"}</button>
          </div>
          {/* The number is required on every photo (29 December); this lets one meter
              through whose number can't be photographed together with the display. */}
          <button data-number-ok disabled={busy === "num" + i} onClick={() => run("num" + i, () => onAdminApi("/admin/number-ok", { meterNo: m.meterNo, utility: m.utility, ok: !m.numberOk }), (d) => { setBackendMeters(prev => { const list = prev || []; const has = list.some(x => norm(x) === norm(m)); return has ? list.map(x => norm(x) === norm(m) ? { ...x, numberOk: d.numberOk } : x) : [...list, { ...m, numberOk: d.numberOk }]; }); return `✅ ${d.numberOk ? "Foto's van deze meter mogen zonder meternummer" : "Het meternummer moet weer op elke foto staan"}`; })} style={{ ...btn("transparent", T.textMid, busy === "num" + i), marginTop: 6 }}>{busy === "num" + i ? "…" : m.numberOk ? "Meternummer weer verplicht op de foto" : "Foto's zonder meternummer toestaan"}</button>
        </div>
      ))}

      {/* Register / add a meter to this wallet (e.g. before their first submission,
          or to add a second utility). Sets its server-side baseline + ownership. */}
      <div style={{ marginTop: 12, paddingTop: 10, borderTop: `1px solid ${T.border}` }}>
        <div style={{ fontSize:FONT.xs, fontWeight: 700, color: T.textSoft, marginBottom: 5 }}><Em n="plus" /> Meter toevoegen aan deze wallet</div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input value={add.meterNo} onChange={e => setAdd(a => ({ ...a, meterNo: e.target.value }))} placeholder="Meternummer" spellCheck={false} style={{ ...inp, flex: "2 1 120px" }} />
          <select value={add.utility} onChange={e => setAdd(a => ({ ...a, utility: e.target.value }))} style={{ ...inp, flex: "1 1 90px", fontFamily: "inherit", cursor: "pointer" }}>
            {UTILS.map(u => <option key={u.id} value={u.id}>{utilName(u.id, u.label)}</option>)}
          </select>
          <input value={add.reading} onChange={e => setAdd(a => ({ ...a, reading: normDecimal(e.target.value) }))} type="text" inputMode="decimal" autoComplete="off" placeholder="Huidige stand" style={{ ...inp, flex: "1 1 100px" }} />
          <button disabled={busy === "add" || !add.meterNo.trim() || !isReading(add.reading)} onClick={() => run("add", () => onAdminApi("/admin/set-baseline", { meterNo: add.meterNo.trim(), utility: add.utility, reading: Number(add.reading), targetWallet: address }), (d) => { const nm = { utility: add.utility, meterNo: add.meterNo.trim().toLowerCase(), last: Number(add.reading) }; setBackendMeters(prev => { const cur = prev || []; return cur.some(x => norm(x) === norm(nm)) ? cur : [...cur, nm]; }); setAdd({ meterNo: "", utility: "electric", reading: "" }); return `✅ Meter toegevoegd: ${d.meterNo} (${utilName(d.utility)})`; })} style={btn(T.green3, T.bg, busy === "add" || !add.meterNo.trim() || !isReading(add.reading))}>{busy === "add" ? "…" : "Toevoegen"}</button>
        </div>
      </div>

      <div style={{ fontSize:FONT.xs, color: T.textSoft, marginTop: 10, lineHeight: 1.5 }}>Elke actie vraagt één wallethandtekening (bewijs dat je admin bent). Zetten corrigeert een verkeerd ingevoerde stand als startpunt; Wijzigen past een verkeerd meternummer aan (het startpunt gaat mee); Toevoegen registreert een meter + startpunt voor deze wallet. Meters en startpunten staan op de backend, niet op de chain.</div>
    </div>
  );
}

// One row in a wallet's "Recent submissions" list. Renders the submission clearly
// per type (meter reading vs eco bonus) and — when the server's photo archive is on
// — lets an admin pull up the actual photo behind the payout or erase it.
function SubmissionRow({ r, T, onAdminApi, onAdminRead = onAdminApi, onToast, archiveOn }) {
  const MONO = "'SF Mono',Menlo,'Courier New',monospace";
  const isEco = !!r.appliance || r.type === "eco";
  const p = parseFloat(r.prev), c = parseFloat(r.cur);
  const usage = (Number.isFinite(p) && Number.isFinite(c)) ? +(c - p).toFixed(2) : null;
  const unit = (UTILS.find((x) => x.id === r.type)?.unit) || "kWh";
  const txUrl = r.txHash ? `${EXPLORER}/transactions/${r.txHash}` : null;
  // A reader-sourced payout has no photo by design, so the camera would only ever
  // report its absence. Empty source means a payout from before this was recorded:
  // unknown, so the button stays and the message keeps naming both possibilities.
  // Every source without a photo: a pushed reading, and the Powerfox and Tibber
  // clouds the server reads itself ("enode" is in older payouts on chain).
  const fromReader = ["push", "reader", "powerfox", "tibber", "mojelektro", "enode"].includes(r.source);
  const canPhoto = archiveOn && !!r.txHash && !fromReader;
  const [photo, setPhoto] = useState({ status: "idle", dataUrl: null }); // idle|loading|shown|none|deleted|busy

  const loadPhoto = async (e) => {
    e.stopPropagation();
    if (photo.status === "shown") { setPhoto({ status: "idle", dataUrl: null }); return; } // toggle closed
    setPhoto({ status: "loading", dataUrl: null });
    try {
      const d = await onAdminRead("/admin/photo", { txid: r.txHash });
      if (d.found && d.dataUrl) setPhoto({ status: "shown", dataUrl: d.dataUrl });
      else {
        setPhoto({ status: "none", dataUrl: null });
        onToast?.(d.reason === "expired"
          ? `Deze foto is bewaard, maar de bewaartermijn van ${d.retentionDays} dagen is voorbij, dus de opslag heeft hem verwijderd`
          : d.enabled === false
            ? "Het fotoarchief staat uit op de backend"
            // Two causes, and the backend cannot tell them apart: both paths write the
            // same on-chain metadata. Naming only one of them told an admin something
            // false — usually about an automatic submission, which never has a photo
            // because no camera was ever involved.
            : "Geen foto gevonden. Deze uitbetaling is van vóór het fotoarchief aanstond, of kwam van een uitlezer — latere uitbetalingen hebben hun bron erbij, dus nieuwere regels zeggen welke.");
      }
    } catch (err) { setPhoto({ status: "idle", dataUrl: null }); onToast?.(`⚠️ ${err.message}`); }
  };
  const deletePhoto = async (e) => {
    e.stopPropagation();
    if (!window.confirm("Deze foto uit de opslag verwijderen? Dit kan niet ongedaan worden gemaakt.")) return;
    setPhoto({ status: "busy", dataUrl: photo.dataUrl });
    try {
      await onAdminApi("/admin/photo-delete", { txid: r.txHash });
      setPhoto({ status: "deleted", dataUrl: null });
      onToast?.("🗑️ Foto verwijderd");
    } catch (err) { setPhoto({ status: "shown", dataUrl: photo.dataUrl }); onToast?.(`⚠️ ${err.message}`); }
  };

  const iconBtn = (label, onClick, disabled) => (
    <button onClick={onClick} disabled={disabled}
      style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"3px 7px",fontSize:FONT.xs,cursor:disabled?"default":"pointer",color:T.textMid,lineHeight:1}}>{label}</button>
  );

  return (
    <div style={{background:T.card,border:`1px solid ${T.border}`,borderRadius:10,marginBottom:6,overflow:"hidden"}}>
      <div style={{display:"flex",alignItems:"center",gap:10,padding:"10px 12px"}}>
        <Tile n={isEco ? "leaf" : "bolt"} />
        <div style={{flex:1,minWidth:0}}>
          <div style={{fontSize:FONT.xs,fontWeight:700,color:T.text}}>
            {isEco ? "Ecobonus" : "Meterstand"}
            {/* Say which payouts nobody looked at. A reader-sourced reading was never
                seen by a human and has no photo to check, so it is the row an admin
                most needs to recognise at a glance. */}
            {fromReader && (
              <span style={{marginLeft:6,fontSize:FONT.xs,fontWeight:800,letterSpacing:".6px",textTransform:"uppercase",color:T.eco||T.electric,border:`1px solid ${T.ecoBorder||T.border}`,background:T.ecoBg||T.bgAlt,borderRadius:6,padding:"1px 5px"}}>
                <Em n="bolt" /> Automatisch · geen foto
              </span>
            )}
            {!isEco && r.meterNo ? <span style={{fontWeight:400,color:T.textSoft,fontFamily:MONO,fontSize:FONT.xs}}> · #{r.meterNo}</span> : null}
          </div>
          <div style={{fontSize:FONT.xs,color:T.textSoft,fontFamily:MONO}}>
            {isEco
              ? (r.appliance ? `${r.appliance} in eco-modus` : "apparaat in eco-modus")
              : (usage != null ? `${r.prev} → ${r.cur} · ${usage} ${unit} verbruikt` : (r.cur !== "" ? `stand ${r.cur}` : "stand"))}
          </div>
          <div style={{fontSize:FONT.xs,color:T.textSoft,marginTop:2}}>{fmtDay(r.date)}{txUrl ? <> · <a href={txUrl} target="_blank" rel="noopener noreferrer" title="Bekijk deze transactie in de VeChain-explorer" style={{color:"inherit"}}>tx ↗</a></> : ""}</div>
        </div>
        {canPhoto && photo.status !== "deleted" && (
          <span onClick={(e) => e.stopPropagation()} style={{display:"flex",gap:4}}>
            {iconBtn(photo.status === "loading" ? "…" : photo.status === "shown" ? <><Em n="camera" /> ▲</> : <Em n="camera" />, loadPhoto, photo.status === "loading" || photo.status === "busy")}
            {photo.status === "shown" && iconBtn(<Em n="trash" />, deletePhoto, false)}
          </span>
        )}
        <div style={{fontSize:FONT.sm,fontWeight:800,color:T.green3,fontFamily:MONO,whiteSpace:"nowrap"}}>+{parseFloat(r.b3tr).toFixed(2)}</div>
      </div>
      {photo.status === "shown" && photo.dataUrl && (
        <div style={{padding:"0 12px 12px"}}>
          <img src={photo.dataUrl} alt="inzending" style={{maxWidth:"100%",borderRadius:6,border:`1px solid ${T.border}`,display:"block"}} />
        </div>
      )}
      {photo.status === "deleted" && (
        <div style={{padding:"0 12px 10px",fontSize:FONT.xs,color:T.textSoft}}><Em n="trash" /> Foto verwijderd.</div>
      )}
    </div>
  );
}

// ── How far a wallet got ──────────────────────────────────────────────────────
// The owner, 2 December: "No rewards yet" hid three different groups. In order:
// opened the app only; typed a meter in on the phone but never sent the first
// photo; sent the first photo (the starting point) and no reading since; readings
// recorded but none below the daily target; paid. Readings and refusals are counted
// by the server from 2 December on (progress); a wallet from before shows when its
// meter last had a reading.
const shortDate = (t) => (t ? new Date(t).toLocaleDateString("nl-NL", { day: "numeric", month: "short" }) : "");
const WEEK = 7 * 86400000;
export const recentRefusal = (r) => !!(r.progress?.refusal?.msg && Date.now() - (r.progress.refusal.at || 0) < WEEK);
export function stageOf(r) {
  const p = r.progress || {};
  if (!r.isNew) return { id: "paid", icon: "coin", text: `${r.count} uitbetaling${r.count !== 1 ? "en" : ""} on-chain${r.lastReadingAt ? ` · laatste stand ${shortDate(r.lastReadingAt)}` : ""}` };
  // Paid according to the server while the chain list doesn't have it (yet): a
  // node that couldn't be read, or a payout still on its way.
  if ((p.paid || 0) > 0) return { id: "paid", icon: "coin", text: `${p.paid} betaalde stand${p.paid !== 1 ? "en" : ""} (server) · laatste ${shortDate(p.lastPaid || p.last)}` };
  if ((p.n || 0) > 0) return { id: "reading", icon: "receipt", text: `${p.n} stand${p.n !== 1 ? "en" : ""} na het startpunt, nog geen onder het dagdoel · laatste ${shortDate(p.last)}` };
  if (r.hasMeter) return { id: "started", icon: "camera", text: `Startpunt gezet${r.lastReadingAt ? ` ${shortDate(r.lastReadingAt)}` : ""} · sindsdien geen stand${r.paired ? " · uitlezer gekoppeld" : ""}` };
  // Turned away by the access check (no GM NFT, no vote last round, …) the last
  // time it opened the app: why, in the server's words.
  if (r.gate?.msg) return { id: "blocked", icon: "ban", text: `Geweigerd door de toegangscontrole · ${shortDate(r.gate.at)}` };
  if ((r.meters || []).length) return { id: "typed", icon: "edit", text: `Meter ingevoerd op de telefoon · eerste foto nog niet verstuurd${r.lastSeen ? ` · laatst gezien ${shortDate(r.lastSeen)}` : ""}` };
  return { id: "opened", icon: "phone", text: `App geopend · nog geen meter${r.lastSeen ? ` · laatst gezien ${shortDate(r.lastSeen)}` : ""}` };
}
// One archived photo, loaded with the admin session (no signature: viewing is
// reading). A tap makes it full width. Says why when there is none.
function PhotoThumb({ T, id, readApi, flag = null, big = false }) {
  const [st, setSt] = useState({ status: "loading" });
  const [wide, setWide] = useState(big);
  useEffect(() => {
    let gone = false;
    readApi("/admin/photo", { txid: id })
      .then((d) => { if (gone) return; setSt(d.found && d.dataUrl ? { status: "shown", dataUrl: d.dataUrl } : { status: "none", why: d.enabled === false ? "archief staat uit" : d.reason === "expired" ? `ouder dan ${d.retentionDays} dagen` : "niet bewaard" }); })
      .catch((e) => { if (!gone) setSt({ status: "none", why: e?.message || "kon niet laden" }); });
    return () => { gone = true; };
  }, [id]);
  const ring = flag ? COLOR.flagRing : T.border;
  return (
    <figure data-photo={id} style={{margin:0,gridColumn:wide ? "1 / -1" : undefined}}>
      {st.status === "shown"
        ? <img src={st.dataUrl} alt={flag ? `Foto met melding: ${flag}` : "Meterfoto"} onClick={() => setWide(!wide)}
            style={{display:"block",width:"100%",aspectRatio:wide ? "auto" : "1 / 1",objectFit:wide ? "contain" : "cover",borderRadius:8,border:`2px solid ${ring}`,background:T.bgAlt,cursor:"zoom-in"}} />
        : <div style={{display:"grid",placeItems:"center",aspectRatio:"1 / 1",borderRadius:8,border:`2px dashed ${ring}`,fontSize:FONT.xs,color:T.textSoft,textAlign:"center",padding:6}}>{st.status === "loading" ? "…" : st.why}</div>}
      {flag && <figcaption style={{fontSize:FONT.xs,color:warnOf(T),lineHeight:1.35,marginTop:3,overflowWrap:"anywhere"}}><Em n="flag" /> {flag}</figcaption>}
    </figure>
  );
}

// The photo strip of one wallet in its dropdown: its archived photos, newest
// first, flagged ones ringed in orange with the reason.
function WalletPhotos({ T, addr, readApi }) {
  const [st, setSt] = useState({ status: "loading" });
  useEffect(() => {
    readApi("/admin/photos", { targetWallet: addr })
      .then((d) => setSt({ status: "live", ...d }))
      .catch((e) => setSt({ status: "error", error: e?.message || "kon niet laden" }));
  // Read once, when it opens.
  }, []);
  if (st.status === "loading") return <div style={{fontSize:FONT.xs,color:T.textSoft,marginTop:8}}>Foto's laden…</div>;
  if (st.status === "error") return <div style={{fontSize:FONT.xs,color:T.gas,marginTop:8}}><Em n="alert" /> {st.error}</div>;
  if (!st.enabled) return <div data-photos-off style={{fontSize:FONT.xs,color:T.textSoft,marginTop:8}}><Em n="info" /> Het fotoarchief staat uit op de server.</div>;
  if (!st.photos?.length) return <div data-photos-none style={{fontSize:FONT.xs,color:T.textSoft,marginTop:8}}><Em n="info" /> Geen foto's bewaard voor deze wallet (ze worden {st.retentionDays} dagen bewaard).</div>;
  return (
    <div style={{marginTop:8}}>
      <div style={{fontSize:FONT.xs,color:T.textSoft,marginBottom:6}}><Em n="camera" /> {st.photos.length} foto{st.photos.length !== 1 ? "'s" : ""} van de laatste {st.retentionDays} dagen · tik op een foto om te vergroten</div>
      <div data-photo-grid style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",gap:8}}>
        {st.photos.map((p) => <PhotoThumb key={p.id} T={T} id={p.id} readApi={readApi} flag={p.flag} />)}
      </div>
    </div>
  );
}

// Which VeBetterDAO apps signalled a wallet as a bot, when and why (server/signals.js).
const signalApp = (x) => (x.own ? "deze app" : x.name || `onbekende app ${x.app.slice(0, 8)}…`);
function SignalList({ T, signal }) {
  if (!signal.by?.length) return <span>{signal.n}× — door welke app was nu niet te lezen</span>;
  return (
    <span data-signal-list>{signal.by.map((x) => (
      <span key={x.app} style={{display:"block",marginBottom:3}}>
        <b>{signalApp(x)}</b>{x.n > 1 ? ` ${x.n}×` : ""}{x.at ? ` · ${shortDate(x.at)}` : ""} · {x.reason ? `“${x.reason}”` : "geen reden opgegeven"}
        {x.txid && <>{" · "}<a href={`${EXPLORER}/transactions/${x.txid}`} target="_blank" rel="noopener noreferrer" style={{color:"inherit"}}>explorer ↗</a></>}
      </span>
    ))}</span>
  );
}

// All wallets checked at once, in one line: who is signalled, and by which apps. A tap
// shows only those wallets in the list.
function SignalsSummary({ T, signals, rows, active, onPick, onReload }) {
  const hit = rows.filter((r) => signals.by?.[r.addr.toLowerCase()]);
  const perApp = new Map();
  for (const r of hit) for (const x of signals.by[r.addr.toLowerCase()].by || []) perApp.set(signalApp(x), (perApp.get(signalApp(x)) || 0) + 1);
  const apps = [...perApp].sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} (${n})`);
  const busy = signals.status === "loading", bad = hit.length > 0;
  // Nothing could be read: that is not "none".
  const failed = !busy && (signals.status === "error" || (!signals.checked && signals.unread > 0));
  const text = { flex: 1, minWidth: 0, textAlign: "left", background: "transparent", border: "none", padding: 0, font: "inherit", fontSize: FONT.xs, lineHeight: 1.5, color: bad ? T.gas : T.text };
  const body = busy && !signals.by ? "Signaleringen controleren…"
    : failed ? `Kon de signaleringen nu niet lezen${signals.error ? ` (${signals.error})` : ""} — probeer het zo opnieuw`
    : <>
        <b>{bad ? `${hit.length} van ${signals.checked} wallets gesignaleerd als bot` : `Geen van de ${signals.checked} wallets is gesignaleerd`}</b>
        {bad && apps.length > 0 && <span style={{display:"block",color:T.textMid}}>door {apps.slice(0, 4).join(", ")}{apps.length > 4 ? ` en ${apps.length - 4} andere` : ""}</span>}
        {signals.unread > 0 && <span style={{display:"block",color:T.textSoft}}>{signals.unread} {signals.unread === 1 ? "wallet was" : "wallets waren"} niet te lezen</span>}
      </>;
  return (
    <div data-signals={busy ? "loading" : failed ? "error" : hit.length}
      style={{display:"flex",alignItems:"center",gap:10,background:bad ? T.gasBg : T.card,border:`1px solid ${bad ? T.gasBorder : T.border}`,borderRadius:10,padding:"10px 12px",marginBottom:8}}>
      <IconTile name={bad || failed ? "alert" : "shield"} tint={bad ? "orange" : failed || busy ? "grey" : "green"} T={T} size={28} />
      {bad ? <button data-signals-pick aria-pressed={active} onClick={onPick} style={{...text,cursor:"pointer"}}>{body}</button> : <div style={text}>{body}</div>}
      <button data-signals-reload disabled={busy} onClick={onReload}
        style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"6px 10px",minHeight:36,fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:busy ? "default" : "pointer",whiteSpace:"nowrap"}}>{busy ? "…" : "Opnieuw"}</button>
    </div>
  );
}

// What the admin sees when tapping a wallet in the list (the owner, 2 December:
// "show it in a dropdown when I tap the wallet"): everything the backend knows
// about it, and a way into the full wallet screen.
function WalletDropdown({ T, r, flags = [], signals = null, signaling = null, self = false, onOpen, onFunder, onKnownFunder, readApi, onAdminApi, onAssignSignaler, onSignalled, onBanned, onToast }) {
  const [panel, setPanel] = useState(null); // "signal" | "photos": one at a time
  const [banning, setBanning] = useState(false);
  const act = (on, danger) => ({ minWidth: 0, minHeight: 44, display: "flex", alignItems: "center", justifyContent: "center", gap: 6, background: on ? T.card : "transparent", border: `1px solid ${danger ? COLOR.danger : on ? T.textSoft : T.border}`, borderRadius: 6, padding: "8px 6px", font: "inherit", fontSize: FONT.xs, fontWeight: 700, color: danger ? T.gas : T.textMid, cursor: "pointer" });
  const setBan = async () => {
    const ban = !r.banned;
    if (ban && !window.confirm(`${r.addr.slice(0, 6)}…${r.addr.slice(-4)} blokkeren?\n\nDeze wallet kan dan in deze app niets meer claimen. Andere apps merken er niets van en je kunt het altijd terugdraaien.`)) return;
    setBanning(true);
    try {
      await onAdminApi("/admin/ban", { targetWallet: r.addr, ban });
      onToast?.(ban ? "🚫 Wallet geblokkeerd — hij kan niet meer claimen" : "✅ Wallet gedeblokkeerd");
      await onBanned?.();
    } catch (e) { onToast?.(`❌ ${adminNl(e, "actie mislukt")}`); }
    finally { setBanning(false); }
  };
  const p = r.progress || {};
  const line = (label, value, warn) => value ? (
    <div style={{display:"flex",gap:8,fontSize:FONT.xs,lineHeight:1.5,padding:"2px 0"}}>
      <span style={{flex:"0 0 92px",color:T.textSoft}}>{label}</span>
      <span style={{flex:1,minWidth:0,color:warn ? warnOf(T) : T.text,wordBreak:"break-word"}}>{value}</span>
    </div>
  ) : null;
  const meters = [
    ...(r.meters || []).map((m) => `${m} (op de telefoon)`),
    ...(r.hasMeter ? ["op de server (eerste foto verstuurd)"] : []),
  ];
  return (
    <div data-dropdown={r.addr.toLowerCase()} onClick={(e) => e.stopPropagation()}
      style={{margin:"0 0 8px",padding:"10px 12px",background:T.bgAlt,border:`1px solid ${T.border}`,borderTop:"none",borderRadius:"0 0 10px 10px"}}>
      {/* What the admin can do, on top and all in one place (the owner, 27 December:
          "I don't see the signalling any more", "as easy as possible"). */}
      <div data-wallet-actions style={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",gap:6,marginBottom:10}}>
        {onAdminApi && !self && <>
          <button data-signal-open aria-expanded={panel === "signal"} onClick={() => setPanel(panel === "signal" ? null : "signal")} style={act(panel === "signal", true)}><Em n="flag" /> Signaleren</button>
          <button data-ban disabled={banning} onClick={setBan} style={act(false, false)}><Em n="ban" /> {banning ? "…" : r.banned ? "Deblokkeren" : "Blokkeren"}</button>
        </>}
        {readApi && <button data-wallet-photos aria-expanded={panel === "photos"} onClick={() => setPanel(panel === "photos" ? null : "photos")} style={act(panel === "photos", false)}><Em n="camera" /> Foto's</button>}
        <button data-open-wallet onClick={onOpen} style={act(false, false)}><Em n="search" /> Details</button>
      </div>
      {panel === "signal" && (
        <div style={{borderBottom:`1px solid ${T.border}`,paddingBottom:12,marginBottom:10}}>
          <SignalForm T={T} address={r.addr} already={!!signals?.by?.some((x) => x.own)} signaling={signaling} onAdminApi={onAdminApi} onAssignSignaler={onAssignSignaler} onSignalled={onSignalled} onToast={onToast} />
        </div>
      )}
      {panel === "photos" && <div style={{borderBottom:`1px solid ${T.border}`,paddingBottom:12,marginBottom:10}}><WalletPhotos T={T} addr={r.addr} readApi={readApi} /></div>}
      {line("Wallet", <span style={{fontFamily:"'SF Mono',Menlo,'Courier New',monospace",fontSize:FONT.xs}}>{r.addr}</span>)}
      {line("Stap", <><Em n={stageOf(r).icon} /> {stageOf(r).text}</>)}
      {line("Waarom", r.gate?.msg, true)}
      {signals && line("Gesignaleerd", <SignalList T={T} signal={signals} />, true)}
      {line("Laatst geweigerd", r.progress?.refusal?.msg ? `${shortDate(r.progress.refusal.at)}: ${r.progress.refusal.msg}${(r.progress.refusals || 0) > 1 ? ` (${r.progress.refusals}× geweigerd)` : ""}` : null, true)}
      {line("Meter", meters.length ? meters.join(" · ") : "nog geen")}
      {line("Uitlezer", r.paired ? "gekoppeld" : null)}
      {line("Standen", (p.n || p.paid) ? `${p.n || 0} na het startpunt, ${p.paid || 0} betaald (geteld sinds 2 dec)` : null)}
      {line("Laatste stand", r.lastReadingAt ? shortDate(r.lastReadingAt) : null)}
      {line("On-chain", !r.isNew ? `${r.count} uitbetaling${r.count !== 1 ? "en" : ""} · ${r.b3tr.toFixed(2)} B3TR` : null)}
      {line("Gezien", r.lastSeen ? `eerst ${shortDate(r.firstSeen)} · laatst ${shortDate(r.lastSeen)}` : null)}
      {line("Gevuld door", r.funder ? (
        <span data-funder>
          <span style={{fontFamily:"'SF Mono',Menlo,'Courier New',monospace",fontSize:FONT.xs}}>{r.funder}</span>
          {" · "}<a href={`${EXPLORER}/accounts/${r.funder}`} target="_blank" rel="noopener noreferrer" style={{color:"inherit"}}>explorer ↗</a>
          {r.sameFunder > 0 && <>{" · "}<button data-same-funder onClick={() => onFunder?.(r.funder)}
            style={{background:"none",border:"none",padding:0,font:"inherit",color:T.text,textDecoration:"underline",cursor:"pointer"}}>
            {r.sameFunder} andere wallet{r.sameFunder !== 1 ? "s" : ""} hier uit deze bron</button></>}
          {/* Known sender (the owner, 19 December: the source was Coinbase): no more
              flags for it, and its "funded by" flags are marked done. */}
          {r.funderKnown != null ? (
            <span data-funder-known style={{display:"block",marginTop:4}}>
              ✓ Bekende afzender{r.funderKnown ? `: ${r.funderKnown}` : ""} — geeft geen meldingen meer
              {onKnownFunder && <>{" · "}<button data-funder-unknown onClick={() => onKnownFunder(r.funder, false)}
                style={{background:"none",border:"none",padding:0,font:"inherit",color:T.textMid,textDecoration:"underline",cursor:"pointer"}}>niet meer bekend</button></>}
            </span>
          ) : onKnownFunder && (
            <button data-funder-mark onClick={() => onKnownFunder(r.funder, true)}
              style={{display:"block",marginTop:6,background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"7px 10px",fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer"}}>
              ✓ Bekende afzender (bijvoorbeeld een beurs)
            </button>
          )}
        </span>
      ) : null)}
      {flags.length > 0 && line(<><Em n="flag" /> Meldingen ({flags.length})</>, (
        <span>{flags.slice().sort((a, b) => (b.at || 0) - (a.at || 0)).map((f) => (
          <span key={f.txid} style={{display:"block",marginBottom:3}}>{shortDate(f.at)}: {flagNl(f.reason)}</span>
        ))}</span>
      ), true)}
    </div>
  );
}

const STAGE_LABEL = { blocked: "Geweigerd", opened: "Alleen geopend", typed: "Geen eerste foto", started: "Alleen startpunt", reading: "Standen, niet betaald", paid: "Betaald", flagged: "Met melding", signalled: "Gesignaleerd" };

// The system in one line, from the same checks as "Settings & checks": green when
// payouts can go out, otherwise what is wrong, with a tap to the details.
export function healthProblems(diag) {
  const h = diag?.health, c = diag?.chain, out = [];
  if (!diag || diag.status === "loading") return null;
  if (diag.backend === false) out.push("server niet bereikbaar");
  if ((c?.distributorAuthorized ?? h?.distributorAuthorized) === false) out.push("distributor-rol ontbreekt");
  const rpOn = c?.rewardsPoolEnabled ?? h?.rewardsPoolEnabled;
  const pot = rpOn === true ? (c?.rewardsPoolB3TR ?? h?.rewardsPoolB3TR) : (c?.poolB3TR ?? h?.poolB3TR);
  if (pot != null && pot <= 0) out.push("de pot is leeg");
  const vtho = c?.distributorVTHO;
  if (!h?.delegation && vtho != null && vtho < 1) out.push("geen gas (VTHO)");
  if (c?.distributionPaused === true || h?.payoutsPaused === true) out.push("uitbetalingen gepauzeerd");
  return out;
}
// Too few endorsement points: two weeks' grace, then no more B3TR from the rounds (the
// owner, 28 December: found out by chance at 97).
function EndorsementLine({ T, health }) {
  const low = endorsementLow(health);
  if (!low) return null;
  return (
    <div data-endorsement={low.out ? "out" : "low"} style={{background:T.gasBg,border:`1px solid ${T.gasBorder}`,borderRadius:10,padding:"10px 12px",marginBottom:10,fontSize:FONT.xs,lineHeight:1.5,color:T.gas}}>
      <Em n="alert" /> <b>Ondersteuning op VeBetterDAO: {low.score ?? "?"} van {low.needed ?? "?"} punten.</b>{" "}
      {low.out
        ? "De app doet niet meer mee aan de rondes: er komt geen B3TR bij tot er genoeg ondersteuning is."
        : "Er is twee weken respijt; daarna doet de app niet meer mee aan de rondes. Zoek ondersteuners via de app-pagina op VeBetter."}
    </div>
  );
}
function HealthLine({ T, diag, onOpen }) {
  const problems = healthProblems(diag);
  const h = diag?.health, c = diag?.chain;
  const rpOn = c?.rewardsPoolEnabled ?? h?.rewardsPoolEnabled;
  const pot = h?.rewardBudget?.poolB3TR ?? (rpOn === true ? (c?.rewardsPoolB3TR ?? h?.rewardsPoolB3TR) : (c?.poolB3TR ?? h?.poolB3TR));
  const vtho = c?.distributorVTHO;
  const bad = problems && problems.length > 0;
  return (
    <button data-health={problems === null ? "checking" : bad ? "problem" : "ok"} onClick={onOpen}
      style={{display:"block",width:"100%",textAlign:"left",background:bad ? (T.gasBg || T.card) : T.card,border:`1px solid ${bad ? (T.gasBorder || T.border) : T.border}`,borderRadius:10,padding:"10px 12px",marginBottom:10,cursor:"pointer",fontSize:FONT.xs,lineHeight:1.5,color:bad ? T.gas : T.text}}>
      {problems === null
        ? <><Em n="shield" /> Systeem wordt gecontroleerd…</>
        : bad
          ? <><Em n="alert" /> <b>{problems.join(" · ")}</b> — tik voor de details</>
          : <><Em n="check" /> Uitbetalingen kunnen de deur uit{pot != null ? <> · pot <b>{Number(pot).toFixed(0)}</b> B3TR</> : null}{vtho != null && !h?.delegation ? <> · gas <b>{Number(vtho).toFixed(0)}</b> VTHO</> : null}</>}
    </button>
  );
}

// All flags in one place, newest first; a tap on one opens that wallet's line.
// "✓ Done" per flag and "✓ All done" mark them resolved on the server (one signature
// each, being a change): they leave this list and the count, but stay on record.
function FlagsSummary({ T, flags, open, onToggle, onPick, onResolve, busy, readApi }) {
  const [shown, setShown] = useState({});
  const list = (flags.list || []).slice().sort((a, b) => (b.at || 0) - (a.at || 0));
  const n = flags.total ?? list.length;
  const small = { background: "transparent", border: `1px solid ${T.border}`, borderRadius: 6, padding: "6px 10px", fontSize: FONT.xs, fontWeight: 700, color: T.textMid, cursor: "pointer", whiteSpace: "nowrap" };
  return (
    <div data-flags-summary style={{background:T.card,border:`1px solid ${n ? COLOR.flagBorder : T.border}`,borderRadius:10,marginBottom:8}}>
      <button onClick={onToggle} aria-expanded={open} data-flags-toggle
        style={{width:"100%",display:"flex",justifyContent:"space-between",alignItems:"center",background:"transparent",border:"none",padding:"10px 12px",cursor:n ? "pointer" : "default",fontSize:FONT.xs,fontWeight:700,color:n ? warnOf(T) : T.textSoft}}>
        <span><Em n="flag" /> {n} melding{n !== 1 ? "en" : ""}{n ? " om te bekijken" : ""}</span>
        {n > 0 && <span>{open ? "▲" : "▼"}</span>}
      </button>
      {open && onResolve && list.length > 1 && (
        <div style={{borderTop:`1px solid ${T.border}`,padding:"8px 12px",display:"flex",justifyContent:"flex-end"}}>
          <button data-flags-all-done disabled={!!busy} onClick={() => onResolve(list.map((f) => f.txid))} style={small}>{busy === "all" ? "…" : `✓ Alles klaar (${list.length})`}</button>
        </div>
      )}
      {open && list.map((f) => (
        <div key={f.txid} data-flag-item={String(f.addr || "").toLowerCase()}
          style={{borderTop:`1px solid ${T.border}`,padding:"8px 12px",display:"flex",flexWrap:"wrap",gap:10,alignItems:"flex-start"}}>
          <div role="button" tabIndex={0} onClick={() => onPick(f.addr)} onKeyDown={(e) => { if (e.key === "Enter") onPick(f.addr); }}
            style={{flex:1,minWidth:0,cursor:f.addr ? "pointer" : "default"}}>
            <div style={{fontSize:FONT.xs,color:T.textSoft,fontFamily:"'SF Mono',Menlo,'Courier New',monospace"}}>{shortDate(f.at)} · {f.addr ? `${f.addr.slice(0, 6)}…${f.addr.slice(-4)}` : "geen wallet"}</div>
            {/* overflowWrap: a transaction id in a reason ran off the screen. */}
            <div style={{fontSize:FONT.xs,color:T.text,lineHeight:1.45,marginTop:2,overflowWrap:"anywhere"}}>{flagNl(f.reason)}</div>
          </div>
          <div style={{display:"flex",flexDirection:"column",gap:6}}>
            {f.hasPhoto && readApi && <button data-flag-photo onClick={() => setShown((m) => ({ ...m, [f.txid]: !m[f.txid] }))} style={small}>{shown[f.txid] ? "▲ Foto" : <><Em n="camera" /> Foto</>}</button>}
            {onResolve && <button data-flag-done disabled={!!busy} onClick={() => onResolve([f.txid], f.txid)} style={small}>{busy === f.txid ? "…" : "✓ Klaar"}</button>}
          </div>
          {shown[f.txid] && <div style={{flexBasis:"100%"}}><PhotoThumb T={T} id={f.txid} readApi={readApi} big /></div>}
        </div>
      ))}
    </div>
  );
}

function FunnelSummary({ T, rows, active = null, onPick = null, activity = null, netSaving = null }) {
  const n = { blocked: 0, opened: 0, typed: 0, started: 0, reading: 0, paid: 0 };
  for (const r of rows) n[stageOf(r).id]++;
  const refused = rows.filter(recentRefusal).length;
  // The audit, 20 December: of the wallets without a first photo, did they try and
  // get turned away, or never send one? (A refusal is kept for signed submissions.)
  const typed = rows.filter((r) => stageOf(r).id === "typed");
  const triedTyped = typed.filter((r) => (r.progress?.refusals || 0) > 0 || r.progress?.refusal).length;
  // Each step is a filter for the list below.
  const cell = (icon, count, label, id) => (
    <button key={id} data-funnel={id} aria-pressed={active === id} onClick={() => onPick?.(id)} disabled={!onPick}
      style={{textAlign:"center",padding:"6px 2px",background:active === id ? (T.green5 || T.bgAlt) : "transparent",border:active === id ? `1px solid ${T.green4 || T.border}` : "1px solid transparent",borderRadius:8,cursor:onPick ? "pointer" : "default",color:"inherit",font:"inherit"}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:8,marginBottom:4,fontSize:FONT.md,fontWeight:700,color:T.text}}><Tile n={icon} size={28} /> {count}</div>
      <div style={{fontSize:FONT.xs,color:T.textSoft,lineHeight:1.3}}>{label}</div>
    </button>
  );
  return (
    <div style={{background:T.card,border:`1px solid ${T.border}`,borderRadius:10,padding:"6px 4px",marginBottom:8}}>
      <div data-funnel="total" style={{textAlign:"center",fontSize:FONT.xs,fontWeight:700,color:T.text,padding:"4px 0 2px"}}><Em n="users" /> {rows.length} wallet{rows.length !== 1 ? "s" : ""} in totaal</div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(3, minmax(0, 1fr))"}}>
        {cell("ban", n.blocked, "geweigerd", "blocked")}
        {cell("phone", n.opened, "alleen geopend", "opened")}
        {cell("edit", n.typed, "geen eerste foto", "typed")}
        {cell("camera", n.started, "alleen startpunt", "started")}
        {cell("receipt", n.reading, "standen, niet betaald", "reading")}
        {cell("coin", n.paid, "betaald", "paid")}
      </div>
      {onPick && <div style={{fontSize:FONT.xs,color:T.textSoft,textAlign:"center",paddingBottom:refused ? 2 : 4}}>Tik op een stap om alleen die wallets te zien</div>}
      {/* The grant milestones (11 December): active = a verified reading in the last
          30 days; retention = of the wallets that started N days ago or more, the
          share still sending readings N days after; net saving counts readings
          above the target against it. */}
      {activity && (
        <div data-activity style={{fontSize:FONT.xs,color:T.textMid,textAlign:"center",padding:"2px 6px 4px",lineHeight:1.5}}>
          <Em n="chart" /> {activity.active30} actief (30 dagen)
          {" · "}behouden 30 d: {activity.retention30?.cohort ? `${activity.retention30.kept}/${activity.retention30.cohort}` : "–"}
          {" · "}90 d: {activity.retention90?.cohort ? `${activity.retention90.kept}/${activity.retention90.cohort}` : "–"}
          {netSaving?.electric && <>{" · "}netto bespaard {Number(netSaving.electric.net).toFixed(1)} kWh over {netSaving.electric.readings} standen</>}
        </div>
      )}
      {typed.length > 0 && <div style={{fontSize:FONT.xs,color:T.textMid,textAlign:"center",paddingBottom:4}} data-funnel="typed-split"><Em n="edit" /> Geen eerste foto: {triedTyped} geprobeerd en geweigerd · {typed.length - triedTyped} nooit verstuurd</div>}
      {refused > 0 && <div style={{fontSize:FONT.xs,color:warnOf(T),textAlign:"center",paddingBottom:4}} data-funnel="refused"><Em n="ban" /> Bij {refused} wallet{refused !== 1 ? "s" : ""} is de afgelopen 7 dagen een inzending geweigerd — tik op de regel voor de reden</div>}
    </div>
  );
}

// The last section (Setup & diagnostics, with the team share) sat under Android's
// button bar, which an edge-to-edge in-app browser draws over the page (the owner's
// screenshot, 14 December): room at the end, plus the phone's own bar where it says.
export default function AdminScreen(props) {
  return <Theme.Provider value={props.T}><AdminPanel {...props} /></Theme.Provider>;
}

function AdminPanel({ onClose, T, wallet, onFundPool, onMoveToRewardsPool, onDisableRewardsPool, onSetDistributionPaused, onSetTeamShare, onSetTeamWallet, onAssignSignaler, onClaimB3TR, onAdminApi, onAdminRead, onAdminSignOut, onToast }) {
  const dlg = useDialog(onClose, "Admin");
  // The read-only lists go through the admin session (sign once, App.jsx adminRead);
  // without it, through a signature each time as before.
  const readApi = onAdminRead || onAdminApi;
  // No session on this phone yet: one tap (one signature) and the lists load by
  // themselves from then on.
  const [needsSignIn, setNeedsSignIn] = useState(false);
  // Every flag, loaded with the wallet list (the owner, 2 December: "which three
  // admin flags?" — they were only reachable wallet by wallet).
  const [flags, setFlags] = useState(null);
  const [flagsOpen, setFlagsOpen] = useState(false);
  const [flagBusy, setFlagBusy] = useState(null);
  const resolveFlags = async (txids, one = null) => {
    setFlagBusy(one || "all");
    try {
      // With the admin session: ticking a flag off needs no signature (the owner).
      const d = await readApi("/admin/flags/resolve", { txids });
      setFlags((f) => {
        const list = (f?.list || []).filter((x) => !txids.includes(x.txid));
        return { list, total: d.open ?? list.length };
      });
      onToast?.(`✅ ${d.resolved} melding${d.resolved !== 1 ? "en" : ""} afgehandeld`);
    } catch (e) { onToast?.(`❌ ${e?.message || "kon de meldingen niet afhandelen"}`); }
    finally { setFlagBusy(null); }
  };
  // Tap a step in the overview to see only those wallets (null = all).
  const [stageFilter, setStageFilter] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [chain, setChain] = useState({ status: "loading", rows: [], reason: null });
  const [knownWallets, setKnownWallets] = useState(null); // backend-known wallets (not yet on-chain)
  const [loadingWallets, setLoadingWallets] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(null);
  // The wallet whose dropdown is open in the list (one at a time).
  const [expanded, setExpanded] = useState(null);
  const [detail, setDetail] = useState({ status: "idle", rows: [] });
  // The wallet list, folded: 95 lines under each other were a lot to scroll past (the
  // owner, 27 December). A step, or a flag, opens it; open, it starts with ten.
  const [walletsOpen, setWalletsOpen] = useState(false);
  const [allWallets, setAllWallets] = useState(false);
  const [allSubs, setAllSubs] = useState(null); // the wallet whose whole list is open (5 at first)
  const [detailReload, setDetailReload] = useState(0); // bump to retry the history fetch
  const [fundAmt, setFundAmt] = useState("100");
  const [funding, setFunding] = useState(false);
  const [claiming, setClaiming] = useState(false);
  // How much B3TR the app's reward pool currently has to pay out.
  const [pool, setPool] = useState({ status: "loading", b3tr: 0 });
  // Full payout self-diagnosis: backend health + on-chain checks, run from THIS
  // browser so it works even when the server can't see the chain. Pinpoints the
  // exact reason payouts fail instead of leaving the admin guessing.
  const [diag, setDiag] = useState({ status: "loading" });
  // Setup/diagnostics (System check + Fund pool) are collapsed by default so the
  // day-to-day view (participants + search) stays uncluttered.
  const [opsOpen, setOpsOpen] = useState(false);
  const [pausing, setPausing] = useState(false);
  // The team share of each allocation and its wallet (X2EarnApps): what is typed in.
  const [teamPctIn, setTeamPctIn] = useState("20");
  const [teamWalletIn, setTeamWalletIn] = useState("");
  const [teamBusy, setTeamBusy] = useState(false);

  async function runDiagnostics(signal) {
    const d = { status: "done", backend: null, health: null, chain: null };
    try {
      const res = await fetch(`${REWARD_API.replace(/\/$/, "")}/health`, { signal });
      d.backend = res.ok;
      if (res.ok) d.health = await res.json();
    } catch { d.backend = false; }
    const distributor = d.health?.distributor || null;
    try {
      d.chain = await fetchDiagnostics({
        node: ACTIVE_NODE,
        poolContract: CONTRACTS.X2EarnRewardsPool,
        appsContract: CONTRACTS.X2EarnApps,
        appId: VEBETTER_APP_ID,
        distributor,
        signal,
      });
    } catch { d.chain = null; }
    setDiag(d);
  }

  function refreshPool(signal) {
    return fetchPoolBalance({ node: ACTIVE_NODE, contract: CONTRACTS.X2EarnRewardsPool, appId: VEBETTER_APP_ID, signal })
      .then(res => setPool(res.ok ? { status: "live", b3tr: res.b3tr } : { status: "error", b3tr: 0 }))
      .catch(() => setPool({ status: "error", b3tr: 0 }));
  }

  useEffect(() => {
    let cancelled = false;
    const ctrl = new AbortController();
    fetchOnChainLeaderboard({ node: ACTIVE_NODE, contract: CONTRACTS.X2EarnRewardsPool, appId: VEBETTER_APP_ID, signal: ctrl.signal })
      .then(res => { if (!cancelled) setChain(res.ok ? { status: "live", rows: res.rows, truncated: !!res.truncated } : { status: "empty", rows: [], reason: res.reason }); })
      .catch(() => { if (!cancelled) setChain({ status: "error", rows: [] }); });
    refreshPool(ctrl.signal);
    runDiagnostics(ctrl.signal).catch(() => {});
    return () => { cancelled = true; ctrl.abort(); };
  }, []);

  // Every wallet the backend knows, with how far it got, as soon as the panel opens
  // (the owner, 2 December: "I want to see all wallets straight away"). Without a
  // session on this phone nothing is signed here: the button below does that once.
  // Every wallet's signals in one go, without a signature (the admin session reads them).
  const [signals, setSignals] = useState(null);
  const signalsOf = (addr) => signals?.by?.[String(addr).toLowerCase()] || null;
  const signalsAsk = useRef(0); // only the newest answer counts
  const loadSignals = async (fresh = false) => {
    if (!onAdminRead) return;
    const ask = ++signalsAsk.current;
    setSignals((x) => ({ ...(x || {}), status: "loading" }));
    try {
      const d = await onAdminRead("/admin/signals", { fresh }, { sign: false });
      if (ask === signalsAsk.current) setSignals({ status: "live", by: d.signals || {}, checked: d.checked || 0, unread: d.unread || 0, signaling: d.signaling || null });
    } catch (e) {
      // What was read before stays on the rows; the line on top says it's not fresh.
      if (ask === signalsAsk.current) setSignals((x) => ({ ...(x || {}), status: "error", error: e?.message || "verzoek mislukt" }));
    }
  };
  const loadWallets = async ({ sign = false } = {}) => {
    if (!readApi) return;
    setLoadingWallets(true);
    try {
      const d = onAdminRead ? await onAdminRead("/admin/wallets", {}, { sign }) : await onAdminApi("/admin/wallets", {});
      setKnownWallets(d.wallets || []);
      setNeedsSignIn(false);
      loadSignals(sign);
      // With a session this costs no signature; without one (no onAdminRead) it
      // would be a second one, so the flags wait for the per-wallet button then.
      if (onAdminRead) {
        try { const f = await onAdminRead("/admin/flags", {}, { sign: false }); setFlags({ list: f.flags || [], total: f.total ?? (f.flags || []).length }); }
        catch { setFlags(null); }
      }
    } catch (e) {
      if (e?.needsSession) setNeedsSignIn(true);
      else onToast?.(`❌ ${e?.message || "kon de wallets niet laden"}`);
    } finally { setLoadingWallets(false); }
  };
  useEffect(() => { if (onAdminRead) loadWallets(); }, []);

  // Mark a wallet's source as a known sender, or undo it. One signature; the server
  // marks that source's "funded by" flags done and stops flagging it.
  const markKnownFunder = async (funder, known) => {
    let label = "";
    if (known) {
      const answer = window.prompt(`Wie is ${funder.slice(0, 6)}…${funder.slice(-4)}? Bijvoorbeeld Coinbase. Wallets uit deze bron geven daarna geen melding meer.`, "");
      if (answer === null) return;
      label = answer.trim();
    } else if (!window.confirm(`${funder.slice(0, 6)}…${funder.slice(-4)} niet meer als bekende afzender zien? Nieuwe wallets uit deze bron geven dan weer meldingen.`)) return;
    try {
      const d = await onAdminApi("/admin/known-funder", { funder, known, ...(known ? { label } : {}) });
      onToast?.(`✅ ${known
        ? `Bekende afzender${label ? ` (${label})` : ""}: geen meldingen meer uit deze bron${d.resolved ? ` · ${d.resolved} melding${d.resolved !== 1 ? "en" : ""} afgehandeld` : ""}`
        : "Geen bekende afzender meer: nieuwe wallets uit deze bron geven weer meldingen"}`);
      await loadWallets();
    } catch (e) { onToast?.(`❌ ${e?.message || "kon de afzender niet opslaan"}`); }
  };

  // Load one wallet's full on-chain history (incl. the meter numbers it used).
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    const ctrl = new AbortController();
    setDetail({ status: "loading", rows: [] });
    fetchWalletHistory({ node: ACTIVE_NODE, contract: CONTRACTS.X2EarnRewardsPool, appId: VEBETTER_APP_ID, address: selected, signal: ctrl.signal })
      .then(res => { if (!cancelled) setDetail(res.ok ? { status: "live", rows: res.rows } : { status: "empty", rows: [], reason: res.reason }); })
      .catch(e => { if (!cancelled) setDetail({ status: "error", rows: [], error: e?.message || "verzoek mislukt" }); });
    return () => { cancelled = true; ctrl.abort(); };
  }, [selected, detailReload]);

  const totalB3tr = chain.rows.reduce((a, r) => a + (r.b3tr || 0), 0);
  const bannedSet = new Set((knownWallets || []).filter((w) => w.banned).map((w) => String(w.address).toLowerCase()));
  const totalSubs = chain.rows.reduce((a, r) => a + (r.count || 0), 0);

  // The on-chain list only contains wallets that already earned. Merge in everything
  // the backend knows (app-seen testers, meter owners, paired devices, bans) so new
  // wallets show up on their own — no manual adding.
  const allRows = (() => {
    const seenAddrs = new Set(chain.rows.map(r => String(r.addr).toLowerCase()));
    const extra = (knownWallets || [])
      .filter(w => !seenAddrs.has(String(w.address).toLowerCase()))
      .map(w => ({ addr: w.address, b3tr: 0, count: 0, isNew: true, meters: w.meters || [], banned: !!w.banned, hasMeter: !!w.hasMeter, paired: !!w.paired, progress: w.progress || null, lastReadingAt: w.lastReadingAt || null, lastSeen: w.lastSeen || null, firstSeen: w.firstSeen || null, gate: w.gate || null, ref: w.ref || null, funder: w.funder || null, sameFunder: w.sameFunder || 0, funderKnown: w.funderKnown ?? null }))
      .sort((a, b) => a.addr.localeCompare(b.addr));
    // Rows from the chain carry the ban state too: a blocked wallet that already
    // earned showed no BLOCKED badge.
    // Rows from the chain get what the backend knows too (last reading, last refusal).
    const known = new Map((knownWallets || []).map((w) => [String(w.address).toLowerCase(), w]));
    const withKnown = (r) => {
      const w = known.get(String(r.addr).toLowerCase());
      return w ? { ...r, hasMeter: !!w.hasMeter, paired: !!w.paired, progress: w.progress || null, lastReadingAt: w.lastReadingAt || null, lastSeen: w.lastSeen || null, firstSeen: w.firstSeen || null, gate: w.gate || null, ref: w.ref || null, meters: w.meters || [], funder: w.funder || null, sameFunder: w.sameFunder || 0, funderKnown: w.funderKnown ?? null } : r;
    };
    return [...chain.rows.map((r) => withKnown(bannedSet.has(String(r.addr).toLowerCase()) ? { ...r, banned: true } : r)), ...extra];
  })();

  const flagsOf = (() => {
    const m = new Map();
    for (const f of flags?.list || []) { const a = String(f.addr || "").toLowerCase(); if (!m.has(a)) m.set(a, []); m.get(a).push(f); }
    return (addr) => m.get(String(addr || "").toLowerCase()) || [];
  })();

  const q = query.trim().toLowerCase();
  const isFullAddr = /^0x[0-9a-f]{40}$/.test(q);
  const filtered = allRows
    .filter((r) => !q || r.addr.toLowerCase().includes(q) || (q.length >= 6 && String(r.funder || "").includes(q)))
    .filter((r) => !stageFilter || (stageFilter === "flagged" ? flagsOf(r.addr).length > 0 : stageFilter === "signalled" ? !!signalsOf(r.addr) : stageOf(r).id === stageFilter));

  // A step (or "signalled") is a filter: the list opens on it, in view.
  const pickStep = (id) => {
    setStageFilter(stageFilter === id ? null : id); setExpanded(null); setWalletsOpen(true); setAllWallets(false);
    if (stageFilter !== id) setTimeout(() => document.querySelector("[data-wallets-toggle]")?.scrollIntoView({ block: "start", behavior: "smooth" }), 50);
  };

  const headerBar = (title, sub, onBack) => (
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"16px 18px",borderBottom:`1px solid ${T.border}`}}>
      <div style={{display:"flex",alignItems:"center",gap:10}}>
        {onBack && <button onClick={onBack} style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"6px 10px",fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer"}}>←</button>}
        <Tile n="shield" />
        <div>
          <div style={{fontSize:FONT.sm,fontWeight:800,color:T.text}}>{title}</div>
          <div style={{fontSize:FONT.xs,fontWeight:700,textTransform:"uppercase",letterSpacing:".8px",color:T.textSoft,marginTop:2}}>{sub}</div>
        </div>
      </div>
      <button onClick={onClose} style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"6px 14px",minHeight:44,fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer"}}>Sluiten</button>
    </div>
  );

  // ── Per-wallet detail ──────────────────────────────────────────────────────
  if (selected) {
    const row = chain.rows.find(r => r.addr.toLowerCase() === selected.toLowerCase());
    const meters = (() => {
      const m = new Map();
      for (const r of detail.rows) {
        if (!r.meterNo) continue;
        const key = `${r.type}:${r.meterNo}`;
        if (!m.has(key)) m.set(key, { utility: r.type, meterNo: r.meterNo, count: 0, last: r.cur });
        m.get(key).count++;
      }
      return [...m.values()];
    })();
    return (
      <div {...dlg} style={{position:"fixed",inset:OVERLAY_INSET,background:T.bg,zIndex:320,display:"flex",flexDirection:"column"}}>
        {headerBar("Walletdetails", `On-chain · ${NETWORK_LABEL}`, () => setSelected(null))}
        <div style={{flex:1,overflowY:"auto",WebkitOverflowScrolling:"touch",padding:"14px 14px calc(64px + var(--gul-safe-bottom, 0px))"}}>
          <div style={{background:T.card,border:`1px solid ${T.border}`,borderRadius:10,padding:"12px 14px",marginBottom:14}}>
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8}}>
              <div style={{fontSize:FONT.sm,fontWeight:700,fontFamily:"'SF Mono',Menlo,'Courier New',monospace",color:T.text}}>{shortAddr(selected)}</div>
              <button onClick={() => { navigator.clipboard?.writeText(selected).catch(() => {}); }} style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"4px 8px",fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer"}}>Kopiëren</button>
            </div>
            <div style={{fontSize:FONT.xs,color:T.textSoft,wordBreak:"break-all",marginTop:4,fontFamily:"'SF Mono',Menlo,'Courier New',monospace"}}>{selected}</div>
            <div style={{display:"flex",gap:16,marginTop:10}}>
              <div><span style={{fontSize:FONT.md,fontWeight:600,color:T.green3}}>{row ? row.b3tr.toFixed(2) : (detail.rows.reduce((a,r)=>a+(parseFloat(r.b3tr)||0),0)).toFixed(2)}</span> <span style={{fontSize:FONT.xs,color:T.textSoft}}>B3TR</span></div>
              <div><span style={{fontSize:FONT.md,fontWeight:600,color:T.text}}>{detail.rows.length}</span> <span style={{fontSize:FONT.xs,color:T.textSoft}}>inzendingen</span></div>
              <div><span style={{fontSize:FONT.md,fontWeight:600,color:T.text}}>{meters.length}</span> <span style={{fontSize:FONT.xs,color:T.textSoft}}>meters</span></div>
            </div>
            {(() => {
              // How far this wallet got, and the last time it was turned away.
              const r = allRows.find((x) => x.addr.toLowerCase() === selected.toLowerCase());
              if (!r || !knownWallets) return null;
              return (
                <div style={{marginTop:10,fontSize:FONT.xs,lineHeight:1.5}}>
                  <div style={{color:T.textMid}} data-detail-stage={stageOf(r).id}><Em n={stageOf(r).icon} /> {stageOf(r).text}</div>
                  {r.gate?.msg && <div style={{color:warnOf(T),marginTop:4}}><Em n="ban" /> Waarom: {r.gate.msg}</div>}
                  {/* Invite links (4 December): who brought this wallet, and whom it brought,
                      with how far they got — a referral bonus goes to paid ones only. */}
                  {r.ref && <div style={{color:T.textMid,marginTop:4}} data-detail-ref><Em n="invite" /> Uitgenodigd door <span style={{fontFamily:"monospace"}}>{r.ref.slice(0, 6)}…{r.ref.slice(-4)}</span></div>}
                  {(() => {
                    const mine = allRows.filter((x) => x.ref && x.ref === r.addr.toLowerCase());
                    if (!mine.length) return null;
                    const paid = mine.filter((x) => stageOf(x).id === "paid").length;
                    return <div style={{color:T.textMid,marginTop:4}} data-detail-invites><Em n="mail" /> Nodigde {mine.length} wallet{mine.length === 1 ? "" : "s"} uit · {paid} met een betaalde stand</div>;
                  })()}
                  {r.progress?.refusal?.msg && (
                    <div style={{color:warnOf(T),marginTop:4}} data-detail-refusal><Em n="ban" /> Laatst geweigerd {shortDate(r.progress.refusal.at)}: {r.progress.refusal.msg}</div>
                  )}
                </div>
              );
            })()}
          </div>

          {/* A failed fetch used to look exactly like "this wallet has nothing" —
              zeros everywhere — which is misleading when a wallet DOES have history.
              Surface the failure and offer a retry instead. */}
          {detail.status === "error" && (
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,background:T.gasBg,border:`1px solid ${T.gasBorder}`,borderRadius:6,padding:"11px 12px",marginBottom:12}}>
              <div style={{fontSize:FONT.xs,color:T.text,lineHeight:1.5}}>
                <Em n="alert" /> <b>Kon de on-chain geschiedenis van deze wallet niet laden.</b> De aantallen hieronder kloppen niet per se — de node reageerde niet{detail.error ? ` (${detail.error})` : ""}.
              </div>
              <button onClick={() => setDetailReload(n => n + 1)} style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"7px 11px",fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer",whiteSpace:"nowrap"}}>Opnieuw proberen</button>
            </div>
          )}
          {detail.status === "empty" && detail.reason && (
            <div style={{background:T.gasBg,border:`1px solid ${T.gasBorder}`,borderRadius:6,padding:"11px 12px",marginBottom:12,fontSize:FONT.xs,color:T.text,lineHeight:1.5}}>
              <Em n="alert" /> Geschiedenis niet beschikbaar ({detail.reason}) — controleer de VeBetterDAO App ID en het netwerk.
            </div>
          )}

          <div style={{fontSize:FONT.xs,fontWeight:800,textTransform:"uppercase",letterSpacing:".8px",color:T.textSoft,margin:"4px 2px 8px"}}>Gebruikte meters</div>
          {detail.status === "loading" && <div style={{textAlign:"center",color:T.textSoft,fontSize:FONT.xs,padding:18}}>Laden…</div>}
          {detail.status === "live" && meters.length === 0 && <div style={{color:T.textSoft,fontSize:FONT.xs,padding:"6px 2px"}}>Geen meters on-chain gevonden voor deze wallet.</div>}
          {meters.map((m, i) => (
            <div key={i} style={{display:"flex",alignItems:"center",gap:10,background:getColorBg(m.utility,T),border:`1px solid ${T[m.utility+"Border"]||T.border}`,borderRadius:6,padding:"9px 12px",marginBottom:6}}>
              <span style={{fontSize:FONT.md,color:T[m.utility]||T.electric}}>{UTIL_ICONS[m.utility]}</span>
              <div style={{flex:1}}>
                <div style={{fontSize:FONT.xs,fontWeight:700,fontFamily:"'SF Mono',Menlo,'Courier New',monospace",color:T.text}}>{m.meterNo}</div>
                <div style={{fontSize:FONT.xs,color:T.textSoft,textTransform:"capitalize"}}>{utilName(m.utility)} · {m.count} stand{m.count!==1?"en":""} · laatste {m.last}</div>
              </div>
            </div>
          ))}

          <div style={{fontSize:FONT.xs,fontWeight:800,textTransform:"uppercase",letterSpacing:".8px",color:T.textSoft,margin:"16px 2px 8px"}}>Recente inzendingen</div>
          {detail.status === "loading" && <div style={{textAlign:"center",color:T.textSoft,fontSize:FONT.xs,padding:14}}>Laden…</div>}

          {/* Example rows when the wallet has no submissions yet — so you can see
              exactly how a real one will look. */}
          {detail.status === "live" && detail.rows.length === 0 && (() => {
            const MONO = "'SF Mono',Menlo,'Courier New',monospace";
            const ghost = (icon, title, sub, amt) => (
              <div style={{display:"flex",alignItems:"center",gap:10,background:T.bgAlt,border:`1px dashed ${T.border}`,borderRadius:10,padding:"10px 12px",marginBottom:6,opacity:.7}}>
                <span style={{fontSize:FONT.md}}>{icon}</span>
                <div style={{flex:1,minWidth:0}}>
                  <div style={{fontSize:FONT.xs,fontWeight:700,color:T.textMid}}>{title}</div>
                  <div style={{fontSize:FONT.xs,color:T.textSoft,fontFamily:MONO}}>{sub}</div>
                  <div style={{fontSize:FONT.xs,color:T.textSoft,marginTop:2}}>2026-08-02 · tx ↗</div>
                </div>
                <div style={{fontSize:FONT.sm,fontWeight:800,color:T.green3,fontFamily:MONO,whiteSpace:"nowrap"}}>{amt}</div>
              </div>
            );
            return (
              <div>
                <div style={{fontSize:FONT.xs,color:T.textSoft,marginBottom:8}}>Nog geen inzendingen — zo gaan ze eruitzien (voorbeeld):</div>
                {ghost(<Tile n="bolt" />, "Meterstand", "3775 → 3781 · 6.0 kWh verbruikt", "+1.22")}
              </div>
            );
          })()}

          {detail.rows.slice(0, allSubs === selected ? 30 : 5).map((r) => (
            <SubmissionRow key={r.id} r={r} T={T} onAdminApi={onAdminApi} onAdminRead={readApi} onToast={onToast} archiveOn={!!(onAdminApi && diag.health?.photoArchive)} />
          ))}
          {detail.rows.length > 5 && allSubs !== selected && (
            <button data-all-subs onClick={() => setAllSubs(selected)} style={{width:"100%",background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"9px 12px",fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer"}}>Meer inzendingen ({Math.min(30, detail.rows.length) - 5})</button>
          )}
          {onAdminApi && diag.health && !diag.health.photoArchive && detail.rows.length > 0 && (
            <div style={{marginTop:2,fontSize:FONT.xs,color:T.textSoft,padding:"0 2px"}}>
              <Em n="camera" /> Fotocontrole staat uit. Zet de R2-sleutels op de backend om hier van elke inzending een miniatuur te bewaren.
            </div>
          )}

          {onAdminApi
            ? <>
                <WalletTools key={selected} T={T} tools={[
                  ["actions", "sliders", "Admin-acties", <WalletAdminActions T={T} address={selected} meters={meters} onAdminApi={onAdminApi} onAdminRead={readApi} onToast={onToast} />],
                  ["flags", "flag", `Meldingen${flagsOf(selected).length ? ` (${flagsOf(selected).length})` : ""}`, <FlaggedPanel T={T} address={selected} readApi={readApi} auto={!!onAdminRead} />],
                  ["role", "user", "Rol", <AccessPassPanel T={T} address={selected} onAdminApi={onAdminApi} onAdminRead={readApi} auto={!!onAdminRead} onToast={onToast} />],
                  ["passport", "shield", `Signaleren & Passport${signalsOf(selected) ? ` (${signalsOf(selected).n}× gesignaleerd)` : ""}`, <PassportPanel T={T} address={selected} self={!!wallet && selected.toLowerCase() === String(wallet).toLowerCase()} signals={signalsOf(selected)} signaling={signals?.signaling} onSignalled={() => loadSignals(true)} onAdminApi={onAdminApi} onAssignSignaler={onAssignSignaler} onToast={onToast} />],
                ]} />
              </>
            : (
              <div style={{marginTop:16,padding:"10px 12px",background:T.gasBg,border:`1px solid ${T.gasBorder}`,borderRadius:6,fontSize:FONT.xs,color:T.textMid,lineHeight:1.6}}>
                <Em n="info" /> Deze weergave is alleen-lezen (de blockchain is de bron van waarheid). Voor het <strong>bewerken</strong> van de meters van een wallet is de reward-backend nodig (anders staan meters alleen op het eigen toestel van elke gebruiker).
              </div>
            )}
        </div>
      </div>
    );
  }

  // Signing in belongs on top; once the lists are there this is rarely needed, so it
  // moves to the bottom.
  const refreshRow = (
      <div style={{display:"flex",gap:8}}>
        <button
          data-admin="wallets"
          disabled={loadingWallets}
          onClick={() => loadWallets({ sign: true })}
          style={{flex:1,background:needsSignIn?(T.green5||T.bgAlt):"transparent",border:`1px solid ${needsSignIn?(T.green4||T.border):T.border}`,borderRadius:6,padding:"10px 12px",fontSize:FONT.xs,fontWeight:700,color:needsSignIn?T.green3:T.textMid,cursor:loadingWallets?"default":"pointer",opacity:loadingWallets?0.6:1}}>
          {loadingWallets ? "Laden…" : knownWallets ? <><Em n="refresh" /> Alle wallets vernieuwen</> : needsSignIn ? <><Em n="lock" /> Eén keer tekenen — daarna laden alle wallets vanzelf (30 dagen)</> : <><Em n="users" /> Alle wallets tonen (ook zonder beloningen)</>}
        </button>
        {onAdminSignOut && knownWallets && (
          <button title="Stopt de admin-sessie op deze telefoon (de lijsten laden dan pas weer na één handtekening). Je wallet blijft verbonden." onClick={async () => { await onAdminSignOut(); signalsAsk.current++; setKnownWallets(null); setSignals(null); setNeedsSignIn(true); onToast?.("Afgemeld bij de adminlijsten op deze telefoon"); }}
            style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"10px 12px",fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer",whiteSpace:"nowrap"}}>Afmelden</button>
        )}
      </div>
  );

  // ── Participant list + search ──────────────────────────────────────────────
  return (
    <div {...dlg} style={{position:"fixed",inset:OVERLAY_INSET,background:T.bg,zIndex:320,display:"flex",flexDirection:"column"}}>
      {headerBar("Admin", NETWORK_LABEL, null)}
      <div style={{flex:1,overflowY:"auto",WebkitOverflowScrolling:"touch",padding:"14px 14px calc(64px + var(--gul-safe-bottom, 0px))"}}>
        <HealthLine T={T} diag={diag} onOpen={() => { setSettingsOpen(true); setOpsOpen(true); setTimeout(() => document.querySelector("[data-admin-settings]")?.scrollIntoView({ block: "start", behavior: "smooth" }), 50); }} />
        <EndorsementLine T={T} health={diag?.health} />
        {/* On top, so it is the first thing the admin sees (the owner, 2 December:
            "make it easy to find"): the total, the steps, the flags.
            The on-chain list only has wallets that already earned. Everyone the
            backend knows is merged in when the panel opens (with an admin session on
            this phone), each with how far it got, so nothing has to be added by hand. */}
        {readApi && (
          <div style={{marginBottom:12}}>
            {knownWallets && <FunnelSummary T={T} rows={allRows} activity={diag?.health?.activity || null} netSaving={diag?.health?.netSaving || null} active={stageFilter} onPick={pickStep} />}
            {signals && knownWallets && <SignalsSummary T={T} signals={signals} rows={allRows} active={stageFilter === "signalled"} onPick={() => pickStep("signalled")} onReload={() => loadSignals(true)} />}
            {flags && (
              <FlagsSummary T={T} flags={flags} open={flagsOpen} onToggle={() => setFlagsOpen(!flagsOpen)}
                onResolve={readApi ? resolveFlags : null} busy={flagBusy} readApi={readApi}
                onPick={(addr) => {
                  const a = String(addr || "").toLowerCase();
                  if (!a) return;
                  setWalletsOpen(true); setAllWallets(true); setStageFilter(null);
                  setQuery(""); setExpanded(allRows.find((r) => r.addr.toLowerCase() === a)?.addr || null);
                  setTimeout(() => document.querySelector(`[data-wallet-row="${a}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 50);
                }} />
            )}
            {!knownWallets && refreshRow}
          </div>
        )}

        {chain.truncated && (
          <div role="status" style={{fontSize:FONT.xs,color:T.gas,background:T.gasBg,borderRadius:6,padding:"7px 9px",marginBottom:12,lineHeight:1.5}}>
            <Em n="alert" /> Er zijn meer uitbetalingen dan de chain-query in één keer leest: de totalen hierboven en de oudste wallets zijn onvolledig.
          </div>
        )}

        <button data-wallets-toggle aria-expanded={walletsOpen}
          onClick={() => { setWalletsOpen(!walletsOpen); setAllWallets(false); if (walletsOpen) { setStageFilter(null); setQuery(""); setExpanded(null); } }}
          style={{display:"flex",width:"100%",alignItems:"center",justifyContent:"space-between",background:T.card,border:`1px solid ${T.border}`,borderRadius:10,padding:"12px 14px",marginBottom:walletsOpen?10:0,cursor:"pointer",color:T.text}}>
          <span style={{display:"flex",alignItems:"center",gap:10,textAlign:"left",fontSize:FONT.xs,fontWeight:800,textTransform:"uppercase",letterSpacing:".6px"}}><Tile n="users" /> <span>Wallets <span data-list-count style={{color:T.textSoft}}>· {filtered.length}{filtered.length !== allRows.length ? ` van ${allRows.length}` : ""}</span></span></span>
          <span style={{color:T.textSoft,fontSize:FONT.sm,whiteSpace:"nowrap"}}>{walletsOpen ? "▲ verbergen" : "▼ tonen"}</span>
        </button>
        {walletsOpen && (<div data-wallets>
          {stageFilter && (
            <div style={{marginBottom:10}}>
            <button data-filter-chip onClick={() => setStageFilter(null)}
              style={{background:T.green5||T.bgAlt,border:`1px solid ${T.green4||T.border}`,borderRadius:999,padding:"5px 10px",fontSize:FONT.xs,fontWeight:700,color:T.green3,cursor:"pointer",whiteSpace:"nowrap"}}>
              {STAGE_LABEL[stageFilter] || stageFilter} ✕
            </button>
            </div>
          )}
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Zoek walletadres (0x…)"
          spellCheck={false}
          style={{width:"100%",boxSizing:"border-box",background:T.card,border:`1px solid ${T.border}`,borderRadius:10,padding:"11px 12px",fontSize:FONT.xs,color:T.text,fontFamily:"'SF Mono',Menlo,'Courier New',monospace",outline:"none",marginBottom:10}}
        />

        {isFullAddr && !filtered.some(r => r.addr.toLowerCase() === q) && (
          <div role="button" tabIndex={0} onClick={() => setSelected(q)} style={{cursor:"pointer",background:T.green5||T.bgAlt,border:`1px solid ${T.green4||T.border}`,borderRadius:6,padding:"11px 12px",marginBottom:10,fontSize:FONT.xs,fontWeight:700,color:T.green3}}>
            Zoek deze wallet op → {shortAddr(q)} (nog geen beloningen, bekijk meters/geschiedenis)
          </div>
        )}

        {chain.status === "loading" && (
          <div style={{textAlign:"center",color:T.textSoft,fontSize:FONT.xs,padding:24}}>On-chain deelnemers laden…</div>
        )}
        {chain.status !== "loading" && allRows.length === 0 && (
          <div style={{textAlign:"center",color:T.textSoft,fontSize:FONT.xs,padding:24,lineHeight:1.6}}>
            {chain.reason === "unset_appid"
              ? "Stel je VeBetterDAO App ID in om deelnemers te laden."
              : chain.status === "error" ? "Kon de node niet bereiken — probeer het later opnieuw." : "Nog geen on-chain inzendingen."}
          </div>
        )}
        {allRows.length > 0 && filtered.length === 0 && !isFullAddr && (
          <div style={{textAlign:"center",color:T.textSoft,fontSize:FONT.xs,padding:18}}>Geen wallet gevonden{query ? ` voor “${query}”` : ""}{stageFilter ? ` in “${STAGE_LABEL[stageFilter]}”` : ""}.</div>
        )}
        {(allWallets || q ? filtered : filtered.slice(0, 10)).map((r, i) => {
          const open = expanded === r.addr;
          const toggle = () => setExpanded(open ? null : r.addr);
          return (
          <div key={r.addr}>
          <div role="button" tabIndex={0} aria-expanded={open} data-wallet-row={r.addr.toLowerCase()} className="lb-item" style={{cursor:"pointer"}}
            onClick={toggle} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } }}>
            <div className="lb-rank">{q || r.isNew ? "•" : i + 1}</div>
            <div style={{flex:1}}>
              <div className="lb-name" style={{fontFamily:"'SF Mono',monospace",fontSize:FONT.xs}}>
                {shortAddr(r.addr)}
                {r.banned && <span style={{marginLeft:6,fontSize:FONT.xs,fontWeight:800,color:COLOR.danger}}>GEBLOKKEERD</span>}
                {flagsOf(r.addr).length > 0 && <span data-flag-badge style={{marginLeft:6,fontSize:FONT.xs,fontWeight:800,color:warnOf(T)}}><Em n="flag" /> {flagsOf(r.addr).length}</span>}
              </div>
              {signalsOf(r.addr) && (
                <div data-signalled style={{display:"flex",flexWrap:"wrap",alignItems:"center",gap:"2px 6px",margin:"3px 0",fontSize:FONT.xs,lineHeight:1.4,color:T.gas}}>
                  <span style={{background:COLOR.danger,color:COLOR.white,borderRadius:6,padding:"1px 7px",fontWeight:800,whiteSpace:"nowrap"}}>{signalsOf(r.addr).n}× gesignaleerd</span>
                  {signalsOf(r.addr).by?.length > 0 && <span style={{overflowWrap:"anywhere"}}>door {signalsOf(r.addr).by.map(signalApp).join(", ")}</span>}
                </div>
              )}
              <div style={{fontSize:FONT.xs,color:T.textSoft}} data-stage={stageOf(r).id}>
                <Em n={stageOf(r).icon} /> {stageOf(r).text}
              </div>
              {recentRefusal(r) && (
                <div style={{fontSize:FONT.xs,color:warnOf(T),marginTop:2,lineHeight:1.4}} data-refusal>
                  <Em n="ban" /> geweigerd {shortDate(r.progress.refusal.at)} · tik voor de reden
                </div>
              )}
            </div>
            <div style={{textAlign:"right"}}>
              <div className="lb-b3tr" style={r.isNew ? {color:T.textSoft} : undefined}>+{r.b3tr.toFixed(2)}</div>
              <div style={{fontSize:FONT.xs,color:T.textSoft}}>B3TR {open ? "▲" : "▼"}</div>
            </div>
          </div>
          {open && <WalletDropdown T={T} r={r} flags={flagsOf(r.addr)} signals={signalsOf(r.addr)} onOpen={() => setSelected(r.addr)} onFunder={(f) => { setQuery(f); setStageFilter(null); setExpanded(null); }} onKnownFunder={markKnownFunder} readApi={readApi}
            signaling={signals?.signaling} self={!!wallet && r.addr.toLowerCase() === String(wallet).toLowerCase()} onAdminApi={onAdminApi} onAssignSignaler={onAssignSignaler} onSignalled={() => loadSignals(true)} onBanned={() => loadWallets()} onToast={onToast} />}
          </div>
          );
        })}
        {!allWallets && !q && filtered.length > 10 && (
          <button data-all-wallets onClick={() => setAllWallets(true)}
            style={{width:"100%",minHeight:44,background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"10px 12px",fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer"}}>
            Meer wallets ({filtered.length - 10})
          </button>
        )}
        </div>)}

        {/* Who may use the app, the system check, the pot and the emergency stop:
            set up once, looked at rarely, so folded away at the bottom. */}
        <div data-admin-settings style={{marginTop:18}}>
          <button onClick={() => setSettingsOpen((o) => !o)} aria-expanded={settingsOpen} data-settings-toggle
            style={{display:"flex",width:"100%",alignItems:"center",justifyContent:"space-between",background:T.card,border:`1px solid ${T.border}`,borderRadius:10,padding:"12px 14px",marginBottom:12,cursor:"pointer",color:T.text}}>
            <span style={{display:"flex",alignItems:"center",gap:10,textAlign:"left",fontSize:FONT.xs,fontWeight:800,textTransform:"uppercase",letterSpacing:".6px"}}><Tile n="sliders" /> Instellingen &amp; controles</span>
            <span style={{color:T.textSoft,fontSize:FONT.sm,whiteSpace:"nowrap"}}>{settingsOpen ? "▲ verbergen" : "▼ tonen"}</span>
          </button>
          {settingsOpen && (<>
        <AccessModePanel T={T} onAdminApi={onAdminApi} onToast={onToast} />

        <button onClick={() => setOpsOpen(o => !o)} style={{display:"flex",width:"100%",alignItems:"center",justifyContent:"space-between",background:T.card,border:`1px solid ${T.border}`,borderRadius:10,padding:"11px 14px",marginBottom:12,cursor:"pointer",color:T.text}}>
          <span style={{display:"flex",alignItems:"center",gap:10,textAlign:"left",fontSize:FONT.xs,fontWeight:800,textTransform:"uppercase",letterSpacing:".6px"}}><Tile n="chart" /> Installatie &amp; diagnose</span>
          <span style={{color:T.textSoft,fontSize:FONT.sm,whiteSpace:"nowrap"}}>{opsOpen ? "▲ verbergen" : "▼ tonen"}</span>
        </button>
        {opsOpen && (<>
        {(() => {
          const h = diag.health, c = diag.chain;
          const authorized = c?.distributorAuthorized ?? h?.distributorAuthorized ?? null;
          const poolOk = (c?.poolB3TR ?? h?.poolB3TR ?? null);
          const vtho = c?.distributorVTHO ?? null;
          const payouts = c?.payoutCount ?? null;
          const Row = ({ ok, label, fix }) => (
            <div style={{display:"flex",gap:8,alignItems:"flex-start",padding:"6px 0",borderBottom:`1px solid ${T.border}`}}>
              <span style={{fontSize:FONT.sm,lineHeight:"16px"}}>{ok === null ? "◌" : <Em n={ok ? "check" : "alert"} size={16} color={ok ? T.green3 : T.gas} />}</span>
              <div style={{flex:1}}>
                <div style={{fontSize:FONT.xs,fontWeight:700,color:ok === false ? T.gas : T.text}}>{label}</div>
                {ok === false && fix && <div style={{fontSize:FONT.xs,color:T.textMid,lineHeight:1.45,marginTop:2}}>{fix}</div>}
              </div>
            </div>
          );
          return (
            <div style={{background:T.card,border:`1px solid ${T.border}`,borderRadius:10,padding:"12px 14px",marginBottom:12}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:4}}>
                <div style={{fontSize:FONT.xs,fontWeight:800,textTransform:"uppercase",letterSpacing:".6px",color:T.green3}}><Em n="shield" /> Systeemcontrole</div>
                <button onClick={() => { setDiag({ status: "loading" }); runDiagnostics().catch(() => {}); }}
                  style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"5px 10px",fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer"}}>
                  {diag.status === "loading" ? "…" : "↻ Opnieuw"}
                </button>
              </div>
              {diag.status === "loading" ? (
                <div style={{fontSize:FONT.xs,color:T.textSoft,padding:"8px 0"}}>Controles lopen…</div>
              ) : (
                <>
                  <Row ok={diag.backend} label={`Reward-backend online${h?.network ? ` (${h.network})` : ""}`}
                    fix="De Render-service is onbereikbaar of slaapt — open de /health-URL één keer om hem te wekken, en kijk in het Render-dashboard." />
                  <Row ok={authorized} label="Distributor-wallet heeft de reward-distributor-rol"
                    fix={`DIT IS DE GEWONE OORZAAK VAN TERUGGEDRAAIDE UITBETALINGEN. Open in het VeBetterDAO ${NETWORK}-dashboard je app → settings → Reward distributors, en voeg ${h?.distributor || "de distributor-wallet"} toe — teken daarna en probeer opnieuw.`} />
                  {(() => {
                    const adminAddr = c?.appAdmin ?? h?.appAdmin ?? null;
                    const a = adminAddr ? String(adminAddr).toLowerCase() : null;
                    const isMe = !!(a && wallet && a === String(wallet).toLowerCase());
                    const isDistributor = !!(a && h?.distributor && a === String(h.distributor).toLowerCase());
                    return <Row ok={a === null ? null : (isMe || isDistributor)}
                      label={`On-chain app-admin: ${adminAddr ? shortAddr(adminAddr) : "onbekend"}${isMe ? " — je verbonden wallet ✓" : isDistributor ? " — de distributor van de server (verplaatsingen tussen buckets lopen via de server) ✓" : ""}`}
                      fix={`Alleen de app-admin-wallet mag geld tussen buckets verplaatsen of de beloningspot-functie aan- of uitzetten. Admin is ${adminAddr || "onbekend"} — verbind VeWorld met DIE wallet en probeer opnieuw, of wijzig de app-admin in het VeBetterDAO-dashboard.`} />;
                  })()}
                  {(() => {
                    const rpEnabled = c?.rewardsPoolEnabled ?? h?.rewardsPoolEnabled ?? null;
                    const rpBal = c?.rewardsPoolB3TR ?? h?.rewardsPoolB3TR ?? null;
                    // With the rewards-pool feature ON, moving the whole deposit into
                    // the distributable bucket legitimately empties availableFunds —
                    // total funding is what matters, so count BOTH buckets here.
                    const totalFunded = (poolOk ?? 0) + (rpEnabled === true ? (rpBal ?? 0) : 0);
                    const fundedOk = poolOk === null && rpBal === null ? null : totalFunded > 0;
                    // Feature off → payouts draw straight from available funds (fine).
                    // Feature ON → the distributable bucket itself must hold B3TR.
                    const distOk = rpEnabled === null ? null : (rpEnabled === false ? true : (rpBal === null ? null : rpBal > 0));
                    return (<>
                      <Row ok={fundedOk} label={`Beloningspot gevuld${poolOk != null ? ` (${poolOk.toFixed(2)} beschikbaar${rpEnabled === true && rpBal != null ? ` + ${rpBal.toFixed(2)} uitkeerbaar` : ""})` : ""}`}
                        fix="Geen B3TR in een van beide buckets voor deze app-id — gebruik de kaart Beloningspot vullen hieronder." />
                      <Row ok={distOk}
                        label={rpEnabled === false
                          ? "Uitkeerbaar saldo (beloningspot-functie uit — betaalt uit beschikbaar geld)"
                          : `Uitkeerbaar saldo in de beloningspot${rpBal != null ? ` (${rpBal.toFixed(2)} B3TR)` : ""}`}
                        fix="GEVONDEN — de beloningspot-functie staat AAN voor deze app, dus uitbetalingen komen uit DEZE bucket, niet uit 'beschikbaar geld'. Je storting staat in de verkeerde bucket. Gebruik de knop 'Naar beloningspot verplaatsen' hieronder (je tekent als app-admin) en draai deze controle daarna opnieuw." />
                    </>);
                  })()}
                  <Row ok={h?.delegation ? true : (vtho === null ? null : vtho >= 1)}
                    label={h?.delegation ? "Gas gesponsord via fee delegation" : `Distributor heeft gas${vtho != null ? ` (${vtho.toFixed(1)} VTHO)` : ""}`}
                    fix={NETWORK === "mainnet" ? `Stuur wat VTHO naar ${h?.distributor || "de distributor-wallet"} — die betaalt het gas voor elke uitbetaling.` : `Stuur gratis testnet-VTHO naar ${h?.distributor || "de distributor-wallet"} via faucet.vecha.in.`} />
                  <Row ok={payouts === null ? null : payouts > 0} label={payouts != null ? `${payouts >= 20 ? "20+" : payouts} uitbetaling${payouts === 1 ? "" : "en"} on-chain vastgelegd${c?.lastPayoutAt ? ` — laatste ${new Date(c.lastPayoutAt).toLocaleString("nl-NL")}` : ""}` : "Uitbetalingen on-chain vastgelegd"}
                    fix="Er is NOG NOOIT een uitbetaling on-chain beland voor deze app-id. Los de mislukte controles hierboven op, stuur een stand in en draai deze controle daarna opnieuw." />
                  <Row ok={c?.distributionPaused == null ? null : !c.distributionPaused}
                    label={c?.distributionPaused === true ? "Uitbetalingen zijn GEPAUZEERD (noodstop)" : c?.distributionPaused === false ? "Uitbetalingen lopen (niet gepauzeerd)" : "Noodstop: status onbekend"}
                    fix="Elke claim mislukt zolang uitbetalingen gepauzeerd zijn. Druk hieronder op Uitbetalingen hervatten zodra het probleem is opgelost." />
                  {(() => {
                    const b = h?.rewardBudget;
                    if (!b) return null;
                    const pct = Math.round((b.factor ?? 1) * 100);
                    const ends = b.roundEndsAt ? new Date(b.roundEndsAt).toLocaleString("nl-NL") : null;
                    return <Row ok={b.poolB3TR == null ? null : b.poolB3TR > 0}
                      label={`Weekbudget: beloningen op ${pct}%${b.poolB3TR != null ? ` · ${b.poolB3TR.toFixed(2)} B3TR in de pot` : ""} · ${b.dailyBudget != null ? `${b.dailyBudget} per dag` : "?"} vs ${b.dailyDemand} geclaimd per dag${ends ? ` · ronde eindigt ${ends}` : ""}`}
                      fix="De pot is leeg: uitbetalingen worden geweigerd tot de ronde eindigt en de toewijzing is geclaimd (de server doet dat zelf binnen het uur), of vul de pot hieronder." />;
                  })()}
                  {onSetDistributionPaused && c?.distributionPaused != null && (
                    <div style={{paddingTop:10}}>
                      <button disabled={pausing}
                        onClick={async () => { setPausing(true); try { const tx = await onSetDistributionPaused(!c.distributionPaused); if (tx) { setDiag({ status: "loading" }); runDiagnostics().catch(() => {}); } } finally { setPausing(false); } }}
                        style={{background: c.distributionPaused ? T.green3 : "transparent", color: c.distributionPaused ? T.bg : T.gas, border: c.distributionPaused ? "none" : `1px solid ${T.gasBorder}`, borderRadius:6, padding:"8px 12px", fontSize:FONT.xs, fontWeight:700, cursor: pausing ? "default" : "pointer", opacity: pausing ? 0.6 : 1}}>
                        {pausing ? "…" : c.distributionPaused ? "Uitbetalingen hervatten" : "Alle uitbetalingen pauzeren"}
                      </button>
                    </div>
                  )}
                  {/* The team share of each round's allocation, and the wallet it goes to
                      (X2EarnApps; only the app admin can change them). The rest goes to
                      the rewards pool. The distributor's key is on the server, so a
                      team wallet of its own keeps that money off it. */}
                  {(c?.teamPct != null || c?.teamWallet) && (() => {
                    const dist = String(h?.distributor || "").toLowerCase();
                    const tw = String(c.teamWallet || "");
                    const sameAsDist = !!(tw && dist && tw.toLowerCase() === dist);
                    const refresh = (tx) => { if (tx) { setDiag({ status: "loading" }); runDiagnostics().catch(() => {}); } };
                    const inp = {flex:1,minWidth:0,fontSize:FONT.xs,padding:"7px 9px",border:`1px solid ${T.border}`,borderRadius:6,background:T.bg,color:T.text,fontFamily:"inherit"};
                    const btn = {background:T.green3,color:T.bg,border:"none",borderRadius:6,padding:"8px 12px",fontSize:FONT.xs,fontWeight:700,cursor:teamBusy ? "default" : "pointer",opacity:teamBusy ? 0.6 : 1,whiteSpace:"nowrap"};
                    return (
                      <div data-team-share style={{marginTop:12,paddingTop:10,borderTop:`1px solid ${T.border}`}}>
                        <div style={{fontSize:FONT.xs,fontWeight:700,color:T.text}}>
                          Teamaandeel: {c.teamPct != null ? `${c.teamPct}%` : "?"} van elke toewijzing{c.teamPct != null ? ` (${100 - c.teamPct}% naar de beloningspot)` : ""}
                        </div>
                        <div style={{fontSize:FONT.xs,color:T.textMid,marginTop:3,wordBreak:"break-all"}}>
                          Teamwallet: {tw || "?"}{sameAsDist ? " — de distributor-wallet, waarvan de sleutel op de server staat" : ""}
                        </div>
                        {sameAsDist && <div style={{fontSize:FONT.xs,color:warnOf(T),marginTop:3}}>Tip: met een eigen teamwallet staat het teamaandeel niet onder de sleutel van de server.</div>}
                        {/* Only the app admin may change these (X2EarnApps); a moderator gets into
                            this panel too, and the chain then refuses without a reason (the owner's
                            screenshot, 20 December). Say so before anyone types. */}
                        {(() => {
                          const adm = String(c?.appAdmin ?? h?.appAdmin ?? "");
                          if (!adm || !wallet || adm.toLowerCase() === String(wallet).toLowerCase()) return null;
                          return <div data-team-not-admin style={{fontSize:FONT.xs,color:warnOf(T),marginTop:6,lineHeight:1.45,wordBreak:"break-all"}}>
                            Alleen de app-admin {adm} kan dit wijzigen. Je verbonden wallet ({shortAddr(wallet)}) is dat niet: verbind VeWorld met de app-admin-wallet, of wijzig het in het VeBetterDAO-dashboard.
                          </div>;
                        })()}
                        {onSetTeamShare && (
                          <div style={{display:"flex",gap:6,marginTop:8}}>
                            <input data-team-pct aria-label="Teamaandeel in %" type="text" inputMode="numeric" value={teamPctIn} onChange={(e) => setTeamPctIn(e.target.value.replace(/[^0-9]/g, "").slice(0, 3))} style={inp} />
                            <button disabled={teamBusy} onClick={async () => { setTeamBusy(true); try { refresh(await onSetTeamShare(Number(teamPctIn))); } finally { setTeamBusy(false); } }} style={btn}>Teamaandeel % instellen</button>
                          </div>
                        )}
                        {onSetTeamWallet && (
                          <div style={{display:"flex",gap:6,marginTop:6}}>
                            <input data-team-wallet aria-label="Nieuwe teamwallet" type="text" placeholder="0x… nieuwe teamwallet" value={teamWalletIn} onChange={(e) => setTeamWalletIn(e.target.value.trim())} style={inp} />
                            <button disabled={teamBusy || !teamWalletIn} onClick={async () => { setTeamBusy(true); try { refresh(await onSetTeamWallet(teamWalletIn)); } finally { setTeamBusy(false); } }} style={{...btn, opacity: teamBusy || !teamWalletIn ? 0.6 : 1}}>Teamwallet wijzigen</button>
                          </div>
                        )}
                        <div style={{fontSize:FONT.xs,color:T.textSoft,marginTop:6,lineHeight:1.45}}>Vraagt de app-admin-wallet. Wordt op de chain gecontroleerd voordat je tekent; geldt voor de volgende toewijzing die wordt geclaimd.</div>
                      </div>
                    );
                  })()}
                </>
              )}
            </div>
          );
        })()}

        {onFundPool && (
          <div style={{background:T.card,border:`1px solid ${T.green4||T.border}`,borderRadius:6,padding:"12px 14px",marginBottom:12}}>
            <div style={{fontSize:FONT.xs,fontWeight:800,textTransform:"uppercase",letterSpacing:".6px",color:T.green3,marginBottom:6}}><Em n="coin" /> Beloningspot vullen</div>
            {(() => {
              const empty = pool.status === "live" && pool.b3tr <= 0;
              const c = pool.status === "live" ? (empty ? T.gas : T.green3) : T.textSoft;
              return (
                <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,background:T.bgAlt,border:`1px solid ${empty ? T.gasBorder : T.border}`,borderRadius:6,padding:"9px 12px",marginBottom:10}}>
                  <span style={{fontSize:FONT.xs,fontWeight:700,textTransform:"uppercase",letterSpacing:".6px",color:T.textSoft}}>Saldo van de pot</span>
                  <span style={{display:"inline-flex",alignItems:"center",fontSize:FONT.sm,fontWeight:700,color:c,fontFamily:"'SF Mono',Menlo,'Courier New',monospace"}}>
                    {pool.status === "loading" ? "…" : pool.status === "error" ? "—" : `${pool.b3tr.toFixed(2)} B3TR`}
                    {empty && <span style={{fontSize:FONT.xs,fontWeight:700,marginLeft:6,color:T.gas,background:T.gasBg,border:`1px solid ${T.gasBorder}`,borderRadius:6,padding:"1px 5px"}}>LEEG</span>}
                  </span>
                </div>
              );
            })()}
            <div style={{fontSize:FONT.xs,color:T.textMid,lineHeight:1.5,marginBottom:10}}>Stort B3TR van je verbonden wallet in de beloningspot van deze app. Je tekent één transactie (goedkeuren + storten) in je wallet.</div>
            <div style={{display:"flex",gap:8}}>
              <input value={fundAmt} onChange={e=>setFundAmt(e.target.value)} type="number" min="0" step="1" placeholder="Aantal B3TR"
                style={{flex:1,minWidth:0,boxSizing:"border-box",background:T.bgAlt,border:`1px solid ${T.border}`,borderRadius:6,padding:"10px 12px",fontSize:FONT.sm,color:T.text,outline:"none"}} />
              <button disabled={funding} onClick={async()=>{ setFunding(true); try { await onFundPool(fundAmt); setPool(p=>({...p,status:"loading"})); setTimeout(()=>refreshPool(), 8000); } finally { setFunding(false); } }}
                style={{background:T.green2,color:T.bg,border:0,borderRadius:6,padding:"10px 16px",fontWeight:700,fontSize:FONT.sm,cursor:"pointer",opacity:funding?0.6:1,whiteSpace:"nowrap"}}>
                {funding ? "Tekenen…" : "Pot vullen"}
              </button>
            </div>
            {onMoveToRewardsPool && (
              <div style={{marginTop:8,display:"flex",flexWrap:"wrap",alignItems:"center",gap:8}}>
                <div style={{fontSize:FONT.xs,color:T.textSoft,lineHeight:1.45,flex:"1 1 220px"}}>Worden uitbetalingen teruggedraaid terwijl de pot gevuld is? Verplaats de storting naar de uitkeerbare bucket van de beloningspot (zelfde bedragveld hierboven).</div>
                <button disabled={funding} onClick={async()=>{ setFunding(true); try { await onMoveToRewardsPool(fundAmt); setDiag({ status: "loading" }); runDiagnostics().catch(() => {}); } finally { setFunding(false); } }}
                  style={{background:"transparent",color:T.green3,border:`1px solid ${T.green4||T.border}`,borderRadius:6,padding:"8px 12px",fontWeight:700,fontSize:FONT.xs,cursor:"pointer",whiteSpace:"nowrap",opacity:funding?0.6:1}}>
                  ⇄ Naar beloningspot verplaatsen
                </button>
              </div>
            )}
            {onDisableRewardsPool && (
              <div style={{marginTop:8,display:"flex",flexWrap:"wrap",alignItems:"center",gap:8}}>
                <div style={{fontSize:FONT.xs,color:T.textSoft,lineHeight:1.45,flex:"1 1 220px"}}>Of zet de beloningspot-functie UIT, zodat uitbetalingen direct uit beschikbaar geld komen (geen verplaatsen tussen buckets nodig).</div>
                <button disabled={funding} onClick={async()=>{ setFunding(true); try { await onDisableRewardsPool(); setDiag({ status: "loading" }); runDiagnostics().catch(() => {}); } finally { setFunding(false); } }}
                  style={{background:"transparent",color:T.textMid,border:`1px solid ${T.border}`,borderRadius:6,padding:"8px 12px",fontWeight:700,fontSize:FONT.xs,cursor:"pointer",whiteSpace:"nowrap",opacity:funding?0.6:1}}>
                  <Em n="sliders" /> Functie uitzetten
                </button>
              </div>
            )}
            {onClaimB3TR && (
              <div style={{marginTop:10,paddingTop:10,borderTop:`1px solid ${T.border}`,display:"flex",flexWrap:"wrap",alignItems:"center",justifyContent:"space-between",gap:8}}>
                <div style={{fontSize:FONT.xs,color:T.textSoft,lineHeight:1.45,flex:"1 1 220px"}}>Nog geen test-B3TR? Claim eerst een gratis portie uit de testnet-faucet en vul daarna de pot.</div>
                <button disabled={claiming} onClick={async()=>{ setClaiming(true); try { await onClaimB3TR(); } finally { setClaiming(false); } }}
                  style={{background:"transparent",color:T.green3,border:`1px solid ${T.green4||T.border}`,borderRadius:6,padding:"8px 12px",fontWeight:700,fontSize:FONT.xs,cursor:"pointer",opacity:claiming?0.6:1,whiteSpace:"nowrap"}}>
                  {claiming ? "Claimen…" : <><Em n="drop" /> Test-B3TR claimen</>}
                </button>
              </div>
            )}
          </div>
        )}
        </>)}

          </>)}
        </div>

        {/* What reached the chain, in one line (it was three tiles that read like
            totals for every wallet). */}
        <div data-onchain style={{fontSize:FONT.xs,color:T.textMid,background:T.card,border:`1px solid ${T.border}`,borderRadius:10,padding:"9px 12px",margin:"12px 0 8px",lineHeight:1.5}}>
          <Em n="coin" /> On-chain: <b style={{color:T.text}}>{chain.rows.length}</b> wallet{chain.rows.length !== 1 ? "s" : ""} betaald · <b style={{color:T.text}}>{totalB3tr.toFixed(2)}</b> B3TR · <b style={{color:T.text}}>{totalSubs}</b> uitbetaling{totalSubs !== 1 ? "en" : ""}
          {chain.status === "loading" && <span style={{color:T.textSoft}}> · laden…</span>}
          {chain.status === "error" && <span style={{color:T.gas}}> · node niet bereikbaar</span>}
        </div>
        {readApi && knownWallets && refreshRow}
      </div>
    </div>
  );
}
