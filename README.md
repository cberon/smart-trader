---
title: Torn City Smart Trader
description: A Torn inventory userscript for comparing buyer offers from Weav3r and TornExchange
---

## Overview

Torn City Smart Trader adds item selection and buyer-analysis controls to the Torn inventory page. It compares available trader offers from Weav3r and, optionally, TornExchange, then groups selected items into recommended trades. It does not place listings or complete trades automatically.

## Current features

- Select inventory items and set quantities, including a MAX quantity control.
- Request Weav3r offers explicitly, one selected item per click.
- Optionally request TornExchange listings with a separate, user-triggered bulk load.
- Filter candidate traders by offer price, rating, upvotes, and recent activity.
- Apply a configurable grouping bonus to favor consolidating items with the same trader.
- Rank fully covered single-buyer baskets first, with quantity-weighted per-item alternatives.
- Display consolidation as a separate comparison, including its revenue difference from per-item assignments.
- Preserve provider observations rather than merging traders by display name or discarding a higher quote from another source.
- Show data age, possible result truncation, unavailable reputation/activity, stale estimates, and provider failures.
- Compare offers from up to three preferred Weav3r traders and open a separate trade for each.
- Copy item names and quantities or open Torn's native trade page for a recommended trader.
- Prefill the trade description on Torn's start-trade page when you click **Start Trade**, for example `16x Ceibo Flower: $30,688 each | $491,008`. The description is only typed into the field; you still review and submit the trade yourself.
- Save settings using userscript-manager storage, with a Torn PDA-compatible localStorage fallback.

The Find Best Buyers action only analyzes marketplace data already loaded by the user; it does not fetch marketplace listings. The userscript targets `https://www.torn.com/item.php*` and, for the description prefill only, `https://www.torn.com/trade.php*`. It is in [src/smart-trader.user.js](src/smart-trader.user.js). Third-party listing sources are Weav3r and TornExchange.

Recommendations are **best among loaded eligible offers**, not a guarantee of the best buyer across Torn. Weav3r exposes a filtered buyer population and caps per-item results; a sponsored row is not necessarily the best offer. TornExchange's bulk endpoint exposes at most three buyers per item. Full-basket ranking honors the same per-item price, reputation and activity filters as other recommendations. If no buyer covers every selected item under those filters, the script says so and shows partial coverage separately.

Item results and preferred pricelists expire locally after five minutes, as do TornExchange listings. Expired data and data retained after a failed refresh appear only as stale/failed-refresh estimates, not fresh recommendations. When displayed data expires, the results are cleared and you can run the analysis again to review stale estimates without making a marketplace request. A recent download does not guarantee that the provider's underlying quote is current; provider generation time is shown when supplied. Refresh remains a separate explicit lookup action.

The script retains base prices and optional bulk-pricing fields. Bulk payout semantics have not been confirmed, so calculations and trade notes use **base-price estimates only** and warn when loaded pricelists contain bulk prices. Review prices with the trader before trading.

Clicking **Start Trade** stores the trade description locally for that trader. The trade page uses it once and then deletes it, and an unused description expires after 10 minutes. If the description field is not found within 30 seconds, nothing is filled. Use **Copy Note** on a trade card to copy the same description to the clipboard and paste it yourself.

## Install

1. Install Tampermonkey or another compatible userscript manager.
2. Create a new userscript in its dashboard.
3. Copy the contents of [src/smart-trader.user.js](src/smart-trader.user.js) into the editor and save.
4. Open your Torn inventory page and use the Smart Trader panel.
5. Add a Torn API key in Settings for API-based live travel checks. Add a TornExchange key only if you choose to enable that source. Marketplace lookups require a separate click in the relevant item or settings control.

The script requires the permissions listed in its metadata: cross-origin requests, userscript storage, and injected styles. Review these permissions and the data disclosures below before entering API keys.

## Settings

- **Price Rating** sets the minimum offer as a percentage of the best observed offer.
- **Min Rating** and **Min Upvotes** filter traders by marketplace feedback.
- **Cluster Bonus** affects only the separate consolidation comparison; it does not change the full-basket or highest per-item payout ranking.
- **Active in Torn** filters by known recent activity and checks current travel status through the Torn API. Unknown status is excluded rather than assumed active.
- **Max Inactivity Window** sets the activity lookback period.
- **Query TornExchange** enables or disables its optional listing source; use its separate load button to request listings.
- **Preferred Weav3r traders** accepts up to three unique Torn player IDs. Load Weav3r offers for each selected item to compare their prices against the highest fresh loaded offer from either source. Comparisons show per-item and quantity-adjusted differences, even when filters would exclude a trader. They do not verify live status or indicate that a trader is eligible, and missing or failed lookups are shown separately. Weav3r's per-item lookup can omit some traders, so each preferred card also has a **Load pricelist** button that fetches that trader's full Weav3r pricelist once per click. A newer fresh pricelist takes precedence over an older item quote for that preferred comparison. Pricelist prices are labelled "(Weav3r pricelist)"; only fresh prices are included in the trader's trade note.

Cross-provider identity requires a valid Torn player ID. Names alone cannot establish that two offers come from the same person. Each source's quote must independently meet the configured filters: TornExchange's net vote score is not treated as an upvote/downvote history, and missing activity or reputation is not borrowed from Weav3r. When required data is unavailable, the offer cannot qualify under that filter.

To include TornExchange offers without reputation or activity data, set **Min Rating** and **Min Upvotes** to zero and turn off **Active in Torn**. Those offers are then not screened for reputation, recent activity, or live travel status; verify the trader before trading.

Values are initially set in `src/smart-trader.user.js`; user changes are stored by the userscript manager when available, or in localStorage on Torn as a compatibility fallback.

## Data and API disclosure

The current implementation uses these services:

| Service      | Data or credential sent               | Purpose                                        | Trigger                                           |
| ------------ | ------------------------------------- | ---------------------------------------------- | ------------------------------------------------- |
| Torn API     | Trader ID and the user's Torn API key | Check a trader's live travel status            | User runs analysis with Active in Torn enabled    |
| Weav3r       | One inventory item ID                 | Retrieve trader offers and marketplace ratings | User clicks that item's lookup button             |
| Weav3r       | One preferred trader ID               | Retrieve that trader's full buy pricelist      | User clicks Load pricelist on a preferred card    |
| TornExchange | User-provided API key when enabled    | Retrieve its bulk listing data                 | User clicks the separate TornExchange load button |

Settings, including configured keys, are persisted in userscript-manager storage when available, with localStorage on Torn as a fallback. API keys are sent only to the service that uses each key; Torn's API contract and the current marketplace integrations use request URLs, so avoid sharing URLs or browser diagnostics that might contain credentials. Do not reuse sensitive credentials or share them with other users. Review each provider's current terms before use.

| Disclosure field      | Current behavior                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Data Storage          | Settings and keys are stored locally until cleared; marketplace listings are held in page memory                                     |
| Data Sharing          | The named service owners receive request data: Torn API gets trader IDs and its key; Weav3r gets item IDs and preferred trader IDs; TornExchange gets its key |
| Purpose of Use        | Other: check travel status, compare offers, and help the player prepare a trade                                                      |
| Key Storage & Sharing | Keys are stored locally and sent in request URLs only to their named service; not shared with other users                            |
| Key Access Level      | Use a Torn API key with Public access; TornExchange key requirements are set by that provider                                        |

## Torn compliance status

> [!WARNING]
> This request flow avoids fetching Torn HTML and does not make marketplace requests from Find Best Buyers. It does not establish Torn approval or guarantee that third-party marketplace data exchange is permitted. Check the current Torn rules and obtain any required manual review before distributing, publishing, or using the script.

One-action marketplace acquisition remains deferred pending explicit repository-policy changes and required provider/Torn review. No automatic marketplace refresh, receipt generation, or enumeration of trader pricelists is enabled. Review the [Weav3r terms](https://weav3r.dev/terms-of-service) before using its integration.

The script does not fetch or parse Torn profile HTML. Each Weav3r lookup is a separate user action for one item or one preferred trader pricelist; TornExchange is an optional separate bulk request. Live status uses the Torn API and unknown status fails closed. Review the [repository agent instructions](AGENTS.md) and applicable skill files before changing or releasing the script.

## Development and verification

The tests have no external dependencies. Check JavaScript syntax and run the focused Node tests with:

```powershell
node --check src\smart-trader.user.js
node --test tests\script.test.js
```

ESLint and Prettier are development-only dependencies; the shipped userscript does not use them. Install them once, then lint and check formatting:

```powershell
npm install
npm run lint
npm run format:check
```

Run `npm run format` to apply Prettier formatting. `npm test` runs the same Node test suite.

The `ci` GitHub Actions workflow in `.github/workflows/ci.yml` runs on pushes to `main` and on pull requests. It runs these checks in order: lint, format check, syntax check, and tests.

Then test manually on the Torn inventory page with a userscript manager. Verify inventory selection and quantity controls, settings persistence in Tampermonkey and Torn PDA, one-item Weav3r lookups, the separate TornExchange load, full-basket-first ranking, per-item alternatives, consolidation differences, stale estimates, request failures versus valid no-match results, and layout at 360px width. Inspect browser console diagnostics without exposing API keys. Do not commit real API keys to the repository.
