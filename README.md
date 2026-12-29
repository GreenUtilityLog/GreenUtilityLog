# 🌱 Green Utility Log

A VeChain **VeBetterDAO** x2earn app that pays **B3TR** for keeping your
electricity use down. Photograph your meter — or let a reader send the reading
by itself (a P1 reader such as HomeWizard, Home Assistant, a Tasmota reading head,
or Powerfox and Tibber, which the server reads from their cloud) — and the server
checks it and pays out on-chain.

**Live app:** https://greenutilitylog.github.io/GreenUtilityLog/
**Setup guide (readers, Home Assistant):** https://greenutilitylog.github.io/GreenUtilityLog/guide.html
**Network:** VeChain mainnet since 28 November 2026 — real B3TR. (No testnet copy any more; a local `npm run dev` builds for testnet.)

---

## How rewards work

- Only VeBetterDAO members are paid: a **Galaxy Member NFT** (level 2 or higher)
  that voted in the last round, held by the **main wallet** of a **VeBetterDAO
  Passport** that counts it as a person, with no signals against it. One meter
  belongs to one wallet, and the same meter photographed for another wallet is
  refused.
- One wallet per phone: the app sends a random install id and a hardware hash
  (hashes only); a second wallet on a phone that already had one paid is refused.
- One reading per meter per day: at least 20 h apart and never two on one calendar day (Dutch time), **at most 4 B3TR** per reading
  (1 in the first week on mainnet).
- A reader's reading (P1 / Home Assistant) is paid the moment it arrives — nothing
  to tap in the app.
- Automatic payouts need one photo of the meter every 30 days; a photo can't be
  lower than what was paid, so a reader that ran ahead of the real meter is caught.
  It can be taken any day: during the reader's wait it is a check photo, without a
  reward.
- You earn only for using *less* than your target: 8 kWh a day for a meter's first
  7 measured days, then 90% of the household's own daily average over the last 30
  days (that average capped at 20 kWh a day). Every kWh saved earns 1 B3TR, at most 4 per reading. There is no fixed amount for submitting; a reading that saves
  nothing is recorded (it is the starting point for the next) but not paid.
- Staying frugal counts too: a household that stays at or under 5 kWh a day
  (an average Dutch home uses about 7) gets 2 B3TR per day the reading covers on
  top of its saving, within the same 4 B3TR per reading. Its own target falls with
  its average, so without this an already frugal home had nothing left to earn.
  Not over a few hours (at least 18 hours), and not under 1 kWh a day (a lived-in
  home runs at least a fridge; less is an empty house), and
  written on chain apart from the saving (`frugalB3tr`). `FRUGAL_KWH_PER_DAY` and
  `FRUGAL_B3TR_PER_DAY` (0 switches it off); `/health` → `rules.frugalKwhPerDay`,
  `rules.frugalPerDay`.
  Almost no usage (under 0.1 kWh a day) is recorded without a reward and flagged:
  that is a stale or repeated reading, not a saving.
- A meter's **first** reading only sets the starting point and pays nothing;
  savings are paid from the next one, measured from a number the server recorded.
- The server recomputes every amount. Photos must be real, fresh and unused;
  with an OCR provider configured the typed reading must be on the photo, and so
  must the registered meter number (`METER_NO_CHECK`; an admin can let one meter
  through whose number can't be photographed).
- A meter with two tariffs (1.8.1 and 1.8.2) counts as their sum. When the photo
  shows one of them and one reading was filled in, the other is asked for before
  anything is paid; an owner whose meter really has one reading says so once, and
  that is flagged for review.
- All amounts follow the weekly VeBetterDAO allocation: when more is claimed than
  the week's B3TR covers, every payout is scaled down by the same percentage
  (shown in the app). The server claims each round's allocation by itself.

---

## 🗂️ Project layout

| Path                 | What it is                                                         |
|----------------------|--------------------------------------------------------------------|
| `src/`               | React + Vite frontend: `src/App.jsx` (state and the reward flow), one file per screen in `src/screens/`, and the plain logic in `src/lib/` (rules and rewards, formatting, the reading picker, the wait, the offline queue). |
| `server/`            | Reward backend: verifies submissions and pays B3TR. Tests in `server/test/`. |
| `bridge/`            | `gul.js`, the one-file helper that sends a reading (HomeWizard P1, any JSON reader, Tasmota, Powerfox). Tests in `bridge/test.js`. |
| `custom_components/` | Home Assistant integration (install through HACS).                 |
| `ha-addon/`          | Home Assistant add-on that runs the bridge.                        |
| `docs/`              | The setup guide (`build_guide.py` generates `guide.html` and `gul.js`), deploy and testing notes. |
| `brand/`             | Logos, banners, the VeWorld AppHub entry (`brand/app-hub/`).      |
| `.github/workflows/` | CI (server + bridge tests on every push) and the GitHub Pages deploy. |

---

## 🚀 Run locally

```bash
npm install
npm run dev              # the app
npm run build            # production build into dist/

cd server && npm install && npm test     # backend tests
node --test bridge/test.js               # bridge tests
```

`main` deploys itself: the app to GitHub Pages, the backend to Render.

---

## ⚙️ Configuration

- **App** — the network and backend are build settings (`VITE_NETWORK`,
  `VITE_REWARD_API`), set per build in `.github/workflows/deploy.yml` and read in
  `src/network.js`. Constants at the top of `src/App.jsx`: `VEBETTER_APP_ID`,
  `ADMIN_WALLETS` (the backend's `ADMIN_WALLETS` open the admin panel too), `FEEDBACK_EMAIL`, `TURNSTILE_SITE_KEY`. Reward rules (cooldown,
  caps) come from the backend's `/health`, so they are set in one place.
- **Backend** — environment variables, every one listed with its default in
  [`server/env.example`](server/env.example). Details in [`server/README.md`](server/README.md),
  deploying in [`docs/DEPLOY_BACKEND.md`](docs/DEPLOY_BACKEND.md).

---

## 🔒 Security

The code is checked with a full internal, AI-assisted audit before every major
step; every audit so far, with its findings and fixes, is in
[`docs/AUDITS.md`](docs/AUDITS.md). Found a problem? See [`SECURITY.md`](SECURITY.md).

---

## 📄 License

Copyright (C) 2026 Green Utility Log.

Licensed under the **GNU Affero General Public License v3.0** (AGPL-3.0-only); see [`LICENSE`](LICENSE).
You may use, study, change and share this code, but if you run a changed version as a
service for others, you must publish your changes under the same license.

Versions up to and including commit `85d062e` (7 November 2026) were released under the MIT
license, and stay available under it.
