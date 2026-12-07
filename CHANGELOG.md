# Changelog

All notable changes to the Torn City Smart Trader userscript are recorded here. Versions follow [Semantic Versioning](https://semver.org/) and match the `@version` header in [src/smart-trader.user.js](src/smart-trader.user.js).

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
