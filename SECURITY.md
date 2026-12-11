# Security

Green Utility Log pays real B3TR from a reward pool on VeChain. If you find a way
to get paid for a saving that didn't happen, to take B3TR out of the pool, to see
someone else's data, or to stop the app from working for others, please tell us.

## How to report

- **Email:** greenutilitylog@gmail.com, with "Security" in the subject.
- Please **don't** open a public issue or post it publicly until it is fixed.
- Include what you did, what happened, and what you expected. A wallet address or
  transaction id helps; never send a private key or seed phrase.

We aim to answer within 7 days, and to fix confirmed problems in the money path
first. We'll tell you when it is fixed and, if you like, credit you in
[docs/AUDITS.md](docs/AUDITS.md).

## In scope

- The reward server (`server/`): payouts, the access check, signatures, photo
  checks, automatic readers and the admin endpoints.
- The app (`src/`) and the published site.
- The helper script and the Home Assistant integration (`bridge/`, `docs/gul.js`).

## Please don't

- Use real wallets or meters other than your own.
- Run tests that put load on the live server (it is small) or drain the pool.
- Use social engineering on users or the team.

## Audits

How the code is checked, and every audit so far: [docs/AUDITS.md](docs/AUDITS.md).
