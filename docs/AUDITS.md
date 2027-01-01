# Security audits

Green Utility Log pays real B3TR from a reward pool, so its code is checked before
every major step. This page summarises every audit so far, in plain language.

## How the audits are done

**The audits so far are internal and AI-assisted, not independent.** The founder
runs them with AI coding tools (Claude Code). Each audit splits the code into
areas and reviews them in parallel, each from the point of view of an outsider
trying to break it or take money out of it. Every finding is then:

1. reproduced in the code (findings that can't be reproduced are dropped);
2. fixed;
3. covered by a test that fails on the old code and passes on the new code.

The full list of findings and fixes is in each audit's pull request, which is
public. While the user base is small, the reviews stay internal; after the grant
milestones we'll reassess whether an external audit is needed, depending on the
number of users and the size of the reward pool. Anyone can also report a
problem: see [SECURITY.md](../SECURITY.md).

| Audit | Date | Areas | Pull request |
|---|---|---|---|
| Full audit | 19 November 2026 | money path; server access and privacy; integrations; app; reader card, admin and helper | [#200](https://github.com/GreenUtilityLog/GreenUtilityLog/pull/200) |
| Outsider audit | 22 November 2026 | money path; server security; app; helper, CI and deploy | [#211](https://github.com/GreenUtilityLog/GreenUtilityLog/pull/211) |

"Outsider audit" means the reviews took an outsider's point of view. They were
AI-assisted as well; the pull request's words "independent reviewers" referred to
separate review passes, not to people outside the project.

## Full audit — 19 November 2026 (#200)

**Most important findings, all fixed:**

- **A starting point set without a photo** (a reader correcting its starting
  point, or an admin setting one) could be paid on for a cloud source that needs
  no repeat photo, even if the number came from another meter. Now every
  starting point without a photo owes one photo first, and a photo below it is
  refused.
- **Access check:** a chain read that failed once and then worked could refuse a
  wallet that qualified. The chain is now read once for both the answer and the
  reason, and a node error means "try again", not "no".
- **Privacy:** `/wallet/seen` (no signature) returned a wallet's last readings to
  anyone; now only to a phone that wallet submitted from.
- **Integrations:** account reservations for Powerfox kept across processes;
  Tibber can't switch to a home another wallet linked; cloud link attempts
  limited per network address.
- **Late readings:** MojElektro totals more than a day late were skipped by
  automatic payouts.
- Plus fixes in the app (focus, offline queue, daylight-saving weeks, counters),
  the reader card, the admin panel and the helper script.

**Tested:** 335 server tests, 31 helper tests, end-to-end browser test, 599 texts
in 20 languages.

## Outsider audit — 22 November 2026 (#211)

**Most important findings, all fixed:**

- **Overpay:** an automatic reading settled later was measured up to "now"
  instead of the reading's own time, which could pay a saving that never
  happened (0.5 kWh in an hour paid about 3.9 B3TR). Now every source is
  measured to the reading's own time.
- **Double pay after a crash:** a payout is now written to a journal after
  signing and before sending, and settled from the chain at start-up and every
  minute. A meter with an unsettled payout takes no new one.
- **Stuck guards:** a lost storage reply could block a wallet for 20 hours with
  nothing paid. Guards are now short-lived and read back.
- **Photo upload slots:** six uploads that never finished could block all photo
  payouts. Now only arrived uploads count, with a 30-second limit.
- **Signatures (certificates):** checked before anything costly, spent only
  after the access check, and the store of spent ones has a ceiling.
- **Pipeline:** checks that could never fail were fixed; helper changes must
  bump the add-on version; the published site is built without running npm.
- Plus fixes in the app (older web views, failed downloads, honest reader
  states, wallet switching) and the helper script (private log, Windows install).

**Tested:** 364 server tests, 34 helper tests, 18 end-to-end steps.
**Not verifiable at the time:** PDF sharing inside VeWorld, a real Windows
install of the helper, and the real chain and storage (tested against stand-ins).

## Since then

Every change still goes through the full test suite (over 450 server tests) and
an end-to-end browser test before it is merged. Changes since the audits that
touch the money path or fraud checks:

- **11 December 2026, #265:** a photo is compared with what a self-built reader
  reported; a meter clearly further ahead is flagged and its automatic payouts
  stop until reviewed. Repeat photo every 30 days for self-built readers.
- **11 December 2026, #266:** each household is measured against 90% of its own
  30-day average (the flat 8 kWh for its first 14 days), with a cap and a flag
  for a sudden fall after unusually high use.
- **22 December 2026, #304:** the flat 8 kWh now holds for a household's first
  7 measured days instead of 14; the cap and the flags are unchanged.
- **23 December 2026, #308:** staying frugal counts too. The own target falls with
  the household's average, so a home already at 3 kWh a day had almost nothing
  left to save. At or under 5 kWh a day now pays 1 B3TR a day on top of the
  saving, inside the 4 B3TR ceiling, but not under 1 kWh a day (an empty house
  would otherwise earn for nothing), and is written on chain apart from it
  (`frugalB3tr`), so the saving claimed as impact stays only what was saved.
- **29 December 2026, #341:** that extra went from 1 to 2 B3TR a day, for every
  household alike; the 5 kWh limit, the 1 kWh floor and the 4 B3TR ceiling per
  reading are unchanged.
- **11 December 2026, #269:** a reading far below the household's own pattern
  (under 40% of its own average, over at least 18 hours) is flagged for review.
- **29 December 2026, #342:** the registered meter number is required on every
  photo (it was only recorded for review when missing); an admin can let one meter
  through, signed. A photo that shows one of two tariffs (1.8.1 or 1.8.2) with one
  reading filled in is not paid until the other is filled in too: one register
  makes a home look far more frugal than it is. Someone whose meter has one reading
  says so once, which is flagged.

## Next audits

A full internal audit, with its report added here, before each major step:

1. before the push to 100 active users;
2. before gas meters go live, and again before water if it changes the checks;
3. before the push to 250 active users.
