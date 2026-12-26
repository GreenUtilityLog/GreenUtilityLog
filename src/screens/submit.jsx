import { Icon, IconTile, Chevron } from "./ui.jsx";
import { ChunkBoundary, SmartMeterCard, TURNSTILE_SITE_KEY, UTIL_ICONS, getColorBg, utilName, validDeviceToken } from "../App.jsx";
import { checkPhotoOk, getCooldownRemaining } from "../lib/cooldown.js";
import { fmtCooldown, nf, normDecimal } from "../lib/format.js";
import { MAX_SPAN_DAYS, MIN_SPAN_DAYS, OWN_TARGETS, RULES, SAVING_UTILS, USAGE_RANGES, UTILS, frugalBonus, nearZeroUsage, nfTarget, oneRegisterSuspect, previewSaving, targetPerDay } from "../lib/rules.js";
import { t } from "../i18n.js";
import { VerifyZone } from "./photo.jsx";
import { Fragment, Suspense, useEffect, useState } from "react";
import { COLOR, DARK, FONT, TINTS, TINTS_DARK } from "../theme.js";

export function SubmitScreen({ isFirst = false, rewardFactor = 1, u, selUtil, setSelUtil, aiOk, setAiOk, setPhoto, reading, setReading, prevRead, setPrevRead,
  dualTariff, setDualTariff, regLow, setRegLow, regNormal, setRegNormal, photoRegister,
  fixBasis, fixBusy, runFixBasis, dismissFixBasis, busy, usage, reward, days, handleSubmit, verifyKey, wallet, setShowWallet, subs, meters, T, setTab, onMeterAutoSubmit, meterAutoBusy, onRegisterMeter, startOnReader = false, onStartedReader }) {
  const meterNo  = (meters?.[selUtil] || "").trim();
  // Submittable when current ≥ previous (equal = zero usage = valid, max reward).
  const _r = parseFloat(reading), _p = parseFloat(prevRead);
  const readingReady = Number.isFinite(_r) && Number.isFinite(_p) && _r >= _p;
  const readingLower = Number.isFinite(_r) && Number.isFinite(_p) && _r < _p;

  // Returning users already have a known previous reading (auto-filled from their
  // last submission). Show it as a compact chip and ask for only the CURRENT value,
  // instead of two number fields — fewer inputs, fewer typos. First-timers (no
  // history for this meter) still get the editable "Previous" field.
  const [editPrev, setEditPrev] = useState(false);
  useEffect(() => { setEditPrev(false); }, [selUtil]); // switching meters resets the chip
  const lastSub = (subs || []).find(s => s.type === selUtil && s.status !== "failed" && Number.isFinite(parseFloat(s.cur)));
  const lastKnown = lastSub ? String(lastSub.cur) : "";
  const knowPrev = !!lastKnown && !editPrev;
  const [tipsOpen, setTipsOpen] = useState(false); // photo tips collapsed by default
  // Still within the wait after the last paid reading (the owner, 8 December: "the
  // button doesn't work?" — it scrolled to a photo step that said "next submission
  // in 2h 32m", while it still said "Take the meter photo"). Re-drawn every 30 s,
  // so the button comes back by itself when the wait is over.
  const waitMs = getCooldownRemaining(selUtil);
  const [, setWaitTick] = useState(0);
  useEffect(() => {
    if (waitMs <= 0) return;
    const id = setInterval(() => setWaitTick((x) => x + 1), Math.min(30000, Math.max(1000, waitMs + 500)));
    return () => clearInterval(id);
  }, [waitMs > 0]);
  // Two clearly-offered ways to submit a meter reading: a photo, or type it / connect
  // a reader. The type/reader path (auto meter ingestion) is electricity-only, so for
  // other utilities we show only the photo path.
  const autoAvailable = selUtil === "electric";
  const [method, setMethod] = useState(startOnReader && autoAvailable ? "type" : "photo"); // "photo" | "type"
  useEffect(() => { if (!autoAvailable) setMethod("photo"); }, [autoAvailable]);
  useEffect(() => { if (startOnReader) onStartedReader?.(); }, []);
  // Most people never connect a reader, so don't make everyone choose between two
  // methods. The Photo/Auto switch only appears once a reader has actually been
  // paired (its device token is cached); otherwise the default path is just Photo,
  // with a quiet link at the bottom for anyone who wants to set a reader up.
  const hasReader = (() => {
    try { return validDeviceToken(localStorage.getItem(`gul_mtoken_${String(wallet || "").toLowerCase()}`)); } catch { return false; }
  })();
  const showMethodSwitch = autoAvailable && hasReader;
  // The chosen one filled, the other an outline (the audit, 20 December: the grey
  // filled one looked pressed, the chosen one only had a coloured edge).
  // The same switch as the tabs on Progress.
  const methodBtn = (id, icon, name) => {
    const active = (id === "photo") === (method === "photo");
    return (
      <button type="button" data-method={id} aria-pressed={active} onClick={() => setMethod(id === "photo" ? "photo" : "type")}
        style={{ minHeight:44, display:"flex", alignItems:"center", justifyContent:"center", gap:8, border:"none", borderRadius:6, cursor:"pointer", fontSize:FONT.sm, fontWeight:active ? 800 : 700, background:active ? T.card : "transparent", color:active ? T.text : T.textSoft }}>
        <Icon name={icon} size={18} color={active ? (T === DARK ? TINTS_DARK : TINTS)[id === "photo" ? "blue" : "amber"][0] : "currentColor"} />{name}
      </button>
    );
  };

  return (
    <>
      <div className="sub-header">
        <h1 className="sub-title">{t("m.title")}</h1>
        <div className="sub-sub">{t("m.sub")}</div>
      </div>

      {TURNSTILE_SITE_KEY && <div id="cf-turnstile" style={{display:"flex",justifyContent:"center",margin:"0 0 12px"}} />}

      {/* Utility picker only when there's an actual choice — with a single active
          utility a full-width "tab" reads as a button that does nothing. */}
      {UTILS.length > 1 && (
        <div className="util-selector">
          {UTILS.map(ut => (
            <button key={ut.id} className={`utab ${selUtil===ut.id?"active":""}`}
              style={{"--uc":T[ut.id]||T.electric,"--ubg":getColorBg(ut.id, T),"--uborder":T[ut.id+"Border"]||T.electricBorder}}
              onClick={() => setSelUtil(ut.id)}>
              <span className="utab-icon">{UTIL_ICONS[ut.id]}</span>{utilName(ut.id)}
            </button>
          ))}
        </div>
      )}

      <div role="button" tabIndex={0} onClick={() => { if (!meterNo) onRegisterMeter?.([selUtil]); }}
        data-meter-bar style={{margin:"0 14px 12px",display:"flex",alignItems:"center",gap:12,padding:"12px 14px",background:meterNo?T.card:T.gasBg,border:`1px solid ${meterNo?T.border:T.gasBorder}`,borderRadius:10,cursor:meterNo?"default":"pointer"}}>
        <IconTile name={meterNo?"hash":"alert"} tint={meterNo?"teal":"orange"} T={T} />
        <div style={{flex:1,minWidth:0}}>
          <div style={{fontSize:FONT.xs,color:T.textSoft}}>{t("m.registered")}</div>
          <div style={{fontSize:FONT.sm,fontWeight:700,overflowWrap:"anywhere",color:meterNo?T.text:T.gas}}>{meterNo || t("m.tapRegister")}</div>
        </div>
      </div>

      {/* Method switch only once a reader exists — otherwise there's nothing to choose.
          It also appears while the reader view is open, so there's always a way back. */}
      {(showMethodSwitch || method === "type") && (
        <div style={{display:"grid",gridTemplateColumns:"repeat(2, minmax(0, 1fr))",gap:3,padding:3,margin:"0 14px 12px",background:T.bgAlt,borderRadius:8}}>
          {methodBtn("photo", "camera", t("m.method.photo"))}
          {methodBtn("auto", "bolt", t("m.method.auto"))}
        </div>
      )}

      {method === "photo" ? (<>
      {/* Progress strip — at a glance: what's done, what's left, what's next. */}
      {(() => {
        const stepDefs = [
          { n: 1, label: t("m.step.photo"),   done: aiOk },
          { n: 2, label: t("m.step.reading"), done: readingReady },
          { n: 3, label: t("m.step.submit"),  done: false },
        ];
        const activeIdx = !aiOk ? 0 : !readingReady ? 1 : 2;
        return (
          <div style={{display:"flex",alignItems:"center",gap:4,margin:"0 14px 12px"}}>
            {stepDefs.map((s, i) => {
              const active = i === activeIdx;
              const fg = s.done || active ? T.green3 : T.textSoft;
              return (
                <Fragment key={s.n}>
                  <div style={{display:"flex",alignItems:"center",gap:6,flex:"0 0 auto"}}>
                    <div style={{width:22,height:22,borderRadius:"50%",display:"flex",alignItems:"center",justifyContent:"center",fontSize:FONT.xs,fontWeight:800,
                      background: s.done ? T.green3 : active ? T.green5 : "transparent",
                      color: s.done ? (T === DARK ? T.bg : COLOR.white) : fg,
                      border: `1px solid ${s.done || active ? T.green3 : T.border}`}}>
                      {s.done ? <Icon name="check" size={13} sw={3} /> : s.n}
                    </div>
                    <span style={{fontSize:FONT.xs,fontWeight:active||s.done?700:600,color:fg,whiteSpace:"nowrap"}}>{s.label}</span>
                  </div>
                  {i < stepDefs.length - 1 && <div style={{flex:1,height:1,background:T.border,minWidth:8}} />}
                </Fragment>
              );
            })}
          </div>
        );
      })()}

      {/* Which tariff register this photo has to show — said BEFORE the photo is
          taken, where it can still be acted on (the server refuses the other one). */}
      {photoRegister && (
        <div role="note" style={{display:"flex",gap:12,alignItems:"flex-start",margin:"0 14px 12px",padding:"12px 14px",background:T.card,border:`1px solid ${T.border}`,borderRadius:10}}>
          <IconTile name="camera" tint="blue" T={T} />
          <div style={{fontSize:FONT.xs,color:T.text,lineHeight:1.5}}>
            <b>{t("m.register.photo", { reg: photoRegister === 1 ? t("m.register.low") : photoRegister === 2 ? t("m.register.normal") : t("m.register.n", { n: photoRegister }) })}</b>{" "}
            {t("m.register.wait")}
          </div>
        </div>
      )}

      <div id="gul-photo-step">
      <VerifyZone key={verifyKey} utilId={selUtil} reading={reading} prevRead={prevRead} subs={subs} meterNo={meterNo} T={T}
        // Only into an EMPTY field, judged when OCR finishes (functional update), so a
        // number typed during OCR stays. Never with two tariff registers: there
        // `reading` is their sum, and one register off the photo isn't that.
        onOcrReading={(v) => { if (!dualTariff) setReading(prev => (String(prev ?? "").trim() ? prev : String(v))); }}
        onVerified={(res, img, mime) => { setAiOk(true); setPhoto?.(img ? { base64: img, mime, hash: res?.imgHash || null, ocrNums: res?.ocrNums || [], ocrFailed: !!res?.ocrFailed, meterNoConfirmed: res?.meterNoConfirmed ?? null } : null); }}
        onReset={() => { setAiOk(false); setPhoto?.(null); }} />
      </div>

      <div className="form-card" style={{marginTop:14}}>
        {/* A double-tariff meter — the normal case in the Netherlands and Belgium —
            keeps two registers and CYCLES its display, so no photo can ever show
            their sum. Telling people to "enter the total" was therefore asking for a
            number that is nowhere on their meter. They enter each register instead
            and the app adds them up; the photo only has to show one of the two. */}
        {u.id === "electric" && (
          <div style={{ margin: "2px 0 12px" }}>
            {/* Measured far too low for a home: most likely one of two registers
                (rules.js oneRegisterSuspect). Said here, right above the box that
                fixes it. */}
            {!dualTariff && oneRegisterSuspect(OWN_TARGETS.electric) && (
              <div data-one-register style={{ marginBottom: 8, padding: "9px 11px", fontSize: FONT.xs, lineHeight: 1.5, color: T.text, background: "rgba(224,168,0,0.12)", border: `1px solid ${COLOR.gold}`, borderRadius: 6 }}>
                {t("m.oneReg", { avg: nf(Number(OWN_TARGETS.electric.avg), 1), unit: u.unit })}
              </div>
            )}
            <label style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44, cursor: "pointer", fontSize: FONT.sm, fontWeight: 700, color: T.text }}>
              <input type="checkbox" style={{ width: 22, height: 22, flexShrink: 0, accentColor: T.green2 }} checked={!!dualTariff} onChange={e => { setDualTariff(e.target.checked); if (!e.target.checked) { setRegLow(""); setRegNormal(""); setReading(""); } }} />
              {t("m.dual")}
            </label>
            {dualTariff ? (
              <>
                <div className="irow" style={{ marginTop: 8 }}>
                  <div className="igroup">
                    <div className="ilabel">{t("m.dual.reading")} <span className="utag">{t("m.tariff.low")}</span></div>
                    <input className="ifield" type="text" inputMode="decimal" autoComplete="off" placeholder="3852.104"
                      value={regLow} onChange={e => setRegLow(normDecimal(e.target.value))} />
                  </div>
                  <div className="igroup">
                    <div className="ilabel">{t("m.dual.reading")} <span className="utag">{t("m.tariff.high")}</span></div>
                    <input className="ifield" type="text" inputMode="decimal" autoComplete="off" placeholder="3853.410"
                      value={regNormal} onChange={e => setRegNormal(normDecimal(e.target.value))} />
                  </div>
                </div>
                <div style={{ marginTop: 6, fontSize: FONT.xs, color: T.textSoft }}>
                  {t("m.dual.total")}{" "}
                  <b style={{ color: T.text }}>{reading || "—"}</b> {u.unit}
                  <span style={{ display: "block", marginTop: 3, fontSize: FONT.xs, lineHeight: 1.5 }}>
                    {t("m.dual.explain")}
                  </span>

                </div>
              </>
            ) : (
              <div style={{ marginTop: 5, fontSize: FONT.xs, color: T.textSoft, lineHeight: 1.5 }}>
                {t("m.dual.hint")}
              </div>
            )}
          </div>
        )}
        {/* Shown only after a submission was refused specifically because the stored
            starting point covers one tariff register and the reading covers both.
            Not offered speculatively: it moves a baseline, and a baseline moved
            without cause is earnings thrown away. */}
        {fixBasis && (
          <div style={{ marginBottom: 12, padding: "11px 13px", background: T.bgAlt, border: `1px solid ${T.border}`, borderRadius: 8 }}>
            <div style={{ fontSize: FONT.xs, fontWeight: 800, color: T.text, marginBottom: 5 }}>
              {t("m.fix.title")}
            </div>
            <div style={{ fontSize: FONT.xs, color: T.textSoft, lineHeight: 1.6 }}>
              {t("m.fix.text", { sum: `${fixBasis.registers.join(" + ")} = ${+(fixBasis.registers[0] + fixBasis.registers[1]).toFixed(3)}`, unit: u.unit })}
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 9, flexWrap: "wrap" }}>
              <button disabled={fixBusy} onClick={runFixBasis}
                style={{ padding: "9px 12px", fontSize: FONT.xs, fontWeight: 700, color: T === DARK ? T.bg : COLOR.white, background: T.green2, border: "none", borderRadius: 6, cursor: "pointer", opacity: fixBusy ? .6 : 1 }}>
                {fixBusy ? t("m.fix.busy") : t("m.fix.go")}
              </button>
              <button disabled={fixBusy} onClick={() => dismissFixBasis?.()} style={{ background: "none", border: "none", color: T.textSoft, fontSize: FONT.xs, fontWeight: 700, cursor: "pointer" }}>
                {t("m.fix.later")}
              </button>
            </div>
          </div>
        )}

        {knowPrev ? (
          <>
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,marginBottom:12,padding:"8px 12px",background:T.bgAlt,border:`1px solid ${T.border}`,borderRadius:6}}>
              <div style={{fontSize:FONT.xs,color:T.textSoft}}>{t("m.prev")}&nbsp;
                <span style={{fontWeight:700,color:T.text}}>{prevRead || lastKnown} {u.unit}</span>
                <span style={{color:T.textSoft}}>{t("m.prev.from")}</span>
              </div>
              <button onClick={()=>setEditPrev(true)} style={{background:"none",border:"none",color:T.green3,fontSize:FONT.xs,fontWeight:700,cursor:"pointer",padding:"12px 10px",margin:"-12px -10px"}}>{t("m.edit")}</button>
            </div>
            <div className="igroup">
              {/* With two tariff registers this field is their sum, worked out by the app:
                  "Total reading", not a reading to type "above" the last one. */}
              <div className="ilabel">{dualTariff ? t("m.current.total") : t("m.current")} <span className="utag">{u.unit}</span></div>
              <input data-current-reading className="ifield" type="text" inputMode="decimal" autoComplete="off" placeholder={dualTariff ? `${t("m.tariff.low")} + ${t("m.tariff.high")}` : Number.isFinite(parseFloat(prevRead)) ? t("m.above", { n: prevRead }) : u.ph[1]} value={reading} onChange={e=>setReading(normDecimal(e.target.value))} disabled={!!dualTariff} style={{width:"100%",boxSizing:"border-box"}}/>
            </div>
          </>
        ) : (
          <div className="irow">
            <div className="igroup">
              <div className="ilabel">{t("m.prev")} <span className="utag">{u.unit}</span></div>
              <input className="ifield" type="text" inputMode="decimal" autoComplete="off" placeholder={u.ph[0]} value={prevRead} onChange={e=>setPrevRead(normDecimal(e.target.value))}/>
            </div>
            <div className="igroup">
              <div className="ilabel">{dualTariff ? t("m.current.total") : t("m.current.short")} <span className="utag">{u.unit}</span></div>
              <input data-current-reading className="ifield" type="text" inputMode="decimal" autoComplete="off" placeholder={dualTariff ? `${t("m.tariff.low")} + ${t("m.tariff.high")}` : Number.isFinite(parseFloat(prevRead)) ? t("m.above", { n: prevRead }) : u.ph[1]} value={reading} onChange={e=>setReading(normDecimal(e.target.value))} disabled={!!dualTariff}/>
            </div>
          </div>
        )}


        {readingReady && (() => {
          const span  = Math.min(Math.max(Number(days) > 0 ? Number(days) : 1, MIN_SPAN_DAYS), MAX_SPAN_DAYS);
          // The same unrounded target as the reward (rules.js previewSaving).
          const pv = previewSaving(targetPerDay(u.id), span, usage());
          const bench = nf(pv.target, pv.targetDigits);
          const saved = pv.saved;
          const isSaving = SAVING_UTILS.has(u.id);
          // Almost no usage pays nothing (as the server does), so the line must not
          // promise a saving it won't pay.
          const nearZero = isSaving && nearZeroUsage(u.id, usage(), days);
          // Staying frugal counts too (rules.js frugalBonus): part of the amount
          // shown, so it gets its own line, and "no reward" must not stand next to it.
          const bonus = isSaving && !nearZero && !isFirst ? frugalBonus(u.id, usage(), span) : 0;
          const rateText = isSaving
            ? (nearZero
                ? t("m.rate.near")
                : saved > 0
                ? t("m.rate.saved", { saved: nf(saved, pv.savedDigits), unit: u.unit, rate: u.rate, bench })
                : bonus > 0
                ? t("m.rate.noneFrugal", { used: usage(), unit: u.unit, bench })
                : t("m.rate.none", { used: usage(), unit: u.unit, bench }))
            : `${usage()} ${u.unit} produced × ${u.rate} B3TR`;
          // Beyond this the submission cannot be paid under any span, so promising a
          // reward for it is a lie the server will contradict a moment later. The
          // usual cause is a starting point covering one tariff register against a
          // reading covering both — say that here rather than after the photo.
          const ceiling = (USAGE_RANGES[u.id]?.max ?? Infinity) * MAX_SPAN_DAYS;
          const impossible = isSaving && usage() > ceiling;
          return (<>
            {impossible ? (
              <div className="reward-preview" style={{ borderColor: COLOR.gold }}>
                <div>
                  <div className="rp-label">{t("m.impossible.t")}</div>
                  <div className="rp-rate">
                    {t("m.impossible.d", { used: usage(), unit: u.unit, max: ceiling })}
                  </div>
                </div>
              </div>
            ) : (
            <div className="reward-preview">
              <div>
                <div className="rp-label">{t("m.estimate")}</div>
                {/* The same "first reading" as the reward itself (the server's record
                    counts too): a new phone said "first" next to an amount. */}
                {/* Almost no usage: the one line that says so, not also "use less,
                    earn more · no reward — almost no usage" above it (audit, 20 Dec). */}
                {!(nearZero && !isFirst && String(reading).trim() !== "" && String(prevRead).trim() !== "") && (
                <div className="rp-rate">{!isFirst
                  ? t("m.useLess", { rate: rateText })
                  : t("m.firstSets")}</div>)}
                {bonus > 0 && (
                  <div data-frugal className="rp-rate" style={{marginTop:3}}>{t("m.frugal", { bonus: nfTarget(bonus), limit: nfTarget(RULES.frugalKwhPerDay), unit: u.unit })}</div>
                )}
                {rewardFactor < 1 && (
                  <div className="rp-rate" style={{marginTop:3}}>{t("m.shared", { pct: Math.round(rewardFactor * 100) })}</div>
                )}
                {String(reading).trim() !== "" && String(prevRead).trim() !== "" && nearZeroUsage(selUtil, usage(), days) && (
                  <div className="rp-rate" style={{marginTop:3}}>{t("m.nearZero")}</div>
                )}
              </div>
              <div style={{textAlign:"right"}}>
                <div className="rp-val">+{reward()}</div>
                <div className="rp-b3tr">B3TR</div>
              </div>
            </div>
            )}
            {/* Say the quiet part out loud: the target counts per submission, so a
                reading that covers several days is measured against a one-day
                target. Without this the maths looks broken to anyone who doesn't
                submit daily. */}
            {/* How the target works, behind one line: three lines of small print
                under the reward were too much at a glance (audit, 20 December). */}
            {isSaving && (
              <details data-target-how style={{fontSize:FONT.xs,color:T.textSoft,lineHeight:1.5,margin:"-6px 0 12px 2px"}}>
                <summary style={{cursor:"pointer",fontWeight:700,color:T.textMid}}>{t("m.howCalc")}</summary>
                {span > 1
                  ? t("m.target.span", { bench, unit: u.unit, perDay: nfTarget(targetPerDay(u.id)), days: nf(span, span % 1 ? 1 : 0) })
                  : t("m.target.day", { bench, unit: u.unit, max: MAX_SPAN_DAYS })}
                {/* Where the target comes from: the household's own average, or the
                    flat one while its own is still being measured. */}
                {OWN_TARGETS[u.id] && (
                  <div data-own-target style={{marginTop:3}}>
                    {OWN_TARGETS[u.id].personal
                      ? t("m.target.own", { perDay: nfTarget(targetPerDay(u.id)), unit: u.unit })
                      : t("m.target.flat", { perDay: nfTarget(targetPerDay(u.id)), unit: u.unit, left: Math.max(1, Math.ceil((Number(OWN_TARGETS[u.id].minDays) || 7) - (Number(OWN_TARGETS[u.id].measuredDays) || 0))) })}
                  </div>
                )}
              </details>
            )}
          </>);
        })()}

        {!wallet
          ? <button className="sbtn" onClick={() => setShowWallet(true)}>{t("m.btn.connect")}</button>
          : !meterNo
            ? <button className="sbtn" onClick={() => onRegisterMeter?.([selUtil])}>{t("m.btn.register")}</button>
            : !aiOk
              // No photo yet: the photo button sits in the photo step above. A second
              // one here only scrolled up to it and opened nothing (the owner, 20
              // December: "it doesn't work at all"), so during the wait this says how
              // long, and otherwise there is nothing to press here yet.
              ? (waitMs > 0 && !checkPhotoOk(selUtil)
                ? <button className="sbtn" disabled data-wait style={{opacity:.55}}>{t("v.next", { time: fmtCooldown(waitMs) })}</button>
                : null)
              : readingLower
                ? <button className="sbtn" disabled style={{opacity:.55}}>{t("m.btn.lower")}</button>
                : !readingReady
                ? <button className="sbtn" disabled style={{opacity:.55}}>{t("m.btn.enter")}</button>
                : <button className="sbtn" disabled={busy} onClick={handleSubmit}>
                    {busy ? <><span className="spin-sm"/> {busy === "sign" ? t("m.btn.sign") : t("m.btn.busy")}</> : checkPhotoOk(selUtil) ? t("m.btn.check") : t("m.btn.submit")}
                  </button>
        }
      </div>

      {/* Photo tips — collapsed by default so the photo flow stays clean. */}
      <div style={{margin:"14px 14px 0"}}>
        <button type="button" data-tips aria-expanded={tipsOpen} onClick={() => setTipsOpen(o => !o)} style={{display:"flex",width:"100%",alignItems:"center",gap:12,minHeight:56,background:T.card,border:`1px solid ${T.border}`,borderRadius:10,padding:"8px 14px",cursor:"pointer",color:T.text,fontSize:FONT.sm,fontWeight:700,textAlign:"left"}}>
          <IconTile name="bulb" tint="amber" T={T} /><span style={{flex:1}}>{t("m.tips")}</span><Chevron open={tipsOpen} color={T.textSoft} />
        </button>
        {tipsOpen && (
          <ul style={{margin:"8px 2px 0",paddingLeft:20,fontSize:FONT.xs,color:T.textSoft,lineHeight:1.7}}>
            {/* tip6: a dark meter cupboard (the owner, 6 December: a faint display the phone could not read). */}
            {["m.tip1", "m.tip2", "m.tip3", "m.tip4", "m.tip6", "m.tip5"].map((k) => <li key={k}>{t(k)}</li>)}
          </ul>
        )}
      </div>

      {/* Quiet entry point for the minority who want automatic readings — a link, not
          a competing button, so the photo CTA stays the obvious one. */}
      {autoAvailable && !hasReader && (
        <div style={{margin:"12px 14px 0",textAlign:"center"}}>
          <button onClick={() => setMethod("type")} style={{background:"none",border:"none",padding:"6px",cursor:"pointer",fontSize:FONT.xs,fontWeight:700,color:T.textSoft,textDecoration:"underline"}}>
            {t("m.readerLink")}
          </button>
        </div>
      )}
      </>) : (
        <ChunkBoundary T={T}><Suspense fallback={<div role="status" style={{margin:"14px",padding:"18px",textAlign:"center",fontSize:FONT.xs,color:T.textSoft}}>…</div>}>
          <SmartMeterCard wallet={wallet} setReading={setReading} T={T} onAutoSubmit={onMeterAutoSubmit} autoBusy={meterAutoBusy} meterNo={meterNo} onTakePhoto={() => { setMethod("photo"); setTimeout(() => document.getElementById("gul-photo-step")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60); }} />
        </Suspense></ChunkBoundary>
      )}
    </>
  );
}
