import { GM_PAGE, PI_ICON, SOLAR_UTILS, UTIL_ICONS, saveBaselines, saveMeters, useDialog, utilName, IS_MOBILE } from "../App.jsx";
import { normDecimal } from "../lib/format.js";
import { UTILS } from "../lib/rules.js";
import { getLang, t } from "../i18n.js";
import { NETWORK } from "../network.js";
import { IconTile, LogoTile, PiItem } from "./ui.jsx";
import { useEffect, useRef, useState } from "react";
import { COLOR } from "../theme.js";

// `onConnect`: opens the wallet dialog; given when no wallet is connected yet. The last
// slide's button then connects right away (the owner, 26 December) instead of leading to
// a second screen with the same button; that screen is what is left when the dialog is closed.
export function IntroScreen({ onStart, onConnect }) {
  const main = NETWORK === "mainnet";
  // What it takes before the steps, whose first one is the wallet (the owner, 26 December).
  const slides = ["about", ...(main ? ["members"] : []), "how"];
  const [slide, setSlide] = useState(0);
  const trackRef = useRef(null);
  const isLast = slide === slides.length - 1;
  const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const num = (v) => { try { return new Intl.NumberFormat(getLang()).format(v); } catch { return String(v); } };

  // Which slide is in view: swiping moves it, and so do the dots and the button.
  useEffect(() => {
    const el = trackRef.current;
    if (!el || typeof IntersectionObserver !== "function") return;
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting && e.intersectionRatio > 0.6) setSlide(Number(e.target.dataset.i)); }), { root: el, threshold: [0.6] });
    [...el.children].forEach((c) => io.observe(c));
    return () => io.disconnect();
  }, []);
  const go = (i) => {
    const el = trackRef.current?.children[i];
    if (el) el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", inline: "center", block: "nearest" });
    setSlide(i);
  };

  return (
    <div className="intro-screen pi">
      <div className="pi-top">
        <LogoTile size={28} shadow={false} />
        <span>Green Utility Log</span>
        {!isLast && <button type="button" className="pi-skip" onClick={onStart}>{t("intro.skip2")}</button>}
      </div>
      <div className="gi-track" ref={trackRef} tabIndex={0} aria-roledescription="carousel">
        {slides.map((k, i) => (
          <section key={k} data-i={i} data-slide={k} className={`pi-slide${i === slide ? " on" : ""}`} aria-hidden={i === slide ? undefined : "true"}>
            <div className="pi-body">
              {k === "about" && (
                <>
                  {main && <p className="pi-k">{t("intro.p1.k")}</p>}
                  <h1 className="pi-t">{t("intro.p1.t")}</h1>
                  <p className="pi-s">{t("intro.p1.s")}</p>
                  <ul className="pi-list">
                    <PiItem icon="pulse" title={t("intro.p1.a.t")} sub={t("intro.p1.a.s")} />
                    <PiItem icon="wallet" title={t("intro.p1.b.t")} sub={t("intro.p1.b.s")} />
                  </ul>
                </>
              )}
              {k === "how" && (
                <>
                  <p className="pi-k">{t("intro.p2.k")}</p>
                  <h1 className="pi-t">{t("intro.p2.t")}</h1>
                  <ol className="pi-list">
                    <PiItem n="1" title={t("intro.p2.1.t")} sub={t("intro.p2.1.s")} />
                    <PiItem n="2" title={t("intro.p2.2.t")} sub={t("intro.p2.2.s")} />
                    <PiItem n="3" title={t("intro.p2.3.t")} sub={t("intro.p2.3.s")} />
                  </ol>
                  {/* The worked example: 6 kWh used against the 8 kWh target = 2 kWh saved. */}
                  <div className="pi-calc" data-calc>
                    <div className="pi-r"><span>{t("intro.p2.used")}</span><b>{num(6)} kWh</b></div>
                    <div className="pi-bar" aria-hidden="true"><i /></div>
                    <div className="pi-r"><span>{t("intro.p2.target")}</span><b>{num(8)} kWh</b></div>
                    <div className="pi-r tot"><span>{t("intro.p2.saved")}</span><b>{num(2)} kWh</b></div>
                  </div>
                </>
              )}
              {k === "members" && (
                <>
                  <p className="pi-k">{t("intro.p3.k")}</p>
                  <h1 className="pi-t">{t("intro.p3.t")}</h1>
                  <p className="pi-s">{t("intro.p3.s")}</p>
                  <ul className="pi-list">
                    <PiItem icon="medal" title={t("intro.5.c1")} />
                    <PiItem icon="check" title={t("intro.5.c2")} />
                    <PiItem icon="passport" title={t("intro.5.c3")} />
                  </ul>
                  <p className="pi-note">{t("intro.p3.note")} <a href={GM_PAGE} target="_blank" rel="noopener noreferrer">{t("intro.p3.link")}</a></p>
                </>
              )}
            </div>
          </section>
        ))}
      </div>

      <div className="pi-foot">
        <div style={{display:"flex",gap:6,justifyContent:"center",marginBottom:16}}>
          {slides.map((_, i) => (
            <button
              key={i}
              aria-label={t("intro.slide", { n: i + 1, total: slides.length })}
              aria-current={i === slide ? "step" : undefined}
              style={{
                width: i === slide ? 22 : 7, height: 7, padding: 0,
                // A 7px dot with a 27px tap area: the transparent border is part of it.
                border: "10px solid transparent", backgroundClip: "padding-box", boxSizing: "content-box",
                margin: "-10px -4px", borderRadius: 16,
                // backgroundColor, not background: the shorthand would reset the clip
                // and colour the whole tap area.
                backgroundColor: i === slide ? COLOR.mint : "rgba(255,255,255,0.3)", transition: reduce ? "none" : "width .25s, background-color .25s", cursor: "pointer",
              }}
              onClick={() => go(i)}
            />
          ))}
        </div>
        <button className="intro-btn" onClick={() => { if (!isLast) { go(slide + 1); return; } onStart(); onConnect?.(); }} style={{ marginTop: 0, maxWidth: "none", width: "100%" }}>
          {!isLast ? t("intro.cont") : onConnect ? t("gate.button") : t("intro.go")}
        </button>
        {isLast && onConnect && <p data-pick className="pi-note" style={{textAlign:"center",margin:"12px 0 0"}}>{IS_MOBILE ? t("gate.pick.mobile") : t("gate.pick.desktop")}</p>}
      </div>
    </div>
  );
}

export function BaselineOnboarding({ onDone, utils, existingBaselines, existingMeters, editMode, canRestore, onRestore, restoring, onAdmin, hasAccess }) {
  // The server already knows this wallet's meter and only this browser doesn't: then
  // getting it back is the one thing to do, and the fields wait behind a link. (The
  // owner, 26 December, on a second device: "Now add your meter" read as if the app
  // didn't know the wallet.) Never over something already typed.
  const [byHand, setByHand] = useState(false);
  const known = !!canRestore && !byHand;
  const restoreBtn = useRef(null);
  useEffect(() => { if (known) restoreBtn.current?.focus({ preventScroll: true }); }, [known]);
  const restore = async () => { if (await onRestore() === "form") setByHand(true); };
  const dlg = useDialog(null, known ? t("reg.known.t") : t("reg.title.new"));
  // Which utilities this screen registers. Defaults to the required ones
  // (electric/gas/water); solar is added separately as an optional extra.
  const shown = (utils && utils.length) ? utils : UTILS.filter(u => !u.optional);
  const [baselines, setBaselines] = useState(existingBaselines || { electric:"", gas:"", water:"", solar:"" });
  const [meters, setMeters]       = useState(existingMeters || { electric:"", gas:"", water:"", solar:"" });
  // A meter number the admin registered (/meter/registered) can arrive after this
  // screen opened: it fills a field that is still empty, never one the user typed in.
  useEffect(() => {
    setMeters((m) => {
      let changed = false;
      const next = { ...m };
      for (const [k, v] of Object.entries(existingMeters || {})) {
        if (!String(next[k] || "").trim() && String(v || "").trim()) { next[k] = v; changed = true; }
      }
      return changed ? next : m;
    });
  }, [existingMeters]);
  // Which inputs the user has visited and left. Validation styling keys off this:
  // an empty field nobody has touched yet is simply empty, not wrong.
  const [touched, setTouched]     = useState({});
  const markTouched = (k) => setTouched(t => (t[k] ? t : { ...t, [k]: true }));

  // Baseline readings are typed in by hand — registration earns no B3TR, so it
  // needs no photo/OCR step. Photo verification only guards the reward-earning
  // submissions on the Submit screen.

  const isSolarOnly = shown.length === 1 && shown[0].id === "solar";
  // Anti-fraud: a meter that's already registered is LOCKED — you can view it but
  // not change the number or baseline (which would let you reset cooldowns or
  // inflate the next usage delta). Only not-yet-registered meters are editable.
  const isLocked = (u) => editMode && (existingMeters?.[u.id] || "").trim().length > 0;
  const allLocked = shown.length > 0 && shown.every(isLocked);
  // In edit mode every shown meter is expected; on first setup only the
  // non-optional ones are required to continue.
  const required = editMode ? shown : shown.filter(u => !u.optional);
  const hasNo = (u) => (meters[u.id] || "").trim().length > 0;
  // The baseline is the user's REAL current reading — the starting point every
  // future usage is measured from. It's required (no invented default), otherwise
  // the first submission would compute a nonsense delta.
  const hasBaseline = (u) => { const v = parseFloat(baselines[u.id]); return Number.isFinite(v) && v >= 0; };
  // A meter is complete only with BOTH its number and a starting reading. Optional
  // meters need a baseline only once their number is filled in.
  const allMetersFilled = required.every(hasNo) && shown.filter(u => required.includes(u) || hasNo(u)).every(hasBaseline);

  const handleDone = () => {
    if (!allMetersFilled) return;
    // Merge into the existing data so editing one meter never wipes the others.
    const nextBaselines = { ...(existingBaselines || {}) };
    const nextMeters    = { ...(existingMeters || {}) };
    for (const u of shown) {
      // Use the reading the user actually entered; fall back only to an existing
      // (already-registered) baseline, never to an invented default.
      nextBaselines[u.id] = (baselines[u.id] || "").trim() || (existingBaselines?.[u.id] || "");
      nextMeters[u.id]    = (meters[u.id] || "").trim();
    }
    saveBaselines(nextBaselines);
    saveMeters(nextMeters);
    onDone(nextBaselines, nextMeters);
  };

  const title = known ? t("reg.known.t") : allLocked ? t("reg.title.locked") : (isSolarOnly ? t("reg.title.solar") : (editMode ? t("reg.title.edit") : t("reg.title.new")));
  const sub = known ? t("reg.known.s") : allLocked
    ? t("reg.sub.locked")
    : isSolarOnly
      ? t("reg.sub.solar")
      : t("reg.sub.new");

  // Pressed too early: say what is missing and go to it, instead of a grey button.
  const formRef = useRef(null);
  const [tried, setTried] = useState(false);
  const finish = () => {
    if (allMetersFilled) { handleDone(); return; }
    setTried(true);
    formRef.current?.querySelector('[data-empty="true"]')?.focus();
  };

  // The intro's look (the owner, 26 December: "looks amateurish, not the latest
  // design"): this screen comes right after it. The same on a phone and a computer,
  // in light and dark.
  return (
    <div {...dlg} className="onboard pi" data-register={known ? "known" : "form"}>
      <div className="pi-top"><LogoTile size={28} shadow={false} /><span>Green Utility Log</span></div>
      <div className="ob-scroll" ref={formRef}>
        <div className="pi-body">
          {hasAccess && <p data-has-access role="status" className="ob-ok"><svg viewBox="0 0 24 24" aria-hidden="true">{PI_ICON.check}</svg><span>{t(known ? "reg.known" : "reg.access")}</span></p>}
          <h1 className="pi-t">{title}</h1>
          <p className="pi-s">{sub}</p>
          {known ? (
            <ul className="pi-list">
              {shown.filter(hasNo).map((u) => <PiItem key={u.id} icon="pulse" title={`${utilName(u.id)} (${u.unit})`} sub={meters[u.id]} />)}
            </ul>
          ) : shown.map((u) => {
            const needsMeter = required.includes(u), locked = isLocked(u);
            const noMissing = needsMeter && !hasNo(u), readMissing = (needsMeter || hasNo(u)) && !hasBaseline(u);
            const bad = (missing, key) => missing && (tried || !!touched[key]);
            return (
              <div key={u.id} role="group" aria-labelledby={`ob-${u.id}`}>
                <div className="ob-util" id={`ob-${u.id}`}><span aria-hidden="true">{UTIL_ICONS[u.id]}</span><span>{utilName(u.id)}{locked ? ` · ${t("reg.locked")}` : !needsMeter ? ` · ${t("reg.optional")}` : ""}</span></div>
                <div className="ob-f">
                  <label className="ob-l" htmlFor={`ob-no-${u.id}`}>{needsMeter ? t("reg.meterNo") : t("reg.meterNo.optional")}</label>
                  <input
                    id={`ob-no-${u.id}`} className="ob-in" type="text" autoComplete="off" readOnly={locked}
                    data-empty={noMissing} aria-invalid={bad(noMissing, `m:${u.id}`)}
                    value={meters[u.id] || ""}
                    onChange={locked ? undefined : (e => { setByHand(true); setMeters(m => ({...m,[u.id]:e.target.value})); })}
                    onBlur={() => markTouched(`m:${u.id}`)}
                  />
                </div>
                <div className="ob-f">
                  <label className="ob-l" htmlFor={`ob-read-${u.id}`}>{t("reg.reading", { example: u.ph[0] })}</label>
                  <input
                    id={`ob-read-${u.id}`} className="ob-in" type="text" inputMode="decimal" autoComplete="off" readOnly={locked} style={{paddingRight:56}}
                    data-empty={readMissing} aria-invalid={bad(readMissing, `b:${u.id}`)}
                    value={baselines[u.id] || ""}
                    onChange={locked ? undefined : (e => { setByHand(true); setBaselines(b => ({...b,[u.id]:normDecimal(e.target.value)})); })}
                    onBlur={() => markTouched(`b:${u.id}`)}
                  />
                  <span className="ob-unit" aria-hidden="true">{u.unit}</span>
                </div>
              </div>
            );
          })}
          {/* Only while solar is offered (it is commented out of UTILS for now). */}
          {!known && SOLAR_UTILS.length > 0 && !isSolarOnly && !allLocked && <p className="pi-note">{t("reg.solar")}</p>}
          {!known && allLocked && <p className="pi-note">{t("reg.allLocked")}</p>}
        </div>
        <div className="pi-foot">
          {!known && tried && !allMetersFilled && <p className="ob-err" role="alert">{t("reg.missing")}</p>}
          {known ? (
            <div data-restore>
              <button ref={restoreBtn} type="button" className="intro-btn" onClick={restore} disabled={restoring} style={{marginTop:0,maxWidth:"none",...(restoring?{opacity:.6,cursor:"wait"}:{})}}>{restoring ? "…" : t("reg.restore.btn")}</button>
            </div>
          ) : (
            <button type="button" data-register-done className="intro-btn" onClick={finish} style={{marginTop:0,maxWidth:"none"}}>{allLocked ? t("reg.done.locked") : (isSolarOnly ? t("reg.done.solar") : t("reg.done"))}</button>
          )}
          {known && <button type="button" data-by-hand className="ob-link" onClick={() => setByHand(true)} disabled={restoring}>{t("reg.known.self")}</button>}
          {canRestore && !known && <div data-restore><button type="button" className="ob-link" onClick={restore} disabled={restoring}>{restoring ? "…" : t("reg.restore.btn")}</button></div>}
          {/* The owner, 3 December: "I must be able to log in with my admin wallet, but
              it makes me register a meter." An admin wallet doesn't need one to manage
              the app: straight to the admin panel, nothing registered. In Dutch, like
              the admin panel itself (the owner, 19 December). */}
          {onAdmin && <button type="button" data-admin-skip className="ob-link" onClick={onAdmin}>Naar het adminpaneel, zonder meter</button>}
        </div>
      </div>
    </div>
  );
}

// A QR code of this page, for moving from a computer to a phone. The encoder is
// only loaded on a computer.
export function PhoneQr({ T }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let live = true;
    import("qrcode")
      .then((m) => (m.default || m).toDataURL(window.location.origin + window.location.pathname, { margin: 1, width: 360, color: { dark: COLOR.ink, light: COLOR.white } }))
      .then((u) => { if (live) setSrc(u); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return src
    ? <img src={src} alt={t("v.qrAlt")} width={180} height={180} style={{ display: "block", margin: "0 auto 12px", borderRadius: 8, border: `1px solid ${T.border}` }} />
    : <IconTile name="phone" tint="blue" T={T} size={48} />;
}
