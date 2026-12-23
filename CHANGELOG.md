---
title: Changelog
description: Release history for the Torn City Smart Trader userscript
---

All notable changes to the Torn City Smart Trader userscript are recorded here. Versions follow [Semantic Versioning](https://semver.org/) and match the `@version` header in [src/smart-trader.user.js](src/smart-trader.user.js).

## Unreleased

### Changed

- Bypass the browser cache on the first Weav3r item lookup instead of repeating an expired response in the same search.
- Show a limited number of outdated prices as explicitly unfiltered comparisons when an item has no fresh offers, and shorten stale-price details.

## [5.14.0] - 2026-12-22

### Added

- Add an **Advanced tools & diagnostics** section with scoped refresh, cache-clear, retry, and sanitized diagnostic-copy actions.
- Show a contextual **Retry this item** action only for selected items without a usable marketplace result.

### Changed

- Remove the routine per-row **Load Weav3r** control; **Find Best Buyers** now owns the normal missing and expired data refresh workflow.

## [5.13.0] - 2026-12-22

### Added

- Add a three-step quick start and actionable next-step guidance for validation, provider, rate-limit, and storage errors.
- Share successful marketplace results across Torn tabs for five minutes and coordinate identical queued lookups with browser Web Locks.

### Changed

- Collapse optional buyer filters and secondary multi-item comparisons by default.
- Separate the five-minute local cache lifetime from provider snapshot age. Weav3r snapshots up to 30 minutes old remain usable with a confirmation warning; older snapshots remain comparison-only.

## [5.12.1] - 2026-12-09

### Fixed

- Keep trade-card actions aligned beside long trader names, stack headers consistently in narrow cards, and keep item totals aligned while descriptions wrap.

## [5.12.0] - 2026-12-09

### Added

- **Find Best Buyers** loads missing or expired Weav3r item offers and configured preferred-trader pricelists sequentially, then loads one TornExchange bulk result when enabled with a key.
- Fresh cache reuse, a Smart Trader cap of 10 Weav3r requests per rolling minute, HTTP 429 stop behavior, and Stop Search cancellation.
- Clear no-full-basket messaging that identifies the trader with the broadest loaded coverage and names its missing items.

## [5.10.0] - 2026-12-06

### Added

- **Load pricelist** button on each preferred trader card. Weav3r's per-item lookup can leave out some traders, so this button fetches one trader's full Weav3r pricelist, with one request per click. Prices found only there are labelled "(Weav3r pricelist)", compared with the best loaded offer and added to the trade note.

### Fixed

- Preferred trader rows no longer divide by zero when no other offer is loaded for an item.

## [5.9.0] - 2026-12-06

### Added

- **Copy Note** button on trade cards and preferred trader rows. It copies the trade description, for example `16x Ceibo Flower: $30,688 each | $491,008`, so you can paste it yourself if the automatic fill does not find the field.

### Changed

- On preferred trader rows, **Copy Note** and **Start Trade** are grouped so they wrap cleanly on 360px screens.

## [5.8.0] - 2026-12-06

### Added

- Clicking **Start Trade** prefills the trade description on Torn's start-trade page. The description is stored locally, used once, and expires after 10 minutes. The trade is never submitted for you.
- The userscript now also matches `https://www.torn.com/trade.php*`, used only for the description prefill.

### Fixed

- Dark mode settings text, disclosure table, preferred trader inputs and terms links are now legible.
- Preferred trader names, prices and deltas no longer overlap on narrow screens, including at 360px.
- Tooltips no longer overflow the viewport.

## [5.7.0]

### Added

- Up to three preferred Weav3r traders in settings. **Find Best Buyers** shows each preferred trader's price, the difference from the best offer, and a separate **Start Trade** link.

## [5.6.1]

- Baseline version imported into this repository.
