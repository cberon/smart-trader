---
title: Repository Agent Instructions
description: Coding and compliance requirements for the Torn City Smart Trader userscript
---

## Scope

These instructions apply to all scripts and tests in this repository. Read the relevant skill files before changing script code:

* [Tampermonkey development](.agents/skills/tampermonkey/SKILL.md)
* [JavaScript coding standards](.agents/skills/javascript-coding-standards/SKILL.md)
* [JavaScript style guide](.agents/skills/javascript-style-guide/SKILL.md)
* [Torn development rules](.agents/skills/torn-dev/SKILL,md)
* [Torn Greasy Fork userscript standards](.agents/skills/torn-greasyfork-dev/SKILL.md)

The Torn development skill is named `SKILL,md` in this checkout. Read that exact file, along with relevant files under its `resources` directory.

## Userscript requirements

* Ship readable, unminified vanilla JavaScript in the userscript source. Do not add a framework or an external `@require` dependency.
* Keep the userscript metadata scoped to the pages the feature needs. Request only necessary `@grant` permissions and declare each external host with `@connect`.
* Use `const` by default, `let` only for reassigned bindings, descriptive camelCase names, single quotes, semicolons, and two-space indentation.
* Prefer small functions, early returns, strict equality, safe optional access, and `async`/`await`. Handle asynchronous failures explicitly and validate API responses before using them.
* Treat page content, marketplace responses, and user-entered values as untrusted. Prefer DOM methods and `textContent`; do not interpolate untrusted values into `innerHTML`.
* Do not use `eval`, `new Function`, string-based timers, or log API keys or other secrets.
* Preserve behavior when changing the existing userscript. Add focused tests for new or corrected logic where the repository's test setup allows it.

## Torn policy and network boundaries

* Read inventory data only from the Torn page the user is currently viewing. Never fetch, scrape, or parse Torn HTML pages; external Torn data must come from the Torn API.
* Do not automate gameplay actions, submit forms, or initiate Torn page requests through timers, observers, or loops. The user must initiate gameplay actions. Prefilling fields is allowed.
* Keep marketplace lookups transparent and user-triggered. Document each third-party host and data exchange, request manual review where Torn rules require it, and do not assume marketplace API calls are permitted merely because they are API requests.
* Do not automate Torn gameplay or fan one user action out into multiple non-API requests to Torn. Third-party marketplace API requests have a separate review boundary and must remain visible, user-triggered, and disclosed.
* Keep desktop and Torn PDA behavior in scope: guard against framed execution, use `MutationObserver` for dynamic page content, provide safe `GM_getValue`/`GM_setValue` storage wrappers with a `localStorage` fallback, and check layouts at 360px width.
* If the script uses an API key, disclose storage, sharing, purpose, and required access level wherever users enter the key. Store keys only as needed and never send them to an undeclared host.

## Marketplace request workflow

* Never fetch or parse Torn profile HTML. Live travel status must use the Torn API and fail closed when status is unavailable.
* Find Best Buyers may start a sequential marketplace queue after the user clicks it: request one Weav3r item ID per selected item with missing or expired data, one Weav3r pricelist per configured preferred trader with missing or expired data (up to three), and one TornExchange bulk listing when enabled with a key and not fresh in cache.
* Reuse fresh marketplace cache for five minutes. Apply a Smart Trader cap of 10 Weav3r calls per rolling minute, stop further queued calls after HTTP 429, and let the user stop after the active request. Manual refresh buttons remain one request per click.
* Do not make marketplace requests from timers, observers, page loads, or other background activity. Validate API response status and shape, distinguish provider failures from valid empty results, and never log request URLs or API keys.
* Third-party integrations require accurate disclosure and manual review under current Torn rules. Do not claim Torn approval or compliance based only on the request flow.
