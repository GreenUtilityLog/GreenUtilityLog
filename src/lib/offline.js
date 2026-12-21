import { IDB_NAME } from "../network.js";

// One connection for the whole session: every read and write used to open its own
// and never closed it. Dropped when the browser closes it or another tab upgrades
// the database, so the next call opens a fresh one.
export let dbPromise = null;

export function initDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("submissions")) db.createObjectStore("submissions", { keyPath: "id" });
    };
  });
  return dbPromise;
}

// Queued photos are a few hundred KB each and used to stay on the phone for good:
// sent ones, refused ones and ones too old to be paid. The server takes a photo
// up to 7 days old (PHOTO_MAX_AGE_DAYS), so anything older can never pay. Kept:
// what is still waiting and can still be paid.
export const OFFLINE_KEEP_MS = 14 * 86400000;

export async function pruneOfflineQueue() {
  const db = await initDB();
  return new Promise((resolve) => {
    const tx = db.transaction("submissions", "readwrite");
    const req = tx.objectStore("submissions").openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      const v = c.value || {};
      if (v.synced || v.failed || !v.photo || Date.now() - (Number(v.id) || 0) > OFFLINE_KEEP_MS) c.delete();
      c.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

export async function saveOfflineSubmission(data) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("submissions", "readwrite");
    const store = tx.objectStore("submissions");
    const req = store.add({ ...data, id: Date.now(), synced: false });
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}

// Submissions captured while offline, still waiting to be broadcast. Skips synced
// ones, ones the server refused for good, and ones in flight. An in-flight flag
// only holds for as long as a payout call can take: a WebView killed mid-request
// never clears it, and without an expiry that item was stuck forever. Retrying an
// expired one is safe — the server's photo-hash dedupe never pays a photo twice.
export async function getUnsyncedSubmissions() {
  await pruneOfflineQueue().catch(() => {});
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction("submissions", "readonly").objectStore("submissions").getAll();
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve((req.result || []).filter(s => !s.synced && !s.failed
      && !(s.retryAfter && Date.now() < s.retryAfter)
      && (!s.broadcasting || !s.broadcastAt || Date.now() - s.broadcastAt > PAYOUT_MS + 60000)));
  });
}

// The earliest time a queued item that was told "not yet" may be tried again (null
// when none is waiting): the sync runs again then, rather than only on the next
// reconnect or wallet change.
export async function nextRetryAt(wallet) {
  const db = await initDB();
  return new Promise((resolve) => {
    const req = db.transaction("submissions", "readonly").objectStore("submissions").getAll();
    req.onerror = () => resolve(null);
    req.onsuccess = () => {
      const w = String(wallet || "").toLowerCase();
      const times = (req.result || []).filter((s) => !s.synced && !s.failed && s.retryAfter > Date.now()
        && (!s.wallet || s.wallet.toLowerCase() === w)).map((s) => s.retryAfter);
      resolve(times.length ? Math.min(...times) : null);
    };
  });
}

// Read-modify-write one queued submission.
export async function updateOfflineSubmission(id, patch) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const store = db.transaction("submissions", "readwrite").objectStore("submissions");
    const get = store.get(id);
    get.onerror = () => reject(get.error);
    get.onsuccess = () => {
      const v = get.result;
      if (v) store.put({ ...v, ...patch });
      resolve();
    };
  });
}

// Flag a queued submission as in-flight right before the /reward call, so a sync
// that runs again meanwhile doesn't send it twice. Timestamped: see above.
export function markBroadcasting(id, flag) {
  return updateOfflineSubmission(id, { broadcasting: !!flag, broadcastAt: flag ? Date.now() : 0 });
}

// The server refused this item for good (a 4xx: cooldown, duplicate photo, lower
// reading…). Retrying would ask for a signature on every reconnect, forever.
export function markFailed(id, reason) {
  return updateOfflineSubmission(id, { failed: true, failReason: String(reason || ""), broadcasting: false, broadcastAt: 0 });
}

// "Not yet" rather than "no": a cooldown that hasn't run out, or a wallet still
// waiting for its access pass. Kept, and left alone until `ms` from now, so it
// doesn't ask for a signature on every reconnect meanwhile.
export function markLater(id, ms, reason) {
  return updateOfflineSubmission(id, { retryAfter: Date.now() + ms, failReason: String(reason || ""), broadcasting: false, broadcastAt: 0 });
}

// A queued submission that went through is removed: nothing reads it again, and
// keeping it kept its photo on the phone.
export async function markSynced(id) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction("submissions", "readwrite").objectStore("submissions").delete(id);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve();
  });
}

// Every call to our backend or a VeChain node gets a deadline. A Render service
// waking from sleep can take a minute, and without one the app sat on "OCR…" or
// "Submitting…" for good. Payouts get longer: they wait for the chain.
export const PAYOUT_MS = 120000;
