import { Icon, IconTile } from "./ui.jsx";
import { HIDDEN_FILE_INPUT, IS_MOBILE, OVERLAY_INSET, checkFileMeta, detectScreenshot, hashImage, ocrFullText, photoTooOld, runOCR, uploadablePhoto, useDialog, usedHashes } from "../App.jsx";
import { checkPhotoOk, getCooldownRemaining } from "../lib/cooldown.js";
import { clampBox, cropKey } from "../lib/crop.js";
import { fmtCooldown } from "../lib/format.js";
import { meterNoMatches, pickPlausibleReading } from "../lib/reading.js";
import { checkAnomaly, checkPlausibility, computeSecurityScore, spanDays } from "../lib/rules.js";
import { t } from "../i18n.js";
import { PhoneQr } from "./onboarding.jsx";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { COLOR, FONT } from "../theme.js";

// Full-screen "align the reading" step: the user drags/resizes a box over the
// meter's digits, and only that region is handed to OCR — exactly how purpose-built
// meter apps avoid reading barcodes/serials/nameplate text. On a phone or tablet with
// a keyboard the arrow keys do the same (lib/crop.js), Enter scans. Returns a cropped Blob
// (or null = use the whole photo) to the caller.
export function MeterCropper({ imgUrl, onCancel, onConfirm }) {
  const dlg = useDialog(onCancel, t("v.align"));
  const imgRef = useRef(null);
  const dRef = useRef(null);            // displayed + natural dimensions
  const drag = useRef(null);
  const frame = useRef(null);
  const [d, setD] = useState(null);
  const [box, setBox] = useState(null); // {x,y,w,h} in displayed pixels

  useEffect(() => {
    const move = (e) => {
      const dr = drag.current; if (!dr) return;
      const dx = e.clientX - dr.sx, dy = e.clientY - dr.sy;
      const next = dr.mode === "move"
        ? { ...dr.box, x: dr.box.x + dx, y: dr.box.y + dy }
        : { ...dr.box, w: dr.box.w + dx, h: dr.box.h + dy };
      setBox(clampBox(next, dRef.current));
    };
    const up = () => { drag.current = null; };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  }, []);

  const onImgLoad = () => {
    const im = imgRef.current; if (!im) return;
    const w = im.clientWidth, h = im.clientHeight;
    const dd = { w, h, natW: im.naturalWidth || w, natH: im.naturalHeight || h };
    dRef.current = dd; setD(dd);
    const bw = w * 0.8, bh = Math.min(h * 0.3, h);   // readings are wide & short
    setBox({ x: (w - bw) / 2, y: (h - bh) / 2, w: bw, h: bh });
  };

  // The frame has the focus as soon as it is there, so a keyboard works at once. After
  // a touch the browser draws no focus ring, and the line about the keys stays away.
  const shown = !!box;
  useEffect(() => { if (shown) frame.current?.focus({ preventScroll: true }); }, [shown]);

  const onDown = (mode) => (e) => {
    e.preventDefault(); e.stopPropagation();
    drag.current = { mode, sx: e.clientX, sy: e.clientY, box };
  };

  const scan = () => {
    if (!box || !d) { onConfirm(null); return; }
    try {
      const sx = d.natW / d.w, sy = d.natH / d.h;
      const cw = Math.max(1, Math.round(box.w * sx)), ch = Math.max(1, Math.round(box.h * sy));
      const canvas = document.createElement("canvas");
      canvas.width = cw; canvas.height = ch;
      canvas.getContext("2d").drawImage(imgRef.current, box.x * sx, box.y * sy, cw, ch, 0, 0, cw, ch);
      canvas.toBlob((blob) => onConfirm(blob || null), "image/jpeg", 0.95);
    } catch { onConfirm(null); }
  };

  const onKey = (e) => {
    if (e.key === "Enter") { e.preventDefault(); scan(); return; }
    const next = cropKey(e, box, d);
    if (next) { e.preventDefault(); setBox(next); }
  };

  const btn = { flex: 1, padding: "13px", borderRadius: 6, fontSize: FONT.xs, fontWeight: 800, cursor: "pointer" };
  // The frame's shadow darkens the photo around it; the texts and buttons lie above it,
  // or they look switched off.
  const above = { position: "relative", zIndex: 1 };
  // Rendered on document.body: inside the screen's own stacking context (.z1) the
  // bottom nav was drawn over it, covering "Retake" on short phones. Solid, so the
  // form behind doesn't show through.
  return createPortal(
    <div {...dlg} style={{position:"fixed",inset:OVERLAY_INSET,background:COLOR.cameraBg,zIndex:360,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:16}}>
      <div style={{...above,color:COLOR.white,fontSize:FONT.sm,fontWeight:800,marginBottom:4,textAlign:"center"}}>{t("v.align")}</div>
      <div style={{...above,color:"rgba(255,255,255,0.7)",fontSize:FONT.xs,marginBottom:14,textAlign:"center"}}>
        {t("v.align.long")}
        <div id="crop-keys">{t("v.crop.keys")}</div>
      </div>
      <div style={{position:"relative",maxWidth:"100%",maxHeight:"60vh",touchAction:"none"}}>
        <img ref={imgRef} src={imgUrl} onLoad={onImgLoad} alt="" draggable={false}
          style={{display:"block",maxWidth:"100%",maxHeight:"60vh",userSelect:"none",pointerEvents:"none",borderRadius:6}} />
        {box && (
          <div ref={frame} className="crop-frame" tabIndex={0} role="group" aria-label={t("v.crop.frame")} aria-describedby="crop-keys" onKeyDown={onKey} onPointerDown={onDown("move")}
            style={{position:"absolute",left:box.x,top:box.y,width:box.w,height:box.h,border:`2px solid ${COLOR.leaf}`,boxShadow:"0 0 0 9999px rgba(0,0,0,0.5)",borderRadius:6,cursor:"move",touchAction:"none"}}>
            <div onPointerDown={onDown("resize")}
              style={{position:"absolute",right:-13,bottom:-13,width:28,height:28,borderRadius:"50%",background:COLOR.leaf,border:`2px solid ${COLOR.white}`,cursor:"nwse-resize",touchAction:"none"}} />
          </div>
        )}
      </div>
      <div style={{...above,display:"flex",gap:10,marginTop:20,width:"100%",maxWidth:340}}>
        <button onClick={()=>onConfirm(null)} style={{...btn,border:"1px solid rgba(255,255,255,0.3)",background:"transparent",color:COLOR.white}}>{t("v.whole")}</button>
        <button onClick={scan} style={{...btn,flex:2,border:"none",background:COLOR.leafDeep,color:COLOR.white}}>{t("v.scan")}</button>
      </div>
      <button onClick={onCancel} style={{...above,marginTop:12,minHeight:44,padding:"0 16px",background:"transparent",border:"none",color:"rgba(255,255,255,0.7)",fontSize:FONT.xs,fontWeight:700,letterSpacing:0,cursor:"pointer"}}>{t("v.retake")}</button>
    </div>,
    document.body,
  );
}

export function VerifyZone({ utilId, onVerified, onReset, onOcrReading, reading, prevRead, subs, meterNo, T }) {
  const [phase, setPhase] = useState("idle");
  const [result, setResult] = useState(null);
  const [aiStep, setAiStep] = useState(0);
  const [photoUrl, setPhotoUrl] = useState(null);
  const fileInputRef = useRef(null);
  const origFileRef = useRef(null);
  const cooldownMs = getCooldownRemaining(utilId);
  // Re-render while the cooldown runs: the countdown only moved when something else
  // re-rendered, and the photo box could stay locked after the cooldown had ended.
  const [, setCdTick] = useState(0);
  const coolingDown = cooldownMs > 0;
  // The wait is on, but a check photo can be taken (SERVER_CHECK_PHOTO).
  const checkOnly = checkPhotoOk(utilId);
  useEffect(() => {
    if (!coolingDown) return undefined;
    const id = setInterval(() => setCdTick((x) => x + 1), Math.min(30000, Math.max(1000, cooldownMs + 500)));
    return () => clearInterval(id);
  }, [coolingDown, cooldownMs]);

  // Release the preview object URL when it changes or the component unmounts.
  useEffect(() => () => { if (photoUrl) URL.revokeObjectURL(photoUrl); }, [photoUrl]);
  // Leaving this zone (another tab, the eco card, the reader view) throws its photo
  // away, so the verified state that enables Submit has to go with it — otherwise
  // the zone says "Tap to photograph" while Submit is still enabled.
  const onResetRef = useRef(onReset);
  onResetRef.current = onReset;
  // Verification takes seconds (OCR, the server call). Each run gets a number; a
  // reset or unmount moves it on, so a run that finishes for a zone that is gone
  // (another tab, another meter) or was reset doesn't mark a photo as verified.
  const runIdRef = useRef(0);
  useEffect(() => () => { runIdRef.current++; onResetRef.current?.(); }, []);
  // The parent's latest callbacks, not the ones from when the run started: the
  // OCR autofill has to see what was typed (or switched on) in the meantime.
  const onOcrReadingRef = useRef(onOcrReading);
  onOcrReadingRef.current = onOcrReading;
  const onVerifiedRef = useRef(onVerified);
  onVerifiedRef.current = onVerified;

  const runVerify = async (file, ocrSource) => {
    const runId = ++runIdRef.current;
    const stale = () => runIdRef.current !== runId;
    setPhase("verifying"); setAiStep(0);
    let mime, base64;
    try {
      const upload = await uploadablePhoto(file);
      mime = upload.type;
      // Reject on read errors too — without onerror a failed read leaves the promise
      // unsettled and the UI stuck on "verifying" with no way out but a reload.
      base64 = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(r.result.split(",")[1]);
        r.onerror = () => rej(r.error || new Error("could not read the photo"));
        r.readAsDataURL(upload);
      });
    } catch {
      if (stale()) return;
      setResult({ summary: t("v.unreadable") });
      setPhase("error");
      return;
    }
    const fraudFlags = [];
    let   fraudReason = null;

    setAiStep(0);
    const imgHash = await hashImage(base64);
    // Only a genuine REUSED photo hard-blocks. A null hash (crypto.subtle missing
    // on some Android webviews) no longer fails closed — the server hashes every
    // upload and is the authoritative dedupe, so we don't block a real photo just
    // because the browser couldn't compute its hash.
    const isDuplicate = !!imgHash && usedHashes.has(imgHash);
    const hashOk = !isDuplicate;
    if (isDuplicate) {
      fraudFlags.push("duplicate_photo");
      fraudReason = t("v.duplicate");
    }

    setAiStep(1);
    const fileMeta = checkFileMeta(file);
    if (!fileMeta.ok) fraudFlags.push(...fileMeta.flags);

    setAiStep(2);
    const ssCheck = await detectScreenshot(base64, mime);
    if (ssCheck.isScreenshot) { fraudFlags.push("screenshot_detected"); fraudReason = fraudReason || t("v.screenshot"); }

    setAiStep(3);
    // OCR runs on the cropped region (if the user boxed the reading) so it ignores
    // barcodes/serials/nameplate text; all fraud checks above use the full photo.
    const ocrResult = await runOCR(ocrSource || file, reading, utilId);
    if (stale()) return;
    // Pre-fill Current from the photo — but only with a number that makes sense
    // against your previous reading (a real new reading sits just above it). This
    // rejects barcodes/serials/"0" the OCR picks off the nameplate; if nothing is
    // convincing the field stays empty rather than filled with a wrong number.
    const guess = pickPlausibleReading(ocrResult.ocrNums || [], { utilId, prevRead, preferred: ocrResult.ocrBest });
    // Only auto-fill when we're reasonably sure: either it lines up with your
    // previous reading (anchored), or the OCR read it with decent confidence.
    // Otherwise leave Current blank — better to type it than to fight a wrong guess.
    const hasAnchor = Number.isFinite(parseFloat(prevRead));
    const autoFilled = guess != null && (hasAnchor || (ocrResult.ocrConfidence || 0) >= 60);
    if (autoFilled) onOcrReadingRef.current?.(String(guess));
    if (!ocrResult.matched && !ocrResult.ocrFailed) {
      fraudFlags.push("ocr_mismatch");
      fraudReason = fraudReason || ocrResult.reason;
    }

    // Is the registered meter number on the FULL photo? It has to be: the server
    // refuses a photo without it (METER_NO_CHECK). Not found here only warns, before
    // anything is sent: the phone reads small print worse than the server does. null
    // when there's no number to check.
    let meterNoConfirmed = null;
    if (meterNo) meterNoConfirmed = meterNoMatches(meterNo, await ocrFullText(file));
    if (stale()) return;

    // Plausibility/anomaly run on CONSUMPTION (current − previous), not the
    // absolute meter value, otherwise a normal reading like 3847 always trips.
    // The reading as it stands now: in the usual order (photo first) the field was
    // still empty when this check started, and only the photo's own number filled it.
    const r = parseFloat(String(reading ?? "").trim() || (autoFilled ? String(guess) : "")), p = parseFloat(prevRead);
    const usageVal   = (Number.isFinite(r) && Number.isFinite(p) && r >= p) ? +(r - p).toFixed(2) : null;
    const plausCheck = usageVal != null ? checkPlausibility(utilId, usageVal) : { ok:true };
    const lastOfUtil = subs.filter(s => s.type === utilId && s.submittedAt).reduce((m, s) => Math.max(m, s.submittedAt), 0);
    const anomCheck  = usageVal != null ? checkAnomaly(utilId, usageVal, subs, lastOfUtil ? spanDays(Date.now() - lastOfUtil) : 1) : { ok:true, anomaly:false };
    if (!plausCheck.ok) { fraudFlags.push("implausible_reading"); fraudReason = fraudReason || plausCheck.reason; }
    if (anomCheck.anomaly) { fraudFlags.push("anomaly"); fraudReason = fraudReason || anomCheck.reason; }

    setAiStep(4);

    const score = computeSecurityScore({
      ocrMatched:    ocrResult.matched,
      ocrFailed:     ocrResult.ocrFailed,
      ocrConfidence: ocrResult.ocrConfidence || 0,
      plausible:     plausCheck.ok,
      anomaly:       anomCheck.anomaly,
      hashOk,
      fileOk:        fileMeta.ok,
      screenshotOk:  !ssCheck.isScreenshot,
    });

    // Not remembered here: a photo counts as used once the server took it (or it is
    // queued offline). Remembered at this check, a send that never arrived ("Failed to
    // fetch") left the same photo refused as a duplicate on the next try.

    // The client check is a UX pre-filter, not the gate — the server re-verifies
    // every photo (real image + authoritative hash dedupe) before paying out. So
    // only a genuine REUSED photo blocks here. Other heuristics (old-file age,
    // screenshot guess, OCR mismatch, anomaly) false-positive on real phone photos,
    // so they no longer stop the submission — they ride along as soft review flags.
    const blocked  = isDuplicate;
    const verified = !blocked;
    const softFlags = fraudFlags.filter(f => f !== "duplicate_photo");
    const meterNote = meterNoConfirmed === true ? t("v.meterOk")
      : meterNoConfirmed === false ? t("v.meterTip", { n: meterNo })
      : "";
    const summary  = blocked
      ? (fraudReason || t("v.retakeGeneric"))
      : `${t("v.accepted", { n: meterNo ? ` #${meterNo}` : "" })}${softFlags.length ? "" : ` ${ocrResult.ocrNums?.length ? t("v.read", { nums: ocrResult.ocrNums.slice(0,2).join(", ") }) : t("v.readingOk")}`}${meterNote}`;

    const finalResult = { verified, imgHash: hashOk ? imgHash : null, fraudFlags, fraudReason, summary, ocrNums: ocrResult.ocrNums, ocrFailed: !!ocrResult.ocrFailed, meterNoConfirmed, secScore: score, anomCheck, usageVal };
    setResult(finalResult);
    setPhase(verified ? "verified" : "error");
    if (verified) onVerifiedRef.current?.(finalResult, base64, mime);
  };

  const handleFile = (e) => {
    const file = e.target.files[0]; if (!file) return;
    e.target.value = "";
    // Freshness gate: a camera capture is seconds old. A file that is verifiably
    // older was picked from the gallery or downloaded (where AI-generated images
    // come from) — reject it and ask for a live shot.
    if (photoTooOld(file)) {
      setResult({ summary: t("v.old") });
      setPhase("error");
      return;
    }
    origFileRef.current = file;
    setPhotoUrl(URL.createObjectURL(file));   // show a preview of what was captured
    setPhase("crop");                          // let the user box the reading first
  };

  const reset = () => { runIdRef.current++; setPhase("idle"); setResult(null); setPhotoUrl(null); origFileRef.current = null; onReset(); };

  // Desktop has no phone camera — and a file picker invites downloaded or
  // AI-generated images. Block capture entirely outside a mobile browser.
  // It used to stop there: a dead end on a computer, with nothing to take the user
  // to their phone. A QR code of this page does.
  if (phase === "idle" && !IS_MOBILE) return (
    <div className="verify-zone" style={{cursor:"default"}}>
      <div className="vz-idle">
        <PhoneQr T={T} />
        <div className="vz-title">{t("v.phone.t")}</div>
        <div className="vz-sub">{t("v.phone.d")}</div>
      </div>
    </div>
  );

  if (phase === "idle") {
    const body = (
      <div className="vz-idle">
        <IconTile name={cooldownMs > 0 && !checkOnly ? "clock" : "camera"} tint={cooldownMs > 0 && !checkOnly ? "grey" : "blue"} T={T} size={48} />
        <div className="vz-title">{checkOnly ? t("v.check.t") : t("v.title")}</div>
        {meterNo && <div className="vz-meter">{t("v.meter", { n: meterNo })}</div>}
        <div className="vz-sub" {...(checkOnly ? { "data-check-photo": "" } : {})}>{checkOnly ? t("v.check.d") : cooldownMs > 0 ? t("v.next", { time: fmtCooldown(cooldownMs) }) : t("v.tap")}</div>
      </div>
    );
    // During the cooldown there is nothing to open, so this is a plain box that says
    // so — rather than a control that looks tappable and then does nothing at all.
    if (cooldownMs > 0 && !checkOnly) return <div className="verify-zone" style={{cursor:"default"}}>{body}</div>;
    return (
      <>
        <label className="verify-zone" htmlFor="gul-meter-photo" style={{display:"block"}}>
          {body}
          <input id="gul-meter-photo" type="file" ref={fileInputRef} onChange={handleFile}
            accept="image/*" capture="environment" style={HIDDEN_FILE_INPUT} />
        </label>
        {/* The photo button (the owner, 20 December: the big "Take the meter photo"
            button lower down only scrolled up here and opened nothing; this one,
            once a small "camera doesn't open?" link, is the one that works). Camera
            only (the owner, 21 December: no way to upload a file): `capture` asks
            the phone for its back camera rather than a choice of files. The
            freshness gate above still refuses a photo older than a few minutes,
            for a browser that offers files all the same. */}
        <label data-photo-pick htmlFor="gul-meter-photo-pick" className="sbtn" role="button" style={{display:"flex",alignItems:"center",justifyContent:"center",gap:8,textAlign:"center",width:"auto",margin:"0 14px 12px",minHeight:48,boxSizing:"border-box"}}>
          <Icon name="camera" size={18} />{t("m.btn.photo")}
          <input id="gul-meter-photo-pick" type="file" onChange={handleFile} accept="image/*" capture="environment" style={HIDDEN_FILE_INPUT} />
        </label>
      </>
    );
  }

  if (phase === "crop" && photoUrl) return (
    <>
      <div className="verify-zone">
        <div className="vz-idle">
          <IconTile name="crop" tint="blue" T={T} size={48} />
          <div className="vz-title">{t("v.align")}</div>
          <div className="vz-sub">{t("v.align.short")}</div>
        </div>
      </div>
      <MeterCropper imgUrl={photoUrl} onCancel={reset} onConfirm={(cropBlob) => runVerify(origFileRef.current, cropBlob)} />
    </>
  );

  if (phase === "verifying") return (
    <div className="verify-zone">
      <div className="vz-verifying">
        {photoUrl && <img className="vz-photo sm" src={photoUrl} alt={t("v.captured")} />}
        <div className="ai-ring"/>
        <div className="ai-steps">
          {t("v.steps").split("|").map((s, i) => (
            <div key={i} className={`ai-step ${i < aiStep ? 'done' : i === aiStep ? 'active' : ''}`}>
              <span className="ai-step-icon">{i < aiStep ? <Icon name="check" size={12} sw={3} /> : i === aiStep ? '●' : '○'}</span>
              {s}
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  if (phase === "error" && result) return (
    <div className="verify-zone error">
      <div className="vz-result">
        {photoUrl && <img className="vz-photo" src={photoUrl} alt={t("v.captured")} />}
        <div style={{fontSize:FONT.xs,fontWeight:700,color:T.gas,marginBottom:8}}>{t("v.failed")}</div>
        <div style={{fontSize:FONT.xs,color:T.textMid,marginBottom:12}}>{result.summary}</div>
        <div role="button" tabIndex={0} className="vr-retry" onClick={reset}>{t("v.tryAgain")}</div>
      </div>
    </div>
  );

  if (phase === "verified" && result) return (
    <div className="verify-zone verified">
      <div className="vz-result">
        {photoUrl && <img className="vz-photo" src={photoUrl} alt={t("v.captured")} />}
        <div className="vr-header">
          <div className="vr-badge">{t("v.ok")}</div>
          {/* No "Score: 80" here: on an honest photo the number meant nothing to anyone. */}
        </div>
        <div className="vr-summary">{result.summary}</div>
        {result.anomCheck?.anomaly && (
          <div style={{marginTop:12,padding:10,background:T.electricBg,border:`1px solid ${T.electricBorder}`,borderRadius:6}}>
            <div style={{fontSize:FONT.xs,fontWeight:700,color:T.electric}}>{t("v.high.t")}</div>
            <div style={{fontSize:FONT.xs,color:T.textMid,marginTop:4}}>{result.anomCheck.avg ? t("v.high.pct", { pct: Math.round((result.usageVal/result.anomCheck.avg - 1)*100) }) : t("v.high.any")}</div>
            <div style={{fontSize:FONT.xs,color:T.electric,marginTop:4,fontWeight:600}}>{t("v.high.ok")}</div>
          </div>
        )}
        <div role="button" tabIndex={0} className="vr-retry tap44" onClick={reset} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); reset(); } }}>{t("v.retakePhoto")}</div>
      </div>
    </div>
  );

  return null;
}
