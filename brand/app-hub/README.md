# VeWorld / VeChain AppHub listing

`io.github.greenutilitylog/` is our entry for [vechain/app-hub](https://github.com/vechain/app-hub),
which puts the app in VeWorld's Discover tab. It passes that repo's own
`scripts/validate.ts` (manifest fields, 512×512 PNG logo).

**Submitted 2026-11-28 as [vechain/app-hub#520](https://github.com/vechain/app-hub/pull/520)**
from the fork `GreenUtilityLog/app-hub`, after mainnet launch (#226). `veBetterDaoId`
was checked against the live mainnet server (`/health` reports the same `appId`).

To change the description or logo later: edit this folder, copy it to
`apps/io.github.greenutilitylog/` in the fork (file names exactly `manifest.json` and
`logo.png`), and open a new pull request with only that folder.
