// ── Photos for the admin, with the read session ─────────────────────────────
// The owner, 3 December: "I want to see photos as admin, certainly when wallets are
// flagged". Viewing a photo is reading, so the admin session (sign once) does it;
// /admin/photos lists one wallet's archived photos with the reason of an open flag
// on each, and /admin/flags says which flags have a photo.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { startServer, photo, stateWithBaseline, adminSigner, WALLET, OTHER } from "./helpers.mjs";

function upstash(initial) {
  const kv = new Map(Object.entries(initial));
  const srv = createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      const args = JSON.parse(b || "[]");
      const [cmd] = args;
      let result = null;
      if (cmd === "GET") result = kv.get(args[1]) ?? null;
      else if (cmd === "MGET") result = args.slice(1).map((k) => kv.get(k) ?? null);
      else if (cmd === "SET") {
        if (args.includes("NX") && kv.has(args[1])) result = null;
        else { kv.set(args[1], args[2]); result = "OK"; }
      } else if (cmd === "DEL") { result = kv.delete(args[1]) ? 1 : 0; }
      else if (cmd === "EVAL") {
        const [, , , key, vkey, expected, blob] = args;
        if ((kv.get(vkey) || "0") === expected) {
          kv.set(key, blob);
          const v = String(Number(kv.get(vkey) || "0") + 1);
          kv.set(vkey, v); result = Number(v);
        } else result = 0;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ result }));
    });
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({ srv, kv, url: `http://127.0.0.1:${srv.address().port}` })));
}

const submit = (srv, tag, reading) => srv.post("/reward", {
  utility: "electric", meterNo: "E1000", address: WALLET, reading, prevRead: 1000, photo: photo(tag), photoMime: "image/jpeg",
  // A flag on the payout, as the app sends when its own checks were unsure.
  clientFlagged: true, flagReason: "the app could not read the reading",
});

describe("admin photos with the session", () => {
  let srv, up, admin, session, txid;
  before(async () => {
    admin = await adminSigner();
    up = await upstash({ "p:photos": JSON.stringify(stateWithBaseline()) });
    srv = await startServer({
      state: stateWithBaseline(),
      env: { UPSTASH_REDIS_REST_URL: up.url, UPSTASH_REDIS_REST_TOKEN: "t", STATE_KEY: "p:photos", ADMIN_WALLETS: admin.address.toLowerCase(), COOLDOWN_MS: "0" },
    });
    session = (await admin.call(srv, "/admin/session", {})).body.session;
  });
  after(async () => { await srv.stop(); up.srv.close(); });

  test("a flagged photo submission: its flag says it has a photo", async () => {
    const r = await submit(srv, "flagged-photo", 1005);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    txid = r.body.txid;
    for (let i = 0; i < 50 && ![...up.kv.keys()].some((k) => k.startsWith("photo:")); i++) await new Promise((res) => setTimeout(res, 100));
    const flags = (await srv.post("/admin/flags", { address: admin.address, session })).body.flags;
    const f = flags.find((x) => x.txid === txid);
    assert.ok(f, "the payout is flagged");
    assert.equal(f.hasPhoto, true);
  });

  test("the photo opens with the session, no signature", async () => {
    const p = await srv.post("/admin/photo", { address: admin.address, session, txid });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(p.body.found, true);
    assert.match(p.body.dataUrl, /^data:image\/(jpeg|webp|png);base64,/);
  });

  test("the wallet's photos, newest first, the flagged one with its reason", async () => {
    const r = await submit(srv, "second-photo", 1009);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // Archiving runs after the answer: wait for the second photo to be on record.
    let list;
    for (let i = 0; i < 50; i++) {
      list = await srv.post("/admin/photos", { address: admin.address, session, targetWallet: WALLET });
      if (list.body.photos?.length >= 2) break;
      await new Promise((res) => setTimeout(res, 100));
    }
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.equal(list.body.enabled, true);
    assert.equal(list.body.photos.length, 2);
    // The second reading saved nothing so soon after the first: recorded, no payout,
    // its photo kept under a record id of its own. It is the newest.
    assert.notEqual(list.body.photos[0].id, txid.toLowerCase(), "newest first");
    assert.ok(list.body.photos[0].at >= list.body.photos[1].at);
    const flagged = list.body.photos.find((p) => p.id === txid.toLowerCase());
    assert.match(flagged.flag || "", /could not read the reading/);
    // Another wallet has none.
    assert.deepEqual((await srv.post("/admin/photos", { address: admin.address, session, targetWallet: OTHER })).body.photos, []);
  });

  test("a resolved flag no longer marks the photo", async () => {
    await admin.call(srv, "/admin/flags/resolve", { txids: [r2(txid)] });
    const list = (await srv.post("/admin/photos", { address: admin.address, session, targetWallet: WALLET })).body.photos;
    assert.equal(list.find((p) => p.id === txid.toLowerCase()).flag, null);
  });

  test("without a session or signature, nothing", async () => {
    assert.equal((await srv.post("/admin/photo", { address: admin.address, txid })).status, 401);
    assert.equal((await srv.post("/admin/photos", { address: admin.address, targetWallet: WALLET })).status, 401);
    assert.notEqual((await srv.post("/admin/photos", { address: WALLET, session, targetWallet: WALLET })).status, 200, "the session is the admin's only");
  });
});
const r2 = (id) => String(id).toLowerCase();
