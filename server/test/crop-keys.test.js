// The frame around the digits on the meter photo, by keyboard (src/lib/crop.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { clampBox, cropKey } from "../../src/lib/crop.js";

const PHOTO = { w: 300, h: 200 };
const BOX = { x: 100, y: 80, w: 100, h: 40 };
const press = (key, box = BOX, more = {}) => cropKey({ key, ...more }, box, PHOTO);
const SHIFT = { shiftKey: true };

test("the arrow keys move the frame and keep its size", () => {
  assert.deepEqual(press("ArrowLeft"), { ...BOX, x: 96 });
  assert.deepEqual(press("ArrowRight"), { ...BOX, x: 104 });
  assert.deepEqual(press("ArrowUp"), { ...BOX, y: 76 });
  assert.deepEqual(press("ArrowDown"), { ...BOX, y: 84 });
});

test("with Shift they resize it, its top left corner stays", () => {
  assert.deepEqual(press("ArrowRight", BOX, SHIFT), { ...BOX, w: 104 });
  assert.deepEqual(press("ArrowLeft", BOX, SHIFT), { ...BOX, w: 96 });
  assert.deepEqual(press("ArrowDown", BOX, SHIFT), { ...BOX, h: 44 });
  assert.deepEqual(press("ArrowUp", BOX, SHIFT), { ...BOX, h: 36 });
});

test("it stays on the photo, and never gets too small to see", () => {
  assert.deepEqual(press("ArrowLeft", { ...BOX, x: 1 }), { ...BOX, x: 0 });
  assert.deepEqual(press("ArrowDown", { ...BOX, y: 159 }), { ...BOX, y: 160 });
  // At the edge, growing stops; the frame doesn't move back to make room.
  const edge = { x: 200, y: 160, w: 100, h: 40 };
  assert.deepEqual(press("ArrowRight", edge, SHIFT), edge);
  assert.deepEqual(press("ArrowDown", edge, SHIFT), edge);
  assert.equal(press("ArrowLeft", { ...BOX, w: 49 }, SHIFT).w, 48);
  assert.equal(press("ArrowUp", { ...BOX, h: 29 }, SHIFT).h, 28);
});

test("other keys, and shortcuts with the arrows, are left alone", () => {
  for (const k of ["Tab", "Escape", "a", " "]) assert.equal(press(k), null, k);
  for (const m of ["ctrlKey", "metaKey", "altKey"]) assert.equal(press("ArrowLeft", BOX, { [m]: true }), null, m);
  assert.equal(cropKey({ key: "ArrowLeft" }, null, PHOTO), null);
  assert.equal(clampBox(BOX, null), BOX);
});
