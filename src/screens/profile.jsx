import { AVATARS, GM_PAGE, HIDDEN_FILE_INPUT, IS_MOBILE, NETWORK_LABEL, PROFILE_NAME_MAX, SOLAR_UTILS, appLink, generateMonthlyPDF, gmLevelName, listCard, loadProfile, profilePhotoFrom, saveProfile, shareLink, useGalaxyMember } from "../App.jsx";
import { fmtB3tr, localDayTs, nf, shortAddr } from "../lib/format.js";
import { countReadingDays, levelFor, levelName } from "../lib/rules.js";
import { LANGS, getLang, t } from "../i18n.js";
import { Chevron, Icon, IconTile, RowButton } from "./ui.jsx";
import { useEffect, useRef, useState } from "react";
import { COLOR, DARK, FONT, TINTS, TINTS_DARK } from "../theme.js";

// A role (tester, user) is the admin's business: it shows on the admin screen, not here.
export function ProfileHero({ wallet, domain, summary, level, onToast, T }) {
  const [profile, setProfile] = useState(() => loadProfile(wallet));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(profile);
  // Another wallet connected: show that wallet's own profile, not the last one's.
  useEffect(() => { const p = loadProfile(wallet); setProfile(p); setDraft(p); setEditing(false); }, [wallet]);

  const title = profile.name || domain || t("pr.myAccount");
  // Whoever picked nothing gets the app's own drawn seedling; the other avatars are emoji
  // someone chose themselves.
  const face = (a, size) => (!a || a === AVATARS[0] ? <Icon name="sprout" size={size} color={(T === DARK ? TINTS_DARK : TINTS).green[0]} /> : a);
  const fileRef = useRef(null);
  const pickPhoto = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = ""; // so picking the same file again still fires
    if (!f) return;
    const url = await profilePhotoFrom(f);
    if (!url) { onToast?.(t("p.photoBad")); return; }
    setDraft(d => ({ ...d, photo: url }));
  };
  const shown = editing ? draft : profile;
  const save = () => {
    const next = { name: draft.name.trim().slice(0, PROFILE_NAME_MAX), avatar: draft.avatar, photo: draft.photo || "" };
    if (!saveProfile(wallet, next)) onToast?.(t("p.saveBlocked"));
    setProfile(next); setEditing(false);
  };

  return (
    <div className="profile-hero">
      <div style={{display:"flex",alignItems:"center",gap:12}}>
        <div aria-hidden="true" style={{width:48,height:48,flexShrink:0,borderRadius:"50%",overflow:"hidden",background:T.bgAlt,border:`1px solid ${T.border}`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:FONT.xl}}>
          {shown.photo ? <img src={shown.photo} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}} /> : face(shown.avatar, 26)}
        </div>
        <div style={{minWidth:0,flex:1}}>
          <div className="pname" style={{overflowWrap:"anywhere",lineHeight:1.15}}>{editing ? (draft.name.trim() || domain || t("pr.myAccount")) : title}</div>
          {summary && !editing && <div style={{fontSize:FONT.xs,color:T.textMid,marginTop:3}}>{summary}</div>}
          <div style={{fontSize:FONT.xs,color:T.textSoft,marginTop:3,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
            {wallet ? (profile.name && domain ? `${domain} · ${shortAddr(wallet)}` : shortAddr(wallet)) : t("pr.notConnected")}
          </div>
        </div>
        {wallet && !editing && (
          // Icon only, so the name gets the room: "MrUnknownV…" was cut off on a phone.
          <button onClick={() => { setDraft(profile); setEditing(true); }} aria-label={t("m.edit")} title={t("m.edit")}
            style={{flexShrink:0,alignSelf:"flex-start",width:44,height:44,background:"transparent",border:`1px solid ${T.border}`,borderRadius:8,fontSize:FONT.lg,cursor:"pointer",color:T.text,display:"flex",alignItems:"center",justifyContent:"center"}}>
            <Icon name="edit" />
          </button>
        )}
      </div>

      {editing ? (
        <div style={{marginTop:14}}>
          <label style={{display:"block",fontSize:FONT.xs,fontWeight:700,letterSpacing:0,color:T.textSoft,marginBottom:6}}>
            {t("prof.name")}
            <input value={draft.name} maxLength={PROFILE_NAME_MAX} placeholder={domain || t("prof.yourName")}
              onChange={(e) => setDraft(d => ({ ...d, name: e.target.value }))}
              style={{display:"block",width:"100%",boxSizing:"border-box",marginTop:6,background:T.bg,border:`1px solid ${T.border}`,borderRadius:6,padding:"10px 12px",fontSize:FONT.sm,color:T.text,outline:"none",textTransform:"none",letterSpacing:0,fontWeight:500}} />
          </label>
          <div style={{fontSize:FONT.xs,fontWeight:700,letterSpacing:0,color:T.textSoft,margin:"12px 0 6px"}}>{t("prof.photo")}</div>
          {/* Kept in the layout and driven by a <label>, not display:none + .click():
              VeWorld's WebView silently ignores that (see HIDDEN_FILE_INPUT). */}
          <input id="gul-profile-photo" ref={fileRef} type="file" accept="image/*" onChange={pickPhoto} style={HIDDEN_FILE_INPUT} />
          <div style={{display:"flex",gap:8}}>
            <label htmlFor="gul-profile-photo" style={{flex:1,textAlign:"center",background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"10px",fontSize:FONT.xs,fontWeight:700,color:T.text,cursor:"pointer"}}>
              <span style={{display:"inline-flex",alignItems:"center",gap:8}}><Icon name="camera" size={16} />{draft.photo ? t("prof.changePhoto") : t("prof.choosePhoto")}</span>
            </label>
            {draft.photo && (
              <button onClick={() => setDraft(d => ({ ...d, photo: "" }))} style={{background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"10px 12px",fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer"}}>{t("prof.remove")}</button>
            )}
          </div>
          <div style={{fontSize:FONT.xs,fontWeight:700,letterSpacing:0,color:T.textSoft,margin:"12px 0 6px"}}>{t("prof.orAvatar")}</div>
          <div role="radiogroup" aria-label="Avatar" style={{display:"grid",gridTemplateColumns:"repeat(6,1fr)",gap:6}}>
            {AVATARS.map(a => {
              const on = (draft.avatar || AVATARS[0]) === a;
              return (
                <button key={a} role="radio" aria-checked={on} onClick={() => setDraft(d => ({ ...d, avatar: a }))}
                  style={{height:44,display:"flex",alignItems:"center",justifyContent:"center",fontSize:FONT.lg,borderRadius:10,cursor:"pointer",background:on ? T.bgAlt : "transparent",border:`${on ? 2 : 1}px solid ${on ? T.green3 : T.border}`}}>
                  {face(a, 22)}
                </button>
              );
            })}
          </div>
          <div style={{fontSize:FONT.xs,color:T.textSoft,lineHeight:1.5,marginTop:10}}>{t("prof.deviceOnly")}</div>
          <div style={{display:"flex",gap:8,marginTop:12}}>
            <button onClick={() => setEditing(false)} style={{flex:1,background:"transparent",border:`1px solid ${T.border}`,borderRadius:6,padding:"11px",fontSize:FONT.xs,fontWeight:700,color:T.textMid,cursor:"pointer"}}>{t("prof.cancel")}</button>
            <button onClick={save} style={{flex:2,background:COLOR.leafDeep,border:"none",borderRadius:6,padding:"11px",fontSize:FONT.xs,fontWeight:800,color:T === DARK ? T.bg : COLOR.white,cursor:"pointer"}}>{t("prof.save")}</button>
          </div>
        </div>
      ) : wallet ? (
        <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center",marginTop:12}}>
          {wallet && level && <span style={{fontSize:FONT.xs,fontWeight:700,background:T.bgAlt,color:T.text,border:`1px solid ${T.border}`,borderRadius:999,padding:"4px 10px",display:"inline-flex",alignItems:"center",gap:6}}><Icon name={level.line} size={13} color={(T === DARK ? TINTS_DARK : TINTS)[level.tint][0]} />{t("p.level", { name: levelName(level) })}</span>}
          {wallet && <GalaxyMemberBadge wallet={wallet} T={T} />}
        </div>
      ) : null}
    </div>
  );
}

// Progress: the next GM level and what it still costs. Upgrading is VeBetterDAO's
// own transaction (B3TR goes to its treasury), so this only links there.
export function GalaxyMemberNext({ wallet, T }) {
  const gm = useGalaxyMember(wallet);
  if (gm.status !== "ok") return null;
  const top = gm.b3trToUpgrade === 0 || (gm.maxLevel > 0 && gm.level >= gm.maxLevel);
  return (
    <div className="chart-card" data-chart="gm-next" style={{ margin: "0 14px 12px" }}>
      <div className="chart-hdr"><div className="chart-title">{t("gm.title")}</div></div>
      <div style={{ fontSize: FONT.sm, color: T.text, lineHeight: 1.5 }}>
        <strong>{gmLevelName(gm.level)}</strong>
        {top ? <> · {t("gm.maxReached")}</> : <> → <strong>{gmLevelName(gm.level + 1)}</strong></>}
      </div>
      {!top && gm.b3trToUpgrade != null && (
        <div style={{ fontSize: FONT.xs, color: T.textMid, marginTop: 4 }}>{t("gm.toUpgrade", { amount: fmtB3tr(gm.b3trToUpgrade) })}</div>
      )}
      {!top && (
        <a href={GM_PAGE} target="_blank" rel="noopener noreferrer" style={{ display: "inline-block", marginTop: 8, fontSize: FONT.xs, fontWeight: 700, color: T.green3 }}>{t("gm.upgradeLink")}</a>
      )}
    </div>
  );
}

export function GalaxyMemberBadge({ wallet, T }) {
  const gm = useGalaxyMember(wallet);
  const [imgOk, setImgOk] = useState(true);
  useEffect(() => { setImgOk(true); }, [wallet]);
  const pill = { display: "inline-flex", alignItems: "center", gap: 6, fontSize: FONT.xs, fontWeight: 800, background: T.bgAlt, color: T.text, border: `1px solid ${T.border}`, borderRadius: 999, padding: "4px 10px", textDecoration: "none", maxWidth: "100%" };
  if (gm.status === "loading") return <span style={{ ...pill, color: T.textSoft }} aria-busy="true" title={t("gm.loading")}><Icon name="planet" size={16} color={(T === DARK ? TINTS_DARK : TINTS).purple[0]} />GM NFT…</span>;
  if (gm.status === "error") return <span style={{ ...pill, color: T.textSoft, fontWeight: 700 }} title={t("gm.error")}><Icon name="planet" size={16} color={(T === DARK ? TINTS_DARK : TINTS).purple[0]} />{t("gm.errorShort")}</span>;
  if (gm.status === "none") return <a href={GM_PAGE} target="_blank" rel="noopener noreferrer" style={{ ...pill, color: T.green3, minHeight: 36, padding: "6px 12px" }} title={t("gm.none")}><Icon name="planet" size={16} color={(T === DARK ? TINTS_DARK : TINTS).purple[0]} />{t("gm.getShort")}</a>;
  const name = gm.level >= 1 && gm.level <= 10 ? gmLevelName(gm.level) : "";
  const level = gm.maxLevel >= gm.level && gm.level > 0 ? t("gm.levelOf", { n: gm.level, max: gm.maxLevel }) : t("gm.level", { n: gm.level });
  return (
    <span style={{ ...pill, paddingLeft: 3 }} title={`${t("gm.title")} #${gm.tokenId}`}>
      {gm.image && imgOk
        ? <img src={gm.image} alt="" width="22" height="22" style={{ width: 22, height: 22, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} onError={() => setImgOk(false)} />
        : <span style={{ width: 22, display: "flex", justifyContent: "center" }}><Icon name="planet" size={16} color={(T === DARK ? TINTS_DARK : TINTS).purple[0]} /></span>}
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>GM {name ? `${name} · ` : ""}{level}</span>
    </span>
  );
}

// This wallet's own invite link, in view with a button to copy it. It only opened the
// share window before, and where that doesn't show (a computer, 26 December) nothing
// seemed to happen and nobody could see they had a link.
function InviteRow({ code, onToast, T }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const box = useRef(null);
  const url = appLink(`?ref=${code}`);
  const copy = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(url); ok = true; } catch {
      // No clipboard access: select it, so it can be copied by hand if this fails too.
      try { window.getSelection().selectAllChildren(box.current); ok = document.execCommand("copy"); } catch { /* it is selected */ }
    }
    if (ok) { setCopied(true); setTimeout(() => setCopied(false), 2500); }
  };
  const btn = { flex: 1, minHeight: 44, padding: "0 12px", borderRadius: 8, fontSize: FONT.sm, fontWeight: 700, cursor: "pointer" };
  return (
    <>
      <RowButton T={T} icon="invite" tint="purple" label={t("pr.invite")} sub={t("pr.invite.sub")} open={open} onClick={() => setOpen(o => !o)} />
      {open && (
        <div style={{ padding: "12px 14px 14px", borderBottom: `1px solid ${T.border}` }}>
          <div ref={box} data-invite-link style={{ padding: "10px 12px", background: T.bg, border: `1px solid ${T.border}`, borderRadius: 8, fontSize: FONT.sm, lineHeight: 1.45, color: T.text, wordBreak: "break-all", userSelect: "all", WebkitUserSelect: "all" }}>{url}</div>
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button type="button" data-invite-copy aria-live="polite" onClick={copy} style={{ ...btn, border: "none", background: T.green2, color: T === DARK ? T.bg : COLOR.white }}>{copied ? t("nowallet.done") : t("nowallet.copy")}</button>
            {typeof navigator !== "undefined" && navigator.share && IS_MOBILE && (
              <button type="button" data-invite-share onClick={() => shareLink({ url, text: t("pr.invite.text"), onToast, copied: t("pr.invite.copied") })}
                style={{ ...btn, border: `1px solid ${T.border}`, background: "transparent", color: T.text }}>{t("imp.share")}</button>
            )}
          </div>
        </div>
      )}
    </>
  );
}

// Profile: you. Settings live one tap away, not on this page.
export function ProfileScreen({ b3tr, subs, wallet, walletDomain, setTab, onOpenSettings, onOpenHelp, onOpenFeedback, onOpenImpact, refCode, onToast, T }) {
  const readings = subs.filter(s => s.type !== "eco").length;
  const first = subs.reduce((m, s) => { const t = s.submittedAt || localDayTs(s.date) || 0; return t && (!m || t < m) ? t : m; }, 0);
  const summary = `${t("pr.summary", { amount: nf(b3tr), n: readings })}${first ? t("pr.since", { date: new Date(first).toLocaleDateString(getLang(), { month: "short", year: "numeric" }) }) : ""}`;
  return (
    <>
      <div className="sub-header" style={{display:"flex",alignItems:"flex-end",justifyContent:"space-between",gap:10}}>
        <div>
          <h1 className="sub-title">{t("pr.title")}</h1>
          <div className="sub-sub">{t("pr.sub")}</div>
        </div>
        <button type="button" onClick={onOpenSettings} aria-label={t("pr.settings")} className="dark-toggle" style={{width:44,height:44,fontSize:FONT.lg,background:T.card}}><Icon name="sliders" size={20} color={(T === DARK ? TINTS_DARK : TINTS).teal[0]} /></button>
      </div>
      <ProfileHero wallet={wallet} domain={walletDomain} level={levelFor(countReadingDays(subs)).level} summary={wallet ? summary : ""} onToast={onToast} T={T} />
      <div style={listCard(T)}>
        <RowButton T={T} icon="receipt" tint="teal" label={t("pr.history")} sub={subs.length ? t("pr.history.sub", { n: subs.length }) : t("pr.history.empty")} onClick={() => setTab("history")} />
        {/* Invite links (4 December): the server records whose link brought a new wallet. */}
        {refCode && <InviteRow code={refCode} onToast={onToast} T={T} />}
        <RowButton T={T} icon="globe" tint="green" label={t("pr.impact")} sub={t("pr.impact.sub")} onClick={onOpenImpact} />
        <RowButton T={T} icon="help" tint="amber" label={t("pr.help")} sub={t("pr.help.sub")} onClick={onOpenHelp} />
        <RowButton T={T} icon="mail" tint="blue" label={t("pr.feedback")} sub={t("pr.feedback.sub")} onClick={onOpenFeedback} last />
      </div>
    </>
  );
}

export function SettingsScreen({ lang, onLang, b3tr, subs, wallet, setShowWallet, dark, setDark, onTutorial, onEditMeters, onEditSolar, meters, isAdmin, onOpenAdmin, onOpenReader, onToast, onReset, onBack, T }) {
  const meterNo = (meters?.electric || "").trim();
  const group = (title) => <div style={{fontSize:FONT.xs,fontWeight:700,letterSpacing:0,color:T.textSoft,margin:"14px 18px 6px"}}>{title}</div>;
  return (
    <>
      <div style={{display:"flex",alignItems:"center",gap:10,padding:"14px 14px 2px"}}>
        <button type="button" onClick={onBack} aria-label={t("set.back")} className="dark-toggle" style={{width:44,height:44,fontSize:FONT.lg,background:T.card}}>‹</button>
        <h1 className="sub-title">{t("pr.settings")}</h1>
      </div>

      {group(t("set.appearance"))}
      <div style={listCard(T)}>
        <RowButton T={T} icon="moon" tint="blue" label={t("set.dark")} sub={dark ? t("set.on") : t("set.off")} onClick={() => setDark(d => !d)} last
          right={<span aria-hidden="true" className={`toggle ${dark ? "on" : ""}`} style={{display:"inline-block"}}><span className="toggle-dot"/></span>} />
      </div>

      {group(t("set.language"))}
      {/* One row with a dropdown, like the other settings: twenty buttons in a
          wrapping block were a jumble. */}
      <div style={listCard(T)}>
        <label style={{display:"flex",alignItems:"center",gap:12,minHeight:56,padding:"0 14px",cursor:"pointer"}}>
          <IconTile name="globe" tint="blue" T={T} />
          <span style={{flex:1,minWidth:0,fontSize:FONT.sm,fontWeight:700,color:T.text}}>{t("set.language")}</span>
          {/* The owner, 3 December: the dropdown was too big. Phones get 16px on every
              field (below that iOS zooms in on a tap), which made it the largest text
              in the row. What shows is a label at the row's size; the real select lies
              over it, invisible, so a tap still opens the phone's own list. */}
          <span data-lang-picker style={{position:"relative",display:"inline-flex",alignItems:"center",gap:6,maxWidth:"55%",minHeight:36,padding:"4px 10px",borderRadius:8,border:`1px solid ${T.border}`,background:T.card,color:T.text,fontSize:FONT.sm,fontWeight:600}}>
            <span aria-hidden="true" style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{LANGS[lang] || lang}</span>
            <Chevron size={14} color={T.textSoft} />
            <select aria-label={t("set.language")} value={lang} onChange={(e) => onLang(e.target.value)}
              style={{position:"absolute",inset:0,width:"100%",height:"100%",opacity:0,fontSize:FONT.md,cursor:"pointer",border:0,margin:0}}>
              {Object.entries(LANGS).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
            </select>
          </span>
        </label>
      </div>

      {group(t("set.meter"))}
      <div style={listCard(T)}>
        <RowButton T={T} icon="hash" tint="teal" label={t("set.meterStart")} sub={meterNo ? t("set.meterStart.sub", { n: meterNo }) : t("set.register")} onClick={onEditMeters} />
        {SOLAR_UTILS.length > 0 && <RowButton T={T} icon="sun" tint="amber" label={t("set.solar")} sub={(meters?.solar || "").trim() ? `Meter #${meters.solar}` : t("set.solar.add")} onClick={onEditSolar} />}
        <RowButton T={T} icon="plug" tint="green" label={t("set.auto")} sub={t("set.auto.sub")} onClick={onOpenReader} last />
      </div>

      {group(t("set.data"))}
      <div style={listCard(T)}>
        <RowButton T={T} icon="file" tint="blue" label={t("set.report")} sub={t("set.report.sub")} last
          onClick={async () => { const r = await generateMonthlyPDF(b3tr, subs); if (r === "cancelled") return; onToast?.(r === "shared" ? t("set.reportOk") : r === "saved" ? t("set.reportSaved") : t("set.reportFail")); }} />
      </div>

      {group(t("set.account"))}
      <div style={listCard(T)}>
        <RowButton T={T} icon="wallet" tint="purple" label={t("set.wallet")} sub={wallet ? t("set.wallet.switch", { addr: shortAddr(wallet) }) : t("set.wallet.connect")} onClick={() => setShowWallet(true)} />
        <RowButton T={T} icon="book" tint="teal" label={t("set.tutorial")} sub={t("set.tutorial.sub")} onClick={onTutorial} />
        {isAdmin && <RowButton T={T} icon="shield" tint="grey" label="Adminpaneel" sub="Deelnemers, rollen en de pot" onClick={onOpenAdmin} />}
        {/* For everyone: on a shared phone the reader's device token and the history
            stayed behind, and only an admin could clear them. */}
        <RowButton T={T} icon="trash" label={t("set.forget")} sub={t("set.forget.sub")} danger last
          onClick={() => { if (window.confirm(t("set.forget.confirm"))) onReset?.(); }} />
      </div>

      <div style={{fontSize:FONT.xs,color:T.textSoft,textAlign:"center",margin:"8px 0 18px"}}>Green Utility Log · {NETWORK_LABEL}</div>
    </>
  );
}
