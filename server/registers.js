import { store } from "./store.js";

// ── Tariff registers, one by one ─────────────────────────────────────────────
// A photo shows one register of a double-tariff meter; the other rests on the
// submitter's word. Typing the true register plus an invented one, and
// photographing the true one, passed every other check. Two rules close that:
//  1. each register only counts up, against the values last paid on;
//  2. the register seen longest ago has to be on the next photo — so an invented
//     value must be photographed sooner or later, and it can't be.
// rc: the server OCR result (registersShown / totalShown), or null when the photo
// wasn't read. Returns the refusal, or the "due" warning and the updated seen-times.
export function checkRegisters({ utility, meterNo, registers, rc, newCount = false }) {
  const stored = store.getMeterRegs(utility, String(meterNo).trim().toLowerCase());
  // fix-basis may change the count: then the old registers don't apply at all.
  const prev = newCount && stored && stored.regs.length !== registers.length ? null : stored;
  // The number of registers is a property of the meter. Changing it reset the
  // seen-times and skipped rule 1, so [true, invented] could be followed by
  // [true, invented, x] and back, each paid. A real change goes through
  // "Use this reading as my starting point" (/meter/fix-basis) or an admin.
  if (prev && prev.regs.length !== registers.length) {
    return { error: `this meter was paid with ${prev.regs.length} tariff registers, not ${registers.length} — fill in ${prev.regs.length} registers. If your meter really changed, use "Use this reading as my starting point" in the app, or ask an admin.` };
  }
  const same = !!prev;
  if (same) {
    // Lower by less than half of the last value's last digit is the same value
    // written more exactly (151.85 then 151.848, the owner on 6 December), not a
    // register running backwards.
    const decimals = (n) => (String(n).split(".")[1] || "").length;
    const slack = (p) => Math.max(0.001, 0.5 * 10 ** -decimals(p) + 1e-9);
    const down = registers.findIndex((x, i) => x < prev.regs[i] - slack(prev.regs[i]));
    if (down >= 0) {
      return { error: `tariff register ${down + 1} went down (${prev.regs[down]} → ${registers[down]}) — a meter register only counts up. Check that each register is in its own box, in the same order as last time.` };
    }
  }
  const seen = same ? [...prev.seen] : registers.map(() => 0);
  const shown = rc?.ok ? (rc.registersShown || []) : [];
  const due = seen.indexOf(Math.min(...seen));
  let wrong = null;
  // The sum on the photo vouches for every part at once; otherwise the photo must
  // show the overdue register, unless it is only as overdue as the one it shows.
  if (rc?.ok && !rc.totalShown && !shown.includes(due) && shown.every((i) => seen[i] > seen[due])) {
    wrong = { photoRegister: due + 1, message: `this time photograph tariff register ${due + 1} — it is the one that has been off your photos longest. The meter's display switches between its registers; wait for it to show.` };
  }
  const now = Date.now();
  if (rc?.ok && rc.totalShown) seen.fill(now);
  else for (const i of shown) seen[i] = now;
  return { wrong, seen };
}
// Which register the next photo of this meter must show (1-based), or null.
export function dueRegister(utility, meterNo) {
  const p = store.getMeterRegs(utility, meterNo);
  if (!p || p.regs.length < 2) return null;
  const due = p.seen.indexOf(Math.min(...p.seen));
  return p.seen.some((t, i) => t > p.seen[due] && i !== due) ? due + 1 : null;
}
