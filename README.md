---
title: Torn City Smart Trader
description: A Torn inventory userscript for comparing buyer offers from Weav3r and TornExchange
---

## Overview

Torn City Smart Trader adds item selection and buyer-analysis controls to the Torn inventory page. It compares available trader offers from Weav3r and, optionally, TornExchange, then groups selected items into recommended trades. It does not place listings or complete trades automatically.

## Current features

- Select inventory items and set quantities, including a MAX quantity control.
- Load missing or expired Weav3r offers for selected items and configured preferred traders with one **Find Best Buyers** action.
- Optionally load TornExchange listings in the same action when enabled with an API key, or refresh them separately in Settings.
- Share successful marketplace results across Torn tabs for five minutes and queue Weav3r requests sequentially, with a shared Smart Trader cap of 10 requests per rolling minute and a Stop Search control.
- Coordinate identical queued lookups across tabs with browser Web Locks so simultaneous tabs make one request for the same item or pricelist.
- Filter candidate traders by offer price, rating, upvotes, and recent activity.
- Apply a configurable grouping bonus to favor consolidating items with the same trader.
- Rank fully covered single-buyer baskets first, with quantity-weighted per-item alternatives.
- Display consolidation as a separate comparison for multiple items, including its revenue difference from per-item assignments.
- Preserve provider observations rather than merging traders by display name or discarding a higher quote from another source.
- Show data age, possible result truncation, unavailable reputation/activity, stale estimates, and provider failures.
- Show a three-step quick start and a specific next action when an error prevents analysis.
- Keep optional buyer filters and secondary multi-item comparisons collapsed by default.
- Keep cache maintenance and sanitized diagnostics in a collapsed Advanced tools & diagnostics section.
- Show a contextual retry only for an item without a usable result.
- Highlight preferred traders in ranked results and compare offers from up to three preferred Weav3r traders.
- Copy item names and quantities or open Torn's native trade page for a recommended trader.
- Prefill the trade description on Torn's start-trade page when you click **Start Trade**. Single-item notes show the item subtotal; multi-item notes use a compact per-item format and append the grand total, for example `5x Stingray Plushie x $5,832 | 18x Wolverine Plushie x $5,441 || $127,098`. Multi-item notes stay within the field's 155-character limit; if needed, item details are shortened while preserving the total. The description is only typed into the field; you still review and submit the trade yourself.
- Save settings using userscript-manager storage, with a Torn PDA-compatible localStorage fallback.

The **Find Best Buyers** action first loads missing or expired marketplace data, then analyzes it. It makes no requests when the relevant results are fresh in cache. The userscript targets `https://www.torn.com/item.php*` and, for the description prefill only, `https://www.torn.com/trade.php*`. It is in [src/smart-trader.user.js](src/smart-trader.user.js). Third-party listing sources are Weav3r and TornExchange.

Recommendations are **best among loaded eligible offers**, not a guarantee of the best buyer across Torn. Weav3r exposes a filtered buyer population and caps per-item results; a sponsored row is not necessarily the best offer. TornExchange's bulk endpoint exposes at most three buyers per item. Full-basket ranking honors the same per-item price, reputation and activity filters as other recommendations. If no buyer covers every selected item under those filters, the script says so, identifies the trader with the broadest loaded price coverage, and names the selected items missing from that trader's data. Preferred-trader comparison prices can contribute to this coverage summary, but they are not treated as eligible offers.

For one selected item, results show top buyers without repeating the per-item and consolidation comparisons. The initial buyer list defaults to three; **Show more** reveals the remaining loaded results without another request. Preferred comparisons follow the initial buyer list. Matching comparisons for preferred buyers already shown are collapsed but remain available for pricelist refreshes. Different prices, bulk-price notices, and pricelist failures remain visible. For multiple items, secondary per-item, partial-basket, and consolidation comparisons stay under **Other buying options and comparisons** until you expand them.

For multiple items, partial-basket alternatives use the same initial limit and provide trade links for their listed items. They are alternatives, not an automatically combined plan: check for overlapping items before starting multiple trades. Items not included have no eligible offer from that buyer in the loaded data; refresh outdated results or review filters and Marketplace details.

Successful item results, preferred pricelists, and TornExchange listings are stored in page-origin localStorage and expire after five minutes. Every Torn tab in the same browser profile can reuse them. A queued search checks the shared cache again before requesting, so a result loaded by another tab can satisfy that step. Weav3r item requests bypass the browser's HTTP cache on the first attempt, but cannot force Weav3r to generate newer data.

Local cache age and provider snapshot age are separate. A Weav3r snapshot can remain usable for up to 30 minutes, even though the local result is refreshed or reused after five minutes. Snapshots older than five minutes show a warning to confirm the final price with the buyer. Snapshots at least 30 minutes old remain comparison-only. Each search requests an item at most once. When an item has no usable offers, up to **Buyers to show** very old prices appear as unfiltered comparisons with trader profile links and their age; verify prices and eligibility before trading. Very old prices never qualify as recommendations or generate trade notes. Expand **Marketplace details** for data ages, warnings, a short stale-price summary, and a contextual **Retry this item** action when that item has no usable result. A retry makes only the selected item's request, then rebuilds the analysis from the newly loaded cache.

**Advanced tools & diagnostics** remains collapsed for normal use. It can retry failed selected data, force-refresh selected item offers, clear selected or all marketplace caches without making a request, and copy sanitized diagnostics. Cache clearing preserves API keys, settings, and Weav3r rate-limit history. Diagnostics omit credentials, tokens, and request URLs; review copied text before sharing it. Clearing cached data does not force a provider to generate newer data.

The script retains base prices and optional bulk-pricing fields. Bulk payout semantics have not been confirmed, so calculations and trade notes use **base-price estimates only** and warn when loaded pricelists contain bulk prices. Review prices with the trader before trading.

The **Start Trade** link carries the trade description in its URL fragment so the opened trade page can prefill it. The description may remain in browser history or be visible to anyone you share the link with. Existing text is not replaced. A script-filled note is replaced when opening the next trade in the same page; text you enter manually remains unchanged. If the description field is not found within 30 seconds, nothing is filled. Use **Copy Note** on a trade card to copy the same description to the clipboard and paste it yourself.

## Install

1. Install Tampermonkey or another compatible userscript manager.
2. Create a new userscript in its dashboard.
3. Copy the contents of [src/smart-trader.user.js](src/smart-trader.user.js) into the editor and save.
4. Open your Torn inventory page, select items, configure optional sources and preferred traders, then use **Find Best Buyers**.
5. Add a Torn API key in Settings for travel and preferred trader online status checks. Add a TornExchange key only if you choose to enable that source. Click Find Best Buyers to load missing marketplace data.

The script requires the permissions listed in its metadata: cross-origin requests, userscript storage, and injected styles. Review these permissions and the data disclosures below before entering API keys. One Find Best Buyers click can initiate multiple sequential requests to external marketplace providers.

## Settings

- **Price Rating** sets the minimum offer as a percentage of the best observed offer.
- **Min Rating** and **Min Upvotes** filter traders by marketplace feedback.
- **Cluster Bonus** affects only the separate consolidation comparison; it does not change the full-basket or highest per-item payout ranking.
- **Active in Torn** filters by known recent activity and checks current travel status through the Torn API. Unknown status is excluded rather than assumed active.
- **Max Inactivity Window** sets the activity lookback period.
- **Buyers to show** controls how many ranked buyers initially appear, from 1 to 10, and limits outdated comparison rows per item. An empty value defaults to 3; **Show more** reveals all remaining loaded fresh buyers. It does not limit provider results or status checks, so it cannot make provider data fresher or reduce marketplace requests.
- **Query TornExchange** enables or disables its optional listing source. When enabled with a key, Find Best Buyers loads its bulk listings if the cache is stale; the separate Settings button remains available for manual refresh.
- **Preferred Weav3r traders** accepts up to three unique Torn player IDs. Find Best Buyers loads their missing or expired pricelists alongside item offers and checks their online and location status via the Torn API when a key is available. Badges show the last check or unknown; status can change. Comparisons show per-item and quantity-adjusted differences, even when filters would exclude a trader; status does not establish price eligibility. Missing or failed lookups are shown separately. A newer fresh pricelist takes precedence over an older item quote for that preferred comparison. Pricelist prices are labelled "(Weav3r pricelist)"; only fresh prices are included in the trader's trade note. Individual **Load pricelist** buttons remain available for refreshes.

Cross-provider identity requires a valid Torn player ID. Names alone cannot establish that two offers come from the same person. Each source's quote must independently meet the configured filters: TornExchange's net vote score is not treated as an upvote/downvote history, and missing activity or reputation is not borrowed from Weav3r. When required data is unavailable, the offer cannot qualify under that filter.

To include TornExchange offers without reputation or activity data, set **Min Rating** and **Min Upvotes** to zero and turn off **Active in Torn**. Those offers are then not screened for reputation, recent activity, or live travel status; verify the trader before trading.

Values are initially set in `src/smart-trader.user.js`; user changes are stored by the userscript manager when available, or in localStorage on Torn as a compatibility fallback.

## Data and API disclosure

The current implementation uses these services:

| Service      | Data or credential sent               | Purpose                                        | Trigger                                           |
| ------------ | ------------------------------------- | ---------------------------------------------- | ------------------------------------------------- |
| Torn API     | Trader ID and the user's Torn API key | Check travel status and preferred trader online status | User runs analysis with Active in Torn enabled or preferred traders configured |
| Weav3r       | One inventory item ID per request   | Retrieve trader offers and marketplace ratings | Find Best Buyers for missing/expired items, or an explicit contextual retry |
| Weav3r       | One preferred trader ID per request | Retrieve that trader's full buy pricelist      | Find Best Buyers for configured traders or pricelist refresh |
| TornExchange | User-provided API key when enabled  | Retrieve its bulk listing data                 | Find Best Buyers when enabled, or manual refresh |

Non-secret settings are persisted in userscript-manager storage when available, with localStorage on Torn as a fallback. Successful marketplace results use page-origin localStorage for five minutes so other Torn tabs can reuse them. API keys use userscript-manager storage only, or remain in memory until reload when manager storage is unavailable; they are never written to page-origin localStorage. API keys are sent only to the service that uses each key; Torn's API contract and the current marketplace integrations use request URLs, so avoid sharing URLs or browser diagnostics that might contain credentials. Do not reuse sensitive credentials or share them with other users. Review each provider's current terms before use.

| Disclosure field      | Current behavior                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Data Storage          | Non-secret settings are stored locally until cleared; successful marketplace results are shared in page-origin localStorage for five minutes; API keys use userscript-manager storage or memory until reload |
| Data Sharing          | The named service owners receive request data: Torn API gets trader IDs and its key; Weav3r gets item IDs and preferred trader IDs; TornExchange gets its key |
| Purpose of Use        | Other: check travel and preferred trader online status, compare offers, and help the player prepare a trade                          |
| Key Storage & Sharing | Keys use userscript-manager storage or memory until reload and are sent in request URLs only to their named service; not shared with other users |
| Key Access Level      | Use a Torn API key with Public access; TornExchange key requirements are set by that provider                                        |

## Torn compliance status

> [!WARNING]
> Find Best Buyers can initiate sequential requests to Weav3r for selected items and configured preferred traders, plus one TornExchange bulk request when enabled with a key. This flow avoids fetching Torn HTML, but does not establish Torn approval or guarantee that third-party marketplace data exchange is permitted. Check current Torn rules and obtain any required manual review before distributing, publishing, or using the script.

The marketplace queue starts only after the user clicks Find Best Buyers. It requests only selected item IDs and the up to three preferred trader IDs configured by the user, reuses fresh cached results, and stops all remaining marketplace requests after HTTP 429 or cancellation. Distinct inventory instances are selected separately and combined by item type for lookups and trade estimates.

The 10-per-minute Weav3r cap is shared by tabs using the same browser profile and Torn site storage, including manual refreshes. Web Locks also coordinate identical queued item and pricelist lookups across those tabs. If lock or rate-limit storage is unavailable, Weav3r requests are disabled with a visible next step. Separate browser profiles or isolated storage do not share the cap or marketplace cache, and clearing site data resets both. The script does not fetch Torn profile HTML, automate gameplay, or make background marketplace requests. Review the [Weav3r terms](https://weav3r.dev/terms-of-service) and [TornExchange terms](https://tornexchange.com/tos) before using these integrations.

Live status uses the Torn API and unknown status fails closed. Review the [repository agent instructions](AGENTS.md) and applicable skill files before changing or releasing the script.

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

Then test manually on the Torn inventory page with a userscript manager. Verify inventory selection and quantity controls, settings persistence in Tampermonkey and Torn PDA, one-click sequential lookup and cache reuse, preferred pricelist loading, optional TornExchange loading, queue cancellation and rate limiting, full-basket-first ranking, per-item alternatives, consolidation differences, stale estimates, contextual retries, scoped cache clearing, copied diagnostics, request failures versus valid no-match results, and layout at 360px width. Inspect browser console diagnostics without exposing API keys. Do not commit real API keys to the repository.
