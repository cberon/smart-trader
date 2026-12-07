---
name: torn-greasyfork-dev
description: Use this skill whenever writing, editing, or reviewing Tampermonkey or Greasy Fork userscripts for Torn City (torn.com).
---

# Torn City & Greasy Fork Userscript Standards

1. **Strict Rule Compliance**:
   - NEVER fetch, XHR, or scrape `torn.com` HTML pages. Read DOM elements ONLY from the currently active page.
   - Fetch external game data ONLY via `https://torn.com`.
   - NEVER automate gameplay actions (clicking attack/train/buy buttons, solving captchas, or auto-submitting forms). Prefilling input values is permitted.
   - Warn the user immediately if a requested feature violates Torn's scripting rules and offer a compliant UI-only alternative.

2. **Cross-Platform Execution (Desktop & Torn PDA)**:
   - Include `if (window.top !== window.self) return;` at the top of the IIFE.
   - Use `MutationObserver` to wait for dynamic React/AJAX DOM containers instead of `setTimeout` or `setInterval`.
   - Create safe storage wrappers around `GM_getValue`/`GM_setValue` with `localStorage` fallbacks for Torn PDA compatibility.
   - Design responsive CSS that works on 360px mobile screens without horizontal overflow.

3. **Greasy Fork & API ToS Metadata**:
   - Write 100% readable, unminified Vanilla JavaScript with zero unapproved `@require` external scripts.
   - Include `// @match https://www.torn.com/*` and `// @connect api.torn.com` in the UserScript header.
   - If using an API key, output a Torn API Terms of Service disclosure (Storage, Sharing, Purpose, Key Level) ready to paste into the Greasy Fork description.
