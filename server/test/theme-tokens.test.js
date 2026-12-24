// Font sizes and colours come from src/theme.js, so the app keeps six sizes and one
// palette. It had 38 sizes, down to 8 px, and some 90 loose colours.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { COLOR, DARK, FONT, LIGHT, TINTS, TINTS_DARK } from "../../src/theme.js";

const SRC = new URL("../../src/", import.meta.url);
// The crash page works without the rest of the app, so it has its own values.
const FILES = readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith(".jsx") && f !== "main.jsx");
// The device fingerprint draws in fixed colours; changing them changes every phone's.
const lines = (f) => readFileSync(new URL(f, SRC), "utf8").split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => !/x\.fillStyle/.test(l));
const loose = (rx) => FILES.flatMap((f) => lines(f).filter(([, l]) => rx.test(l)).map(([n, l]) => `${f}:${n} ${l.trim().slice(0, 100)}`));

test("the files are found", () => assert.ok(FILES.length >= 12, FILES.join(", ")));

test("no font size outside theme.js, and nothing under 12 px", () => {
  assert.deepEqual(loose(/fontSize(:|=\{?) ?["'`]?\d|fontSize:[^,}]*[?:] ?\d|font-size: ?\d/), []);
  assert.equal(Math.min(...Object.values(FONT)), 12);
});

test("no colour outside theme.js", () => {
  assert.deepEqual(loose(/["'`:,( ]#([0-9a-f]{3}|[0-9a-f]{6})(?![0-9a-z])/i), []);
});

test("every size and colour the app names exists, and light and dark have the same names", () => {
  const known = { COLOR, FONT };
  for (const f of FILES) for (const [n, l] of lines(f)) for (const [, set, name] of l.matchAll(/(?<![\w.])(COLOR|FONT)\.(\w+)/g)) assert.ok(name in known[set], `${f}:${n} ${set}.${name}`);
  assert.deepEqual(Object.keys(DARK).sort(), Object.keys(LIGHT).sort());
  assert.deepEqual(Object.keys(TINTS_DARK).sort(), Object.keys(TINTS).sort());
});
