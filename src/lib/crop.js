// The frame around the digits on the meter photo (screens/photo.jsx MeterCropper):
// {x, y, w, h} in pixels of the photo as shown, `dd` its size {w, h}.
export function clampBox(b, dd) {
  if (!dd) return b;
  const nb = { ...b };
  nb.w = Math.max(48, Math.min(nb.w, dd.w));
  nb.h = Math.max(28, Math.min(nb.h, dd.h));
  nb.x = Math.max(0, Math.min(nb.x, dd.w - nb.w));
  nb.y = Math.max(0, Math.min(nb.y, dd.h - nb.h));
  return nb;
}

// Arrow keys move the frame, Shift + arrow keys resize it from its bottom right
// corner, as dragging does. Returns the new frame, or null for any other key.
const STEP = 4;
const ARROWS = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] };
export function cropKey(e, box, dd) {
  const by = ARROWS[e.key];
  if (!by || !box || e.ctrlKey || e.metaKey || e.altKey) return null;
  // Growing stops at the photo's edge; clampBox alone would push the frame back.
  const next = e.shiftKey
    ? { ...box, w: Math.min(box.w + by[0], dd.w - box.x), h: Math.min(box.h + by[1], dd.h - box.y) }
    : { ...box, x: box.x + by[0], y: box.y + by[1] };
  return clampBox(next, dd);
}
