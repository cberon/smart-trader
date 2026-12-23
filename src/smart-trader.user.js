// ==UserScript==
// @name         Torn City - Smart Trader
// @namespace    https://torn.com/
// @version      5.14.0
// @description  Compare marketplace offers and prepare item trade recommendations on Torn.
// @author       MegaDongMan
// @license      MIT
// @match        https://www.torn.com/item.php*
// @match        https://www.torn.com/trade.php*
// @noframes
// @connect      api.torn.com
// @connect      weav3r.dev
// @connect      tornexchange.com
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    if (window.top !== window.self) return;

    const DEFAULT_CONFIG = {
        apiKey: '',
        minProfitPct: 95,
        minRatingPct: 90,
        minUpvotes: 10,
        consolidationBoost: 10,
        activeOnly: true,
        lastActionMinutes: 120,
        teApiKey: '',
        teEnabled: false,
        buyersToShow: 3,
        preferredTraderIds: []
    };

    const STORAGE_PREFIX = 'tc_smart_trader_';
    const API_KEY_STORAGE_KEYS = new Set(['tc_torn_api_key', 'tc_te_api_key']);
    const TORN_STATUS_CACHE_TTL_MS = 60 * 1000;
    const TORN_REQUEST_WINDOW_MS = 60 * 1000;
    const TORN_REQUEST_LIMIT_PER_WINDOW = 50;
    const TORN_STATUS_CONCURRENCY = 4;
    const TORN_STATUS_ANALYSIS_DEADLINE_MS = 15 * 1000;
    const REQUEST_TIMEOUT_MS = 5000;
    const TE_BULK_CACHE_TTL_MS = 5 * 60 * 1000;
    const WEAV3R_CACHE_TTL_MS = 5 * 60 * 1000;
    const MARKETPLACE_PROVIDER_MAX_AGE_MS = 30 * 60 * 1000;
    const WEAV3R_REQUEST_WINDOW_MS = 60 * 1000;
    const WEAV3R_REQUEST_LIMIT_PER_WINDOW = 10;
    const WEAV3R_REQUEST_STORAGE_KEY = `${STORAGE_PREFIX}weav3r_request_times`;
    const SHARED_MARKETPLACE_CACHE_PREFIX = `${STORAGE_PREFIX}marketplace_cache_`;
    const PENDING_TRADE_NOTE_KEY = 'pendingTradeNote';
    const PENDING_TRADE_NOTE_TTL_MS = 10 * 60 * 1000;
    const MAX_TRADE_NOTE_LENGTH = 155;
    const TRADE_DESCRIPTION_WAIT_MS = 30 * 1000;
    const BUYER_ACTION_DEBOUNCE_MS = 400;

    const selectedItems = new Map();
    const inventoryRowControls = new WeakMap();
    const weav3rResults = new Map();
    const preferredPricelists = new Map();
    const inMemoryApiKeys = new Map();
    const traderTornStatusCache = new Map();
    const marketplaceRequestsInFlight = new Set();
    const activeTornStatusRequests = new Set();
    let analysisGeneration = 0;
    let analysisRunning = false;
    let lastBuyerActionAt = 0;
    let inventoryControlId = 0;
    let selectingAllItems = false;
    let activeMarketplaceQueue = null;
    let analysisExpiryTimer = null;
    let analysisExpiresAt = Infinity;
    let tornCredentialRevision = 0;
    let lastSavedConfig = null;
    let teCredentialRevision = 0;
    let teBulkState = { status: 'idle', data: null, timestamp: 0, error: '' };
    let tornApiDisabledReason = '';
    let tornApiCooldownUntil = 0;
    const tornApiRequestTimes = [];
    const scriptFilledTradeDescriptions = new WeakMap();
    let activeTradePrefillObserver = null;
    let activeTradePrefillTimeoutId = null;

    function getStoredValue(key, fallbackValue) {
        if (API_KEY_STORAGE_KEYS.has(key)) return getStoredApiKey(key, fallbackValue);

        try {
            if (typeof GM_getValue === 'function') {
                const value = GM_getValue(key, undefined);
                if (!value || typeof value.then !== 'function') {
                    if (value !== undefined) return value;
                }
            }
        } catch {
            console.warn('[Smart Trader] Userscript storage read failed; trying the local fallback.');
        }

        try {
            const storedValue = localStorage.getItem(`${STORAGE_PREFIX}${key}`);
            return storedValue === null ? fallbackValue : JSON.parse(storedValue);
        } catch {
            throw new Error('Unable to read settings from userscript or local storage.');
        }
    }

    function getStoredApiKey(key, fallbackValue) {
        if (inMemoryApiKeys.has(key)) return inMemoryApiKeys.get(key);

        try {
            if (typeof GM_getValue === 'function') {
                const value = GM_getValue(key, undefined);
                if (!value || typeof value.then !== 'function') {
                    if (value !== undefined) {
                        inMemoryApiKeys.set(key, value);
                        removeLegacyApiKey(key);
                        return value;
                    }
                }
            }
        } catch {
            console.warn('[Smart Trader] Userscript API-key storage read failed; using in-memory storage.');
        }

        const legacyKey = `${STORAGE_PREFIX}${key}`;
        let legacyValue;
        try {
            const storedValue = localStorage.getItem(legacyKey);
            if (storedValue !== null) legacyValue = JSON.parse(storedValue);
        } catch {
            console.warn('[Smart Trader] Legacy API-key storage could not be read.');
        }

        if (legacyValue === undefined) return fallbackValue;

        inMemoryApiKeys.set(key, legacyValue);
        try {
            if (typeof GM_setValue === 'function') {
                GM_setValue(key, legacyValue);
            } else {
                console.warn('[Smart Trader] Userscript API-key storage is unavailable; keeping the key in memory only.');
            }
        } catch {
            console.warn('[Smart Trader] API key could not be migrated to userscript storage; keeping it in memory only.');
        }
        removeLegacyApiKey(key);
        return legacyValue;
    }

    function removeLegacyApiKey(key) {
        try {
            localStorage.removeItem(`${STORAGE_PREFIX}${key}`);
        } catch {
            console.warn('[Smart Trader] Legacy API key could not be removed from page storage.');
        }
    }

    function setStoredValue(key, value) {
        if (API_KEY_STORAGE_KEYS.has(key)) {
            inMemoryApiKeys.set(key, value);
            try {
                if (typeof GM_setValue === 'function') {
                    GM_setValue(key, value);
                    return;
                }
            } catch {
                console.warn('[Smart Trader] Userscript API-key storage write failed; keeping the key in memory only.');
                return;
            }
            console.warn('[Smart Trader] Userscript API-key storage is unavailable; keeping the key in memory only.');
            return;
        }

        try {
            if (typeof GM_setValue === 'function') {
                GM_setValue(key, value);
                return;
            }
        } catch {
            console.warn('[Smart Trader] Userscript storage write failed; trying the local fallback.');
        }

        try {
            localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(value));
        } catch {
            throw new Error('Unable to save settings to userscript or local storage.');
        }
    }

    function readNumber(key, fallbackValue, min, max) {
        const value = Number(getStoredValue(key, fallbackValue));
        if (!Number.isFinite(value)) return fallbackValue;
        return Math.min(max, Math.max(min, value));
    }

    function readBoolean(key, fallbackValue) {
        const value = getStoredValue(key, fallbackValue);
        if (typeof value === 'boolean') return value;
        if (value === 'true') return true;
        if (value === 'false') return false;
        return fallbackValue;
    }

    function validatePreferredTraderIds(values) {
        if (!Array.isArray(values) || values.length > 3) {
            throw new Error('Enter up to three preferred trader IDs.');
        }
        const ids = values.map((value) => String(value).trim()).filter((value) => value !== '');
        if (ids.some((value) => !/^[1-9]\d*$/.test(value) || !toPositiveId(value))) {
            throw new Error('Preferred trader IDs must be positive whole Torn player IDs.');
        }
        if (new Set(ids).size !== ids.length) {
            throw new Error('Preferred trader IDs must be unique.');
        }
        return ids.map(Number);
    }

    function validateBuyersToShow(value) {
        if (value === '' || value === null || value === undefined) return DEFAULT_CONFIG.buyersToShow;
        const count = Number(value);
        if (!Number.isInteger(count) || count < 1 || count > 10) {
            throw new Error('Buyers to show must be a whole number from 1 to 10.');
        }
        return count;
    }

    function getConfig() {
        return {
            apiKey: String(getStoredValue('tc_torn_api_key', DEFAULT_CONFIG.apiKey) ?? ''),
            minProfitPct: readNumber('tc_min_p_pct', DEFAULT_CONFIG.minProfitPct, 50, 100),
            minRatingPct: readNumber('tc_min_r_pct', DEFAULT_CONFIG.minRatingPct, 0, 100),
            minUpvotes: readNumber('tc_min_up', DEFAULT_CONFIG.minUpvotes, 0, 100),
            consolidationBoost: readNumber('tc_cluster_b', DEFAULT_CONFIG.consolidationBoost, 0, 25),
            activeOnly: readBoolean('tc_active_only', DEFAULT_CONFIG.activeOnly),
            lastActionMinutes: readNumber('tc_last_act_min', DEFAULT_CONFIG.lastActionMinutes, 5, 1440),
            teApiKey: String(getStoredValue('tc_te_api_key', DEFAULT_CONFIG.teApiKey) ?? ''),
            teEnabled: readBoolean('tc_te_enabled', DEFAULT_CONFIG.teEnabled),
            buyersToShow: validateBuyersToShow(getStoredValue('tc_buyers_to_show', DEFAULT_CONFIG.buyersToShow)),
            preferredTraderIds: validatePreferredTraderIds(getStoredValue('tc_preferred_trader_ids', []))
        };
    }

    function saveConfig(config) {
        const values = {
            tc_torn_api_key: String(config.apiKey ?? ''),
            tc_min_p_pct: Number(config.minProfitPct),
            tc_min_r_pct: Number(config.minRatingPct),
            tc_min_up: Number(config.minUpvotes),
            tc_cluster_b: Number(config.consolidationBoost),
            tc_active_only: Boolean(config.activeOnly),
            tc_last_act_min: Number(config.lastActionMinutes),
            tc_te_api_key: String(config.teApiKey ?? ''),
            tc_te_enabled: Boolean(config.teEnabled),
            tc_buyers_to_show: validateBuyersToShow(config.buyersToShow),
            tc_preferred_trader_ids: validatePreferredTraderIds(config.preferredTraderIds)
        };

        Object.entries(values).forEach(([key, value]) => setStoredValue(key, value));
    }

    function isRecord(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    function toPositiveId(value) {
        const id = Number(value);
        return Number.isSafeInteger(id) && id > 0 ? id : null;
    }

    function toNonNegativeNumber(value) {
        const number = Number(value);
        return Number.isFinite(number) && number >= 0 ? number : 0;
    }

    function formatNum(value) {
        return Number(value || 0).toLocaleString('en-US');
    }

    function formatMoney(value) {
        return `$${Number(value || 0).toLocaleString('en-US')}`;
    }

    function getTraderId(trader) {
        return [trader.player_id, trader.user_id, trader.id, trader.trader_id].map(toPositiveId).find(Boolean) ?? null;
    }

    function getTraderName(trader) {
        const name = trader.player_name ?? trader.name ?? trader.username;
        if (typeof name === 'string' && name.trim()) return name.trim();
        const id = getTraderId(trader);
        return id ? `Trader #${id}` : 'Unknown trader';
    }

    function getTraderKey(trader) {
        const id = getTraderId(trader);
        return id ? String(id) : `name:${getTraderName(trader).toLowerCase()}`;
    }

    function formatTimeAgo(timestamp) {
        const value = Number(timestamp);
        if (!Number.isFinite(value) || value <= 0) return 'Unknown';
        const now = Math.floor(Date.now() / 1000);
        const difference = Math.max(0, now - value);
        if (difference < 60) return 'just now';
        if (difference < 3600) return `${Math.floor(difference / 60)}m ago`;
        if (difference < 86400) return `${Math.floor(difference / 3600)}h ago`;
        return `${Math.floor(difference / 86400)}d ago`;
    }

    function getActivityStatus(trader, maxAgeSeconds = 7200) {
        const now = Math.floor(Date.now() / 1000);
        const timestamps = [trader.last_action, trader.last_trade]
            .map(Number)
            .filter((timestamp) => Number.isFinite(timestamp) && timestamp > 0 && timestamp <= now);

        if (timestamps.length === 0) return 'unknown';
        return timestamps.some((timestamp) => now - timestamp <= maxAgeSeconds) ? 'active' : 'inactive';
    }

    function normalizeTrader(rawTrader, source) {
        if (!isRecord(rawTrader)) return null;

        const price = Number(rawTrader.price);
        if (!Number.isFinite(price) || price <= 0) return null;

        const rating = isRecord(rawTrader.rating) ? rawTrader.rating : {};
        const hasRatingNumber = (value) => value !== null && value !== undefined && Number.isFinite(Number(value)) && Number(value) >= 0;
        const hasUpvotes = hasRatingNumber(rating.upvotes);
        const hasTotal = hasRatingNumber(rating.total) && Number(rating.total) >= Number(rating.upvotes);
        const hasDownvotes = hasRatingNumber(rating.downvotes);
        const traderId = getTraderId(rawTrader);
        const traderName = getTraderName(rawTrader);

        if (!traderId && traderName === 'Unknown trader') return null;

        return {
            player_id: traderId,
            player_name: traderName,
            price,
            rating: {
                upvotes: toNonNegativeNumber(rating.upvotes),
                downvotes: toNonNegativeNumber(rating.downvotes),
                total: toNonNegativeNumber(rating.total)
            },
            last_action: toNonNegativeNumber(rawTrader.last_action),
            last_trade: toNonNegativeNumber(rawTrader.last_trade),
            sponsored: rawTrader.sponsored === 1,
            pricelist_updated: toNonNegativeNumber(rawTrader.pricelist_updated),
            reputationKnown: source !== 'tornexchange' && hasUpvotes && (hasTotal || hasDownvotes),
            vote_score: Number.isFinite(Number(rawTrader.vote_score)) ? Number(rawTrader.vote_score) : 0,
            source
        };
    }

    function reportStatus(message) {
        const statusElement = document.getElementById('tc-st-results-status');
        if (!statusElement) return;
        statusElement.textContent = message;
        const guidanceElement = document.getElementById('tc-st-results-guidance');
        if (!guidanceElement) return;
        const guidance = getStatusGuidance(message);
        guidanceElement.textContent = guidance;
        guidanceElement.hidden = !guidance;
    }

    function getStatusGuidance(message) {
        if (/select at least one/i.test(message)) {
            return 'Next: select one or more inventory items, then click Find Best Buyers.';
        }
        if (/api key|settings could not|storage permissions|storage is unavailable/i.test(message)) {
            return 'Next: open API Keys & Settings, verify the required key and storage permissions, then try again.';
        }
        if (/HTTP 429|request cap|too many requests|rate-limit/i.test(message)) {
            return 'Next: wait about one minute, keep this tab open, then try again.';
        }
        if (/network|timed out|HTTP 5\d\d|could not be started|lookup failed|analysis failed|request failed/i.test(message)) {
            return 'Next: check your connection and provider status, wait briefly, then click Find Best Buyers again.';
        }
        if (/No eligible buyers|No buyers matched|no recommendations/i.test(message)) {
            return 'Next: open Marketplace details, then try the optional filters or reload the missing provider data.';
        }
        if (/Analysis complete/i.test(message)) {
            return 'Next: compare the visible buyers and click Start Trade when you are ready.';
        }
        if (/data expired|discarded|selection or settings changed/i.test(message)) {
            return 'Next: click Find Best Buyers to rebuild the results with the current selection.';
        }
        return '';
    }

    function cancelActiveMarketplaceQueue() {
        if (!activeMarketplaceQueue) return false;

        activeMarketplaceQueue.cancelled = true;
        if (activeMarketplaceQueue.wake) activeMarketplaceQueue.wake();
        return true;
    }

    async function startWeav3rRequest(startRequest, queue = null) {
        if (!navigator.locks?.request) {
            throw new Error('Shared Weav3r rate-limit coordination is unavailable. Requests are disabled in this browser.');
        }

        try {
            return await navigator.locks.request(WEAV3R_REQUEST_STORAGE_KEY, () => {
                if (queue?.cancelled) return { cancelled: true };

                let requestTimes;
                const now = Date.now();
                try {
                    const stored = localStorage.getItem(WEAV3R_REQUEST_STORAGE_KEY);
                    requestTimes = stored === null ? [] : JSON.parse(stored);
                    if (!Array.isArray(requestTimes) || !requestTimes.every((time) => Number.isSafeInteger(time) && time >= 0)) {
                        throw new Error('Invalid request history');
                    }
                    requestTimes = requestTimes.filter((time) => now - time < WEAV3R_REQUEST_WINDOW_MS).sort((a, b) => a - b);
                    if (requestTimes.length >= WEAV3R_REQUEST_LIMIT_PER_WINDOW) {
                        return { waitMs: Math.max(1, WEAV3R_REQUEST_WINDOW_MS - (now - requestTimes[0])) };
                    }
                    requestTimes.push(now);
                    localStorage.setItem(WEAV3R_REQUEST_STORAGE_KEY, JSON.stringify(requestTimes));
                } catch {
                    throw new Error('Shared Weav3r rate-limit storage is unavailable or invalid. Requests are disabled.');
                }

                return { request: startRequest() };
            });
        } catch (error) {
            if (error instanceof Error && error.message.startsWith('Shared Weav3r rate-limit')) throw error;
            throw new Error('Shared Weav3r rate-limit coordination failed. Requests are disabled.');
        }
    }

    async function waitForWeav3rRequestSlot(queue, statusElement, startRequest) {
        while (!queue.cancelled) {
            const result = await startWeav3rRequest(startRequest, queue);
            if (result.cancelled) return null;
            if (result.request) return result;

            const { waitMs } = result;
            if (statusElement) {
                statusElement.textContent =
                    `Smart Trader's 10-request Weav3r cap is reached. The next lookup can start in ${Math.ceil(waitMs / 1000)}s. ` +
                    'Click Stop Search to cancel.';
            }
            queue.waitingForRateLimit = true;
            await new Promise((resolve) => {
                let timerId = setTimeout(() => {
                    timerId = null;
                    queue.wake = null;
                    resolve();
                }, waitMs);
                queue.wake = () => {
                    if (timerId !== null) clearTimeout(timerId);
                    timerId = null;
                    queue.wake = null;
                    resolve();
                };
            });
            queue.waitingForRateLimit = false;
        }

        return null;
    }

    function cancelActiveTornStatusRequests() {
        [...activeTornStatusRequests].forEach((cancelRequest) => cancelRequest());
    }

    function invalidateCurrentAnalysis(message = '', preserveDisplayed = false) {
        cancelActiveMarketplaceQueue();
        if (analysisRunning) {
            analysisGeneration += 1;
            cancelActiveTornStatusRequests();
        }
        const cardsDeck = document.getElementById('tc-st-cards-deck');
        if (!preserveDisplayed && cardsDeck?.children.length > 0) {
            if (analysisExpiryTimer !== null) clearTimeout(analysisExpiryTimer);
            analysisExpiryTimer = null;
            analysisExpiresAt = Infinity;
            cardsDeck.replaceChildren();
            appendAnalysisMessage(cardsDeck, 'Analysis inputs changed. Run Find Best Buyers again.');
        }
        if (message) reportStatus(message);
    }

    function httpGet(url, provider, timeoutMs = REQUEST_TIMEOUT_MS, activeRequests = null, { allowArray = false, nocache = false } = {}) {
        if (typeof GM_xmlhttpRequest !== 'function') {
            return Promise.reject(new Error(`${provider} requests are unavailable in this userscript manager.`));
        }

        return new Promise((resolve, reject) => {
            let requestHandle;
            const cancelRequest = () => {
                if (requestHandle && typeof requestHandle.abort === 'function') {
                    requestHandle.abort();
                }
            };
            const cleanup = () => {
                if (activeRequests) activeRequests.delete(cancelRequest);
            };
            if (timeoutMs <= 0) {
                reject(new Error(`${provider} request deadline was reached.`));
                return;
            }
            if (activeRequests) activeRequests.add(cancelRequest);

            try {
                requestHandle = GM_xmlhttpRequest({
                    method: 'GET',
                    url,
                    nocache,
                    timeout: timeoutMs,
                    headers: { Accept: 'application/json' },
                    onload: (response) => {
                        cleanup();
                        const status = Number(response.status);
                        if (!Number.isInteger(status) || status < 200 || status >= 300) {
                            reject(new Error(`${provider} returned HTTP ${Number.isInteger(status) ? status : 'an invalid status'}.`));
                            return;
                        }

                        try {
                            const data = JSON.parse(response.responseText);
                            if (!isRecord(data) && !(allowArray && Array.isArray(data))) {
                                throw new Error('Expected a JSON object.');
                            }
                            resolve(data);
                        } catch {
                            reject(new Error(`${provider} returned an invalid JSON response.`));
                        }
                    },
                    onerror: () => {
                        cleanup();
                        reject(new Error(`${provider} network request failed.`));
                    },
                    ontimeout: () => {
                        cleanup();
                        reject(new Error(`${provider} request timed out.`));
                    },
                    onabort: () => {
                        cleanup();
                        reject(new Error(`${provider} request was cancelled.`));
                    }
                });
            } catch {
                cleanup();
                reject(new Error(`${provider} request could not be started.`));
            }
        });
    }

    function reserveTornApiRequestSlot() {
        const now = Date.now();
        while (tornApiRequestTimes.length > 0 && now - tornApiRequestTimes[0] >= TORN_REQUEST_WINDOW_MS) {
            tornApiRequestTimes.shift();
        }
        if (tornApiRequestTimes.length >= TORN_REQUEST_LIMIT_PER_WINDOW) return false;
        tornApiRequestTimes.push(now);
        return true;
    }

    async function verifyTraderLiveStatus(playerId, apiKey, runStatusCache, deadlineAt = Date.now() + TORN_STATUS_ANALYSIS_DEADLINE_MS) {
        const localResult = runStatusCache.get(playerId);
        if (localResult) return localResult;

        const cached = traderTornStatusCache.get(playerId);
        if (cached && Date.now() - cached.timestamp < TORN_STATUS_CACHE_TTL_MS) {
            runStatusCache.set(playerId, cached);
            return cached;
        }

        if (!apiKey) {
            return { state: 'unknown', error: 'Add a Torn Public API key to verify live status.' };
        }
        if (!/^[A-Za-z0-9]{16}$/.test(apiKey)) {
            return { state: 'unknown', error: 'The Torn API key must contain 16 letters or numbers.' };
        }
        if (tornApiDisabledReason) {
            return { state: 'unknown', error: tornApiDisabledReason };
        }
        if (Date.now() < tornApiCooldownUntil) {
            return { state: 'unknown', error: 'Torn API is temporarily limiting requests; try again after one minute.' };
        }
        const remainingTimeMs = deadlineAt - Date.now();
        if (remainingTimeMs <= 0) {
            return { state: 'unknown', error: 'Torn status checks exceeded the analysis time limit.' };
        }
        if (!reserveTornApiRequestSlot()) {
            return { state: 'unknown', error: 'The local Torn API request limit was reached; try again later.' };
        }

        const requestCredentialRevision = tornCredentialRevision;
        const query = new URLSearchParams({ selections: 'profile', key: apiKey });
        const url = `https://api.torn.com/user/${playerId}?${query.toString()}`;

        try {
            const response = await httpGet(url, 'Torn API', Math.min(REQUEST_TIMEOUT_MS, remainingTimeMs), activeTornStatusRequests);
            if (isRecord(response.error)) {
                const code = Number(response.error.code);
                const error = new Error(`Torn API error code ${code || 'unknown'}.`);
                error.code = code;
                throw error;
            }

            const state = response.status?.state;
            if (
                typeof state !== 'string' ||
                !['okay', 'hospital', 'jail', 'federal', 'traveling', 'abroad'].includes(state.toLowerCase())
            ) {
                throw new Error('Torn API response did not include a valid player status.');
            }

            if (requestCredentialRevision !== tornCredentialRevision) {
                throw new Error('The Torn API key changed during the status check.');
            }

            const result = {
                state: ['traveling', 'abroad'].includes(state.toLowerCase()) ? 'traveling' : 'in_torn',
                online: ['online', 'idle', 'offline'].includes(String(response.last_action?.status).toLowerCase())
                    ? response.last_action.status.toLowerCase()
                    : 'unknown',
                timestamp: Date.now()
            };
            traderTornStatusCache.set(playerId, result);
            runStatusCache.set(playerId, result);
            return result;
        } catch (error) {
            if ([2, 10, 13, 16].includes(error.code)) {
                tornApiDisabledReason = `Torn API key error ${error.code}; edit the key before retrying.`;
            } else if (error.code === 5 || error.code === 8) {
                tornApiCooldownUntil = Date.now() + TORN_REQUEST_WINDOW_MS;
            }

            const result = { state: 'unknown', error: error.message };
            runStatusCache.set(playerId, result);
            return result;
        }
    }

    async function fetchWeav3rTraders(itemId) {
        if (!toPositiveId(itemId)) throw new Error('Invalid item ID for Weav3r lookup.');

        const url = `https://weav3r.dev/api/marketplace/${itemId}/traders`;
        const response = await httpGet(url, 'Weav3r', REQUEST_TIMEOUT_MS, null, { nocache: true });
        if (!Array.isArray(response.traders)) {
            throw new Error('Weav3r response did not include a traders list.');
        }

        const traders = response.traders.map((trader) => {
            const normalized = normalizeTrader(trader, 'weav3r');
            if (!normalized) throw new Error('Weav3r returned an invalid trader record.');
            return normalized;
        });
        if (response.item_id !== undefined && toPositiveId(response.item_id) !== Number(itemId)) {
            throw new Error('Weav3r returned offers for a different item.');
        }
        return {
            traders,
            totalCount: Number.isSafeInteger(response.total_count) && response.total_count >= 0 ? response.total_count : null,
            generatedAt: toNonNegativeNumber(response.generated_at)
        };
    }

    async function fetchWeav3rPricelist(traderId) {
        if (!toPositiveId(traderId)) throw new Error('Invalid trader ID for Weav3r pricelist lookup.');

        const url = `https://weav3r.dev/api/pricelist/${traderId}`;
        const response = await httpGet(url, 'Weav3r', REQUEST_TIMEOUT_MS, null, { allowArray: true });
        if (!Array.isArray(response)) {
            throw new Error('Weav3r pricelist response was not a list.');
        }

        const prices = new Map();
        response.forEach((entry) => {
            if (!isRecord(entry)) throw new Error('Weav3r returned an invalid pricelist entry.');
            // Negative item IDs are item sets, which cannot be matched to inventory items.
            const itemId = toPositiveId(entry.itemId);
            const price = Number(entry.buyPrice);
            if (!itemId || !Number.isFinite(price) || price <= 0) return;
            const bulkThreshold = toPositiveId(entry.bulkThreshold);
            const bulkBuyPrice = Number(entry.bulkBuyPrice);
            const quote = {
                price,
                bulkThreshold,
                bulkBuyPrice: Number.isFinite(bulkBuyPrice) && bulkBuyPrice > 0 ? bulkBuyPrice : null
            };
            if (!prices.has(itemId) || price > prices.get(itemId).price) prices.set(itemId, quote);
        });
        return prices;
    }

    async function fetchAllTornExchangeListings(teApiKey) {
        if (!teApiKey) throw new Error('Enter a TornExchange API key before loading listings.');

        const query = new URLSearchParams({ key: teApiKey });
        const response = await httpGet(`https://tornexchange.com/api/all_best_listings?${query}`, 'TornExchange');
        if (response.status !== 'success' || !isRecord(response.data)) {
            throw new Error('TornExchange returned an invalid listings response.');
        }
        return response.data;
    }

    function getTornExchangeTraders(listings, itemId) {
        const itemData = listings[String(itemId)];
        if (itemData === undefined) return [];
        if (!isRecord(itemData) || !Array.isArray(itemData.traders)) {
            throw new Error('TornExchange returned an invalid trader list for this item.');
        }

        return itemData.traders.map((entry) => {
            if (!isRecord(entry)) throw new Error('TornExchange returned an invalid trader record.');
            const voteScore = Number(entry.vote_score);
            if (!Number.isFinite(voteScore)) throw new Error('TornExchange returned an invalid vote score.');

            const normalized = normalizeTrader(
                {
                    trader_id: entry.trader_id,
                    player_name: entry.trader,
                    price: entry.price,
                    vote_score: voteScore,
                    rating: {}
                },
                'tornexchange'
            );
            if (!normalized) throw new Error('TornExchange returned an invalid trader record.');
            return normalized;
        });
    }

    function mergeTraderSources(weav3rTraders, tornExchangeTraders) {
        return [...weav3rTraders, ...tornExchangeTraders];
    }

    function isFreshMarketplaceResult(result, lifetime = WEAV3R_CACHE_TTL_MS) {
        const age = Date.now() - result?.timestamp;
        return result?.status === 'success' && age >= 0 && age < lifetime;
    }

    function isUsableMarketplaceResult(result, lifetime = WEAV3R_CACHE_TTL_MS) {
        if (!isFreshMarketplaceResult(result, lifetime)) return false;
        if (!(result?.generatedAt > 0)) return true;
        const generatedAge = Date.now() - result.generatedAt * 1000;
        return generatedAge >= 0 && generatedAge < MARKETPLACE_PROVIDER_MAX_AGE_MS;
    }

    function getFreshnessDeadline(result, lifetime = WEAV3R_CACHE_TTL_MS) {
        if (!isUsableMarketplaceResult(result, lifetime)) return Infinity;
        return result.timestamp + lifetime;
    }

    function getSharedMarketplaceCacheKey(type, id = 'all') {
        return `${SHARED_MARKETPLACE_CACHE_PREFIX}${type}_${id}`;
    }

    function readSharedMarketplaceCache(key) {
        try {
            const rawValue = localStorage.getItem(key);
            if (rawValue === null) return null;
            const value = JSON.parse(rawValue);
            return isRecord(value) ? value : null;
        } catch {
            console.warn('[Smart Trader] Shared marketplace cache could not be read; using this tab only.');
            return null;
        }
    }

    function writeSharedMarketplaceCache(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch {
            console.warn('[Smart Trader] Shared marketplace cache could not be saved; using this tab only.');
        }
    }

    function hydrateWeav3rItemCache(itemId) {
        const cached = readSharedMarketplaceCache(getSharedMarketplaceCacheKey('weav3r_item', itemId));
        if (!isFreshMarketplaceResult(cached) || !Array.isArray(cached.traders)) return null;
        const traders = cached.traders.map((trader) => normalizeTrader(trader, 'weav3r'));
        if (traders.some((trader) => !trader)) return null;
        const restored = { ...cached, traders };
        const existing = weav3rResults.get(itemId);
        const existingSuccessful = getLastSuccessfulResult(existing);
        if (
            existing &&
            (existing.timestamp >= cached.timestamp || existingSuccessful?.timestamp >= cached.timestamp)
        ) {
            return existing;
        }
        weav3rResults.set(itemId, restored);
        return restored;
    }

    function hydrateWeav3rPricelistCache(traderId) {
        const cached = readSharedMarketplaceCache(getSharedMarketplaceCacheKey('weav3r_pricelist', traderId));
        if (!isFreshMarketplaceResult(cached) || !Array.isArray(cached.prices)) return null;
        const prices = new Map(cached.prices);
        if (
            ![...prices.entries()].every(
                ([storedItemId, quote]) =>
                    toPositiveId(storedItemId) &&
                    isRecord(quote) &&
                    Number.isFinite(Number(quote.price)) &&
                    Number(quote.price) > 0
            )
        ) {
            return null;
        }
        const restored = { ...cached, prices };
        const existing = preferredPricelists.get(traderId);
        const existingSuccessful = getLastSuccessfulResult(existing);
        if (
            existing &&
            (existing.timestamp >= restored.timestamp || existingSuccessful?.timestamp >= restored.timestamp)
        ) {
            return existing;
        }
        preferredPricelists.set(traderId, restored);
        return restored;
    }

    function hydrateTornExchangeCache() {
        const cached = readSharedMarketplaceCache(getSharedMarketplaceCacheKey('tornexchange'));
        if (!isFreshMarketplaceResult(cached, TE_BULK_CACHE_TTL_MS) || !isRecord(cached.data)) return null;
        const existingSuccessful = getLastSuccessfulResult(teBulkState);
        if (
            teBulkState.timestamp >= cached.timestamp ||
            (existingSuccessful && existingSuccessful.timestamp >= cached.timestamp)
        ) {
            return teBulkState;
        }
        teBulkState = cached;
        return cached;
    }

    function hydrateSharedMarketplaceCaches(items, config) {
        items.forEach((item) => hydrateWeav3rItemCache(item.id));
        config.preferredTraderIds.forEach((traderId) => hydrateWeav3rPricelistCache(traderId));
        if (config.teEnabled) hydrateTornExchangeCache();
    }

    function persistWeav3rItemCache(itemId, result) {
        if (isFreshMarketplaceResult(result)) {
            writeSharedMarketplaceCache(getSharedMarketplaceCacheKey('weav3r_item', itemId), result);
        }
    }

    function persistWeav3rPricelistCache(traderId, result) {
        if (!isFreshMarketplaceResult(result) || !(result.prices instanceof Map)) return;
        writeSharedMarketplaceCache(getSharedMarketplaceCacheKey('weav3r_pricelist', traderId), {
            ...result,
            prices: [...result.prices.entries()]
        });
    }

    function persistTornExchangeCache(result) {
        if (isFreshMarketplaceResult(result, TE_BULK_CACHE_TTL_MS)) {
            writeSharedMarketplaceCache(getSharedMarketplaceCacheKey('tornexchange'), result);
        }
    }

    function removeSharedMarketplaceCache(key) {
        try {
            localStorage.removeItem(key);
            return true;
        } catch {
            console.warn('[Smart Trader] Shared marketplace cache could not be cleared; current-tab data will still be cleared.');
            return false;
        }
    }

    function getSelectedItemIds() {
        return [...new Set([...selectedItems.values()].map((item) => item.id))];
    }

    function clearSelectedMarketplaceCache() {
        const itemIds = getSelectedItemIds();
        itemIds.forEach((itemId) => {
            removeSharedMarketplaceCache(getSharedMarketplaceCacheKey('weav3r_item', itemId));
            weav3rResults.delete(itemId);
        });
        invalidateCurrentAnalysis();
        return itemIds.length;
    }

    function clearAllMarketplaceCache() {
        const cacheKeys = [];
        try {
            for (let index = 0; index < localStorage.length; index += 1) {
                const key = localStorage.key(index);
                if (key?.startsWith(SHARED_MARKETPLACE_CACHE_PREFIX)) cacheKeys.push(key);
            }
        } catch {
            console.warn('[Smart Trader] Marketplace cache keys could not be listed; known current-tab entries will be cleared.');
            weav3rResults.forEach((result, itemId) => {
                cacheKeys.push(getSharedMarketplaceCacheKey('weav3r_item', itemId));
            });
            preferredPricelists.forEach((result, traderId) => {
                cacheKeys.push(getSharedMarketplaceCacheKey('weav3r_pricelist', traderId));
            });
            cacheKeys.push(getSharedMarketplaceCacheKey('tornexchange'));
        }
        [...new Set(cacheKeys)].forEach((key) => removeSharedMarketplaceCache(key));
        weav3rResults.clear();
        preferredPricelists.clear();
        teBulkState = { status: 'idle', data: null, timestamp: 0, error: '' };
        invalidateCurrentAnalysis();
        return cacheKeys.length;
    }

    function sanitizeDiagnosticText(value) {
        return String(value ?? '')
            .replace(/https?:\/\/\S+/gi, '[url removed]')
            .replace(/((?:key|token)=)[^&\s]+/gi, '$1[redacted]')
            .replace(/\b[A-Za-z0-9]{16}\b/g, '[redacted]');
    }

    function getRelativeAgeSeconds(timestamp) {
        const age = Date.now() - Number(timestamp);
        return Number.isFinite(age) && age >= 0 ? Math.floor(age / 1000) : null;
    }

    function buildMarketplaceDiagnostics() {
        const config = getConfig();
        const itemIds = getSelectedItemIds();
        const selectedItemDetails = new Map();
        selectedItems.forEach((item) => {
            const existing = selectedItemDetails.get(item.id) ?? { id: item.id, name: item.name, quantity: 0 };
            existing.quantity += item.sellQty;
            selectedItemDetails.set(item.id, existing);
        });
        let requestTimes = [];
        try {
            const stored = JSON.parse(localStorage.getItem(WEAV3R_REQUEST_STORAGE_KEY) ?? '[]');
            if (Array.isArray(stored)) {
                const now = Date.now();
                requestTimes = stored.filter((timestamp) => Number.isSafeInteger(timestamp) && now - timestamp < WEAV3R_REQUEST_WINDOW_MS);
            }
        } catch {
            requestTimes = [];
        }

        return {
            createdAt: new Date().toISOString(),
            selection: [...selectedItemDetails.values()],
            sources: {
                tornExchangeEnabled: config.teEnabled,
                preferredTraderCount: config.preferredTraderIds.length
            },
            items: itemIds.map((itemId) => {
                const result = weav3rResults.get(itemId);
                const previous = getLastSuccessfulResult(result);
                return {
                    id: itemId,
                    status: result?.status ?? 'missing',
                    receivedAgeSeconds: getRelativeAgeSeconds(previous?.timestamp),
                    providerAgeSeconds:
                        previous?.generatedAt > 0 ? getRelativeAgeSeconds(previous.generatedAt * 1000) : null,
                    traderCount: Array.isArray(previous?.traders) ? previous.traders.length : 0,
                    error: sanitizeDiagnosticText(result?.error)
                };
            }),
            preferredPricelists: config.preferredTraderIds.map((traderId) => {
                const result = preferredPricelists.get(traderId);
                const previous = getLastSuccessfulResult(result);
                return {
                    traderId,
                    status: result?.status ?? 'missing',
                    receivedAgeSeconds: getRelativeAgeSeconds(previous?.timestamp),
                    itemCount: previous?.prices instanceof Map ? previous.prices.size : 0,
                    error: sanitizeDiagnosticText(result?.error)
                };
            }),
            tornExchange: {
                status: config.teEnabled ? teBulkState.status : 'disabled',
                receivedAgeSeconds: getRelativeAgeSeconds(getLastSuccessfulResult(teBulkState)?.timestamp),
                error: sanitizeDiagnosticText(teBulkState.error)
            },
            weav3rRequestsInRollingMinute: requestTimes.length,
            requestsInFlight: marketplaceRequestsInFlight.size
        };
    }

    async function copyMarketplaceDiagnostics() {
        if (!navigator.clipboard?.writeText) {
            throw new Error('Clipboard access is unavailable in this browser.');
        }
        await navigator.clipboard.writeText(JSON.stringify(buildMarketplaceDiagnostics(), null, 2));
    }

    function clearFailedMarketplaceResults(itemIds) {
        itemIds.forEach((itemId) => {
            const result = weav3rResults.get(itemId);
            if (!result || !isFreshMarketplaceResult(result)) {
                removeSharedMarketplaceCache(getSharedMarketplaceCacheKey('weav3r_item', itemId));
            }
        });
    }

    async function retryFailedSelectedItems() {
        const selectedIds = getSelectedItemIds();
        const failedIds = selectedIds.filter((itemId) => !isFreshMarketplaceResult(weav3rResults.get(itemId)));
        if (selectedIds.length === 0) {
            reportStatus('Select at least one inventory item before retrying marketplace data.');
            return;
        }
        let config;
        try {
            config = getConfig();
        } catch (error) {
            reportStatus(`Could not read settings for the retry: ${error.message}`);
            return;
        }
        const failedPreferred = config.preferredTraderIds.filter(
            (traderId) => !isFreshMarketplaceResult(preferredPricelists.get(traderId))
        );
        const failedTornExchange =
            config.teEnabled && Boolean(config.teApiKey) && !isFreshMarketplaceResult(teBulkState, TE_BULK_CACHE_TTL_MS);
        if (failedIds.length === 0 && failedPreferred.length === 0 && !failedTornExchange) {
            reportStatus('No failed or expired selected data needs a retry. Run Find Best Buyers to reuse fresh results.');
            return;
        }
        clearFailedMarketplaceResults(failedIds);
        await runBuyerAnalysis();
    }

    async function refreshSelectedMarketplaceItems() {
        if (getSelectedItemIds().length === 0) {
            reportStatus('Select at least one inventory item before refreshing its marketplace data.');
            return;
        }
        const count = clearSelectedMarketplaceCache();
        reportStatus(`Cleared ${count} selected item cache(s). Refreshing marketplace data now.`);
        await runBuyerAnalysis();
    }

    async function withMarketplaceLookupLock(requestId, action) {
        if (!navigator.locks?.request) return action();
        return navigator.locks.request(`${SHARED_MARKETPLACE_CACHE_PREFIX}lookup_${requestId}`, action);
    }

    function scheduleAnalysisExpiry(deadline) {
        if (!Number.isFinite(deadline) || deadline >= analysisExpiresAt) return;
        if (analysisExpiryTimer !== null) clearTimeout(analysisExpiryTimer);
        analysisExpiresAt = deadline;
        const expire = () => {
            const remaining = analysisExpiresAt - Date.now();
            if (remaining > 0) {
                analysisExpiryTimer = setTimeout(expire, remaining);
                return;
            }
            analysisExpiryTimer = null;
            analysisExpiresAt = Infinity;
            const cardsDeck = document.getElementById('tc-st-cards-deck');
            if (cardsDeck) {
                cardsDeck.replaceChildren();
                appendAnalysisMessage(
                    cardsDeck,
                    'Loaded data expired. Run Find Best Buyers to refresh data; stale estimates are not recommendations.'
                );
            }
            reportStatus('Loaded data expired. No request was made; Find Best Buyers refreshes stale data after you click.');
        };
        expire();
    }

    function getLastSuccessfulResult(result) {
        return result?.status === 'success' ? result : result?.previous;
    }

    function getItemTraders(itemId, config) {
        const weav3rResult = weav3rResults.get(itemId);
        const weav3rTraders = isUsableMarketplaceResult(weav3rResult) ? weav3rResult.traders : [];
        const tornExchangeTraders = [];
        const errors = [];
        const notes = [];
        const staleOffers = [];
        const previous = getLastSuccessfulResult(weav3rResult);

        if (!weav3rResult) {
            errors.push('Weav3r offers have not been loaded for this item.');
        } else if (weav3rResult.status === 'error') {
            errors.push(`Weav3r: ${weav3rResult.error}`);
        } else if (!isUsableMarketplaceResult(weav3rResult)) {
            errors.push('Weav3r offers are too old to recommend; the provider may not yet have newer data.');
        } else if (weav3rTraders.length === 0) {
            notes.push('Weav3r returned no offers for this item.');
        } else if (weav3rResult.generatedAt > 0 && Date.now() - weav3rResult.generatedAt * 1000 >= WEAV3R_CACHE_TTL_MS) {
            notes.push(
                `Weav3r's provider snapshot was generated ${formatTimeAgo(weav3rResult.generatedAt)}; confirm the final price with the buyer.`
            );
        }
        if (previous && !isUsableMarketplaceResult(weav3rResult)) {
            staleOffers.push(...previous.traders);
        }
        if (previous) {
            const organicIds = new Set(
                previous.traders
                    .filter((trader) => !trader.sponsored)
                    .map(getTraderId)
                    .filter(Boolean)
            );
            if (previous.totalCount === null || previous.totalCount === undefined) {
                errors.push('Weav3r candidate coverage is unknown.');
            } else if (previous.totalCount > organicIds.size) {
                errors.push('Weav3r results may be truncated; not all eligible buyers were loaded.');
            }
        }

        if (config.teEnabled) {
            if (!config.teApiKey) {
                errors.push('TornExchange is enabled, but no API key is configured.');
            } else if (teBulkState.status === 'error') {
                errors.push(`TornExchange: ${teBulkState.error}`);
            } else if (!isUsableMarketplaceResult(teBulkState, TE_BULK_CACHE_TTL_MS)) {
                errors.push('TornExchange listings have not been loaded or have expired.');
            } else {
                try {
                    tornExchangeTraders.push(...getTornExchangeTraders(teBulkState.data, itemId));
                    if (tornExchangeTraders.length === 0) notes.push('TornExchange returned no offers for this item.');
                } catch (error) {
                    errors.push(`TornExchange: ${error.message}`);
                }
            }
            const tePrevious = getLastSuccessfulResult(teBulkState);
            if (tePrevious && !isUsableMarketplaceResult(teBulkState, TE_BULK_CACHE_TTL_MS)) {
                try {
                    staleOffers.push(...getTornExchangeTraders(tePrevious.data, itemId));
                } catch (error) {
                    errors.push(`TornExchange stale data: ${error.message}`);
                }
            }
            if (tornExchangeTraders.length > 0) {
                errors.push('TornExchange exposes at most three buyers per item; vote counts and activity may be unavailable.');
            }
        }

        return {
            traders: mergeTraderSources(weav3rTraders, tornExchangeTraders),
            bestObservedPrice: [...weav3rTraders, ...tornExchangeTraders].reduce((maximum, trader) => Math.max(maximum, trader.price), 0),
            staleOffers,
            receivedAt: previous?.timestamp,
            generatedAt: previous?.generatedAt,
            teReceivedAt: config.teEnabled ? getLastSuccessfulResult(teBulkState)?.timestamp : undefined,
            errors,
            notes
        };
    }

    function meetsReputationFilters(trader, config) {
        if (trader.reputationKnown === false && (config.minUpvotes > 0 || config.minRatingPct > 0)) return false;
        const { upvotes, downvotes } = trader.rating;
        const total = trader.rating.total || upvotes + downvotes;
        const ratingPct = total > 0 ? (upvotes / total) * 100 : 0;
        return upvotes >= config.minUpvotes && ratingPct >= config.minRatingPct;
    }

    async function groupTradesAsync(items, traderMap, config, onStatusUpdate, runStatusCache = new Map()) {
        const trades = {};
        const eligibleByItem = new Map();
        const unassigned = [];
        const maxAgeSec = (config.lastActionMinutes || 120) * 60;
        const deadlineAt = Date.now() + TORN_STATUS_ANALYSIS_DEADLINE_MS;
        const statusErrors = new Set();
        let unknownActivityCount = 0;
        const generation = analysisGeneration;

        const orderedItems = [...items].sort((left, right) => left.id - right.id);
        for (const item of orderedItems) {
            if (generation !== analysisGeneration) break;
            const available = traderMap[item.id]?.traders ?? [];
            if (config.activeOnly) {
                unknownActivityCount += available.filter((trader) => getActivityStatus(trader, maxAgeSec) === 'unknown').length;
            }
            const reputableList = available.filter((trader) => trader.price > 0 && meetsReputationFilters(trader, config));
            const benchmarkPool = reputableList.length > 0 ? reputableList : available;
            const maxPrice = benchmarkPool.reduce((maximum, trader) => Math.max(maximum, trader.price), 0);
            const preliminaryCandidates = available.filter((trader) => {
                if (!getTraderId(trader)) {
                    statusErrors.add('Some marketplace trader records had no valid Torn player ID and could not be verified.');
                    return false;
                }
                if (trader.reputationKnown === false && (config.minUpvotes > 0 || config.minRatingPct > 0)) {
                    statusErrors.add('Some source observations lacked the vote counts required by the reputation filters.');
                    return false;
                }
                if (trader.price <= 0) return false;
                if (config.activeOnly && getActivityStatus(trader, maxAgeSec) !== 'active') return false;

                const priceRatingPct = maxPrice > 0 ? (trader.price / maxPrice) * 100 : 0;
                if (priceRatingPct < config.minProfitPct) return false;
                return meetsReputationFilters(trader, config);
            });

            if (preliminaryCandidates.length === 0) {
                unassigned.push(item);
                continue;
            }

            const rankedCandidates = preliminaryCandidates
                .map((trader) => {
                    const key = getTraderKey(trader);
                    const effectivePrice = trades[key] ? trader.price * (1 + config.consolidationBoost / 100) : trader.price;
                    return { trader, effectivePrice };
                })
                .sort((left, right) => right.effectivePrice - left.effectivePrice || compareTraderOffers(left.trader, right.trader));

            let bestTrader = null;
            const eligible = [];
            if (!config.activeOnly) {
                bestTrader = rankedCandidates[0]?.trader ?? null;
                eligible.push(...preliminaryCandidates);
            } else {
                const candidatesWithIds = rankedCandidates.map(({ trader }) => trader);

                for (let index = 0; index < candidatesWithIds.length; index += TORN_STATUS_CONCURRENCY) {
                    if (generation !== analysisGeneration) break;
                    const batch = candidatesWithIds.slice(index, index + TORN_STATUS_CONCURRENCY);
                    if (onStatusUpdate) {
                        onStatusUpdate(`Checking Torn status for ${batch.length} candidate trader(s)...`);
                    }
                    const ids = [...new Set(batch.map(getTraderId))];
                    const results = await Promise.all(
                        ids.map((id) => verifyTraderLiveStatus(id, config.apiKey, runStatusCache, deadlineAt))
                    );
                    const statuses = batch.map((trader) => results[ids.indexOf(getTraderId(trader))]);

                    statuses.forEach((status) => {
                        if (status.state === 'unknown' && status.error) statusErrors.add(status.error);
                    });
                    eligible.push(...batch.filter((trader, batchIndex) => statuses[batchIndex].state === 'in_torn'));
                }
                bestTrader = eligible[0] ?? null;
            }
            eligibleByItem.set(item.id, eligible);

            if (bestTrader) {
                const key = getTraderKey(bestTrader);
                if (!trades[key]) {
                    trades[key] = { trader: bestTrader, items: [], total: 0 };
                }
                const entry = makeRankedTradeEntry(item, bestTrader, maxPrice);
                trades[key].items.push(entry);
                trades[key].total += entry.totalPrice;
            } else {
                unassigned.push(item);
            }
        }

        return {
            grouped: Object.values(trades).sort((a, b) => b.total - a.total),
            ...rankBuyerAlternatives(orderedItems, eligibleByItem),
            unassigned,
            statusErrors: Array.from(statusErrors),
            unknownActivityCount
        };
    }

    function compareTraderOffers(left, right) {
        return (
            right.price - left.price || getTraderId(left) - getTraderId(right) || String(left.source).localeCompare(String(right.source))
        );
    }

    function makeRankedTradeEntry(item, trader, maxPrice) {
        const diffCashUnit = trader.price - maxPrice;
        const diffPct = maxPrice > 0 ? (diffCashUnit / maxPrice) * 100 : 0;
        return {
            item,
            trader,
            unitPrice: trader.price,
            maxPrice,
            diffCashUnit,
            diffCashTotal: diffCashUnit * item.sellQty,
            diffPct,
            isBestFit: diffCashUnit >= 0 || Math.abs(diffPct) < 0.05,
            totalPrice: trader.price * item.sellQty
        };
    }

    function rankBuyerAlternatives(items, eligibleByItem) {
        const baskets = new Map();
        const perItem = new Map();
        const perItemUnassigned = [];
        items.forEach((item) => {
            const offers = [...(eligibleByItem.get(item.id) ?? [])].sort(compareTraderOffers);
            const best = offers[0];
            if (!best) perItemUnassigned.push(item);
            const seenIds = new Set();
            offers.forEach((trader) => {
                const id = getTraderId(trader);
                if (seenIds.has(id)) return;
                seenIds.add(id);
                const entry = makeRankedTradeEntry(item, trader, best.price);
                const basket = baskets.get(id) ?? { trader, items: [], total: 0 };
                baskets.set(id, { ...basket, items: [...basket.items, entry], total: basket.total + entry.totalPrice });
            });
            if (best) {
                const id = getTraderId(best);
                const entry = makeRankedTradeEntry(item, best, best.price);
                const trade = perItem.get(id) ?? { trader: best, items: [], total: 0 };
                perItem.set(id, { ...trade, items: [...trade.items, entry], total: trade.total + entry.totalPrice });
            }
        });
        const compareTotals = (left, right) => right.total - left.total || getTraderId(left.trader) - getTraderId(right.trader);
        const rankedBaskets = [...baskets.values()].sort(compareTotals);
        const perItemGrouped = [...perItem.values()].sort(compareTotals);
        return {
            baskets: rankedBaskets.filter((basket) => basket.items.length === items.length),
            partialBaskets: rankedBaskets.filter((basket) => basket.items.length !== items.length),
            perItemGrouped,
            perItemUnassigned,
            perItemTotal: perItemGrouped.reduce((total, trade) => total + trade.total, 0)
        };
    }

    // ==========================================
    // FLAT TORN NATIVE CSS
    // ==========================================
    function injectStyles() {
        const css = `
            #tc-native-smart-trader {
                background: #333333 !important;
                border: 1px solid #333333 !important;
                border-radius: 4px !important;
                margin: 8px 0 12px 0 !important;
                padding: 10px 14px !important;
                font-family: Arial, Helvetica, sans-serif !important;
                color: #cccccc !important;
                box-sizing: border-box !important;
                width: 100% !important;
                box-shadow: none !important;
                position: relative !important;
            }
            .tc-st-topbar {
                display: flex !important;
                justify-content: space-between !important;
                align-items: center !important;
                flex-wrap: wrap !important;
                gap: 8px !important;
            }
            .tc-st-actions {
                display: flex !important;
                flex-wrap: wrap !important;
                gap: 6px !important;
                align-items: center !important;
            }
            .tc-st-heading {
                font-size: 13px !important;
                font-weight: bold !important;
                color: #ffffff !important;
                display: flex !important;
                align-items: center !important;
                gap: 8px !important;
                font-family: Arial, Helvetica, sans-serif !important;
                text-shadow: none !important;
            }
            .tc-st-pill {
                background: #19385c !important;
                border: 1px solid #28547f !important;
                color: #8bbcef !important;
                font-size: 11px !important;
                padding: 1px 8px !important;
                border-radius: 10px !important;
                font-weight: bold !important;
            }
            .tc-st-quick-start {
                display: flex !important;
                flex-wrap: wrap !important;
                gap: 4px 12px !important;
                margin-top: 8px !important;
                padding: 7px 9px !important;
                border: 1px solid #4a4a4a !important;
                border-radius: 3px !important;
                background: #262626 !important;
                color: #bbbbbb !important;
                font-size: 11px !important;
                line-height: 1.4 !important;
            }
            .tc-st-quick-start strong {
                color: #ffffff !important;
            }
            .tc-st-optional-controls {
                margin-top: 8px !important;
                border-top: 1px solid #2f2f2f !important;
                padding-top: 7px !important;
            }
            .tc-st-optional-controls > summary {
                cursor: pointer !important;
                color: #8bbcef !important;
                font-size: 11px !important;
                font-weight: bold !important;
            }
            .tc-st-optional-help {
                margin: 6px 0 0 !important;
                color: #999999 !important;
                font-size: 10px !important;
                line-height: 1.4 !important;
            }
            .tc-st-advanced-tools {
                display: grid !important;
                grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)) !important;
                gap: 8px !important;
                margin-top: 8px !important;
            }
            .tc-st-advanced-tool {
                padding: 8px !important;
                border: 1px solid #333333 !important;
                border-radius: 3px !important;
                background: #1d1d1d !important;
            }
            .tc-st-advanced-tool p {
                margin: 5px 0 0 !important;
                color: #999999 !important;
                font-size: 10px !important;
                line-height: 1.4 !important;
            }
            .tc-st-diagnostics-note {
                margin: 8px 0 0 !important;
                color: #999999 !important;
                font-size: 10px !important;
                line-height: 1.4 !important;
            }
            .tc-st-btn {
                background: #333333 !important;
                border: 1px solid #444444 !important;
                border-radius: 3px !important;
                color: #cccccc !important;
                padding: 4px 10px !important;
                font-size: 11px !important;
                font-weight: bold !important;
                font-family: Arial, Helvetica, sans-serif !important;
                cursor: pointer !important;
                box-shadow: none !important;
                text-shadow: none !important;
                transition: background 0.1s, border-color 0.1s, color 0.1s !important;
            }
            .tc-st-btn:hover {
                background: #404040 !important;
                border-color: #555555 !important;
                color: #ffffff !important;
            }
            .tc-st-btn:focus-visible,
            .tc-item-row-ctrl input:focus-visible,
            .tc-item-row-ctrl button:focus-visible {
                outline: 2px solid #8bbcef !important;
                outline-offset: 2px !important;
            }
            .tc-st-btn-action {
                background: #669c04 !important;
                border: 1px solid #58831c !important;
                color: #ffffff !important;
                box-shadow: none !important;
                text-shadow: none !important;
            }
            .tc-st-btn-action:hover {
                background: #7db828 !important;
                border-color: #6fa324 !important;
                color: #ffffff !important;
            }
            .tc-st-settings-panel {
                display: none;
                background: #141414 !important;
                border: 1px solid #2e2e2e !important;
                border-radius: 4px !important;
                padding: 10px 12px !important;
                margin-top: 8px !important;
            }
            .tc-st-settings-panel.open {
                display: block !important;
            }
            .tc-st-settings-panel legend,
            .tc-st-settings-panel caption,
            .tc-st-settings-panel th {
                color: #dddddd !important;
            }
            .tc-st-settings-panel legend {
                padding: 0 4px !important;
                font-size: 12px !important;
            }
            .tc-st-settings-panel fieldset label {
                color: #aaaaaa !important;
                font-size: 11px !important;
            }
            .tc-st-settings-panel td {
                color: #bbbbbb !important;
            }
            .tc-st-settings-panel a {
                color: #8bbcef !important;
                text-decoration: underline !important;
            }
            .tc-st-settings-panel a:hover,
            .tc-st-settings-panel a:focus {
                color: #b5d6f7 !important;
            }
            .tc-st-settings-panel input[type="text"],
            .tc-st-settings-panel input[type="password"],
            .tc-st-settings-panel input[type="number"] {
                height: 22px !important;
                background: #0d0d0d !important;
                border: 1px solid #333333 !important;
                border-radius: 3px !important;
                color: #ffffff !important;
                font-size: 11px !important;
                padding: 0 6px !important;
            }
            .tc-st-settings-panel fieldset input {
                margin-top: 3px !important;
            }
            .tc-st-settings-panel input::placeholder {
                color: #666666 !important;
            }
            .tc-st-settings-panel input:focus-visible {
                outline: 1px solid #669c04 !important;
                border-color: #669c04 !important;
            }
            .tc-st-filters-bar {
                display: grid !important;
                grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)) !important;
                gap: 12px !important;
                margin-top: 8px !important;
                padding-top: 8px !important;
                border-top: 1px solid #2f2f2f !important;
                font-size: 11px !important;
                color: #aaaaaa !important;
                font-family: Arial, Helvetica, sans-serif !important;
                position: relative !important;
            }
            .tc-st-filter-item label {
                display: flex !important;
                justify-content: space-between !important;
                align-items: center !important;
                margin-bottom: 3px !important;
                color: #bbbbbb !important;
                font-size: 11px !important;
                font-weight: normal !important;
            }
            .tc-st-filter-item b {
                color: #85b922 !important;
                font-weight: bold !important;
            }
            .tc-st-filter-item input[type="range"] {
                width: 100% !important;
                height: 4px !important;
                accent-color: #669c04 !important;
                cursor: pointer !important;
            }
            /* Tooltips anchor to the filter bar so hidden ones never widen the page. */
            .tc-tooltip-wrap {
                position: static !important;
                display: inline-flex !important;
                align-items: center !important;
                cursor: help !important;
                margin-left: 4px !important;
            }
            .tc-tooltip-icon {
                color: #777777 !important;
                font-size: 11px !important;
                font-weight: bold !important;
                display: inline-block !important;
            }
            .tc-tooltip-wrap:hover .tc-tooltip-icon {
                color: #8bbcef !important;
            }
            .tc-tooltip-content {
                visibility: hidden !important;
                opacity: 0 !important;
                position: absolute !important;
                bottom: 100% !important;
                left: 0 !important;
                right: 0 !important;
                width: auto !important;
                background: #111111 !important;
                color: #cccccc !important;
                border: 1px solid #3a3a3a !important;
                border-radius: 4px !important;
                padding: 8px 10px !important;
                font-size: 11px !important;
                font-family: Arial, Helvetica, sans-serif !important;
                line-height: 1.35 !important;
                white-space: normal !important;
                box-shadow: 0 4px 12px rgba(0,0,0,0.8) !important;
                z-index: 999999 !important;
                pointer-events: none !important;
                transition: opacity 0.15s ease-in-out !important;
            }
            .tc-tooltip-wrap:hover .tc-tooltip-content {
                visibility: visible !important;
                opacity: 1 !important;
            }
            .tc-item-row-ctrl {
                display: flex !important;
                clear: both !important;
                flex-wrap: wrap !important;
                align-items: center !important;
                gap: 3px !important;
                width: fit-content !important;
                max-width: calc(100% - 12px) !important;
                background: #1a1a1a !important;
                padding: 0 4px !important;
                border-radius: 3px !important;
                border: 1px solid #333333 !important;
                margin: 2px 6px !important;
                min-height: 18px !important;
                height: auto !important;
                max-height: none !important;
                line-height: normal !important;
                vertical-align: middle !important;
                white-space: normal !important;
                box-sizing: border-box !important;
                font-family: Arial, Helvetica, sans-serif !important;
            }
            .items-wrap.thumbnails .tc-item-row-ctrl {
                display: none !important;
            }
            .tc-st-visually-hidden {
                position: absolute !important;
                width: 1px !important;
                height: 1px !important;
                padding: 0 !important;
                margin: -1px !important;
                overflow: hidden !important;
                clip: rect(0, 0, 0, 0) !important;
                white-space: nowrap !important;
                border: 0 !important;
            }
            .tc-item-row-ctrl input[type="checkbox"] {
                cursor: pointer !important;
                margin: 0 !important;
                width: 12px !important;
                height: 12px !important;
                accent-color: #669c04 !important;
                vertical-align: middle !important;
            }
            .tc-item-row-ctrl input[type="number"] {
                width: 44px !important;
                height: 14px !important;
                line-height: 14px !important;
                background: #0d0d0d !important;
                border: 1px solid #333333 !important;
                color: #ffffff !important;
                font-size: 10px !important;
                font-family: Arial, Helvetica, sans-serif !important;
                border-radius: 2px !important;
                padding: 0 2px !important;
                text-align: right !important;
                box-sizing: border-box !important;
            }
            .tc-item-row-ctrl button {
                background: #2a2a2a !important;
                border: 1px solid #3a3a3a !important;
                color: #cccccc !important;
                padding: 0 4px !important;
                height: 14px !important;
                line-height: 12px !important;
                font-size: 9px !important;
                font-family: Arial, Helvetica, sans-serif !important;
                border-radius: 2px !important;
                cursor: pointer !important;
                font-weight: bold !important;
                box-sizing: border-box !important;
                box-shadow: none !important;
                text-shadow: none !important;
            }
            .tc-item-row-ctrl button:hover {
                background: #383838 !important;
                border-color: #4a4a4a !important;
                color: #ffffff !important;
            }
            #tc-st-results-container {
                display: none;
                margin-top: 10px !important;
                padding-top: 10px !important;
                border-top: 1px solid #2f2f2f !important;
            }
            #tc-st-results-guidance {
                margin: -3px 0 9px !important;
                padding: 6px 8px !important;
                border-left: 3px solid #669c04 !important;
                background: #262626 !important;
                color: #d4d4d4 !important;
                font-size: 11px !important;
                line-height: 1.4 !important;
            }
            .tc-st-trade-card {
                background: #333333 !important;
                border: 1px solid #252525 !important;
                border-radius: 4px !important;
                padding: 10px 12px !important;
                margin-bottom: 8px !important;
                font-family: Arial, Helvetica, sans-serif !important;
                box-shadow: none !important;
                box-sizing: border-box !important;
                max-width: 100% !important;
                overflow-wrap: anywhere !important;
                container-type: inline-size;
                container-name: tc-st-card;
            }
            .tc-st-card-header {
                display: grid;
                grid-template-columns: minmax(0, 1fr) auto;
                align-items: start;
                gap: 8px;
            }
            .tc-st-card-details {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 5px;
                min-width: 0;
            }
            .tc-st-other-options {
                margin-top: 10px !important;
            }
            .tc-st-other-options > summary {
                cursor: pointer !important;
                color: #8bbcef !important;
                font-size: 12px !important;
                font-weight: bold !important;
                padding: 5px 0 !important;
            }
            .tc-st-card-actions {
                display: flex;
                justify-content: flex-end;
                flex-wrap: wrap;
                gap: 6px;
                min-width: 0;
            }
            .tc-st-card-actions > * {
                flex-shrink: 0;
            }
            .tc-st-item-row {
                display: grid;
                grid-template-columns: minmax(0, 1fr) auto;
                gap: 4px;
                padding: 3px 0;
                border-bottom: 1px dotted #333333;
            }
            .tc-st-item-row > span:first-child {
                min-width: 0;
            }
            .tc-st-item-row > span:last-child {
                white-space: nowrap;
                text-align: right;
            }
            @container tc-st-card (max-width: 560px) {
                .tc-st-card-header {
                    grid-template-columns: minmax(0, 1fr);
                }
            }
            .tc-st-badge-up {
                background: #1c3611 !important;
                border: 1px solid #32581c !important;
                color: #85b922 !important;
                font-size: 10px !important;
                padding: 1px 5px !important;
                border-radius: 3px !important;
                font-weight: bold !important;
            }
            .tc-st-badge-items {
                background: #18314a !important;
                border: 1px solid #28547f !important;
                color: #79abdd !important;
                font-size: 10px !important;
                padding: 1px 5px !important;
                border-radius: 3px !important;
                font-weight: bold !important;
            }
            .tc-st-badge-preferred {
                background: #373012 !important;
                border: 1px solid #a48a39 !important;
                color: #ffe28a !important;
                font-size: 11px !important;
                padding: 1px 5px !important;
                border-radius: 3px !important;
                font-weight: bold !important;
            }
            .tc-st-badge-te {
                background: #3a2a12 !important;
                border: 1px solid #6b4d1e !important;
                color: #e0a94a !important;
                font-size: 10px !important;
                padding: 1px 5px !important;
                border-radius: 3px !important;
                font-weight: bold !important;
                margin-left: 4px !important;
            }
            .tc-st-badge-w3 {
                background: #1e2a4a !important;
                border: 1px solid #3a5490 !important;
                color: #7fa8e8 !important;
                font-size: 10px !important;
                padding: 1px 5px !important;
                border-radius: 3px !important;
                font-weight: bold !important;
                margin-left: 4px !important;
            }
            .tc-st-trader-link {
                color: #ffffff !important;
                text-decoration: none !important;
                border-bottom: 1px dotted #666666 !important;
                transition: color 0.1s, border-color 0.1s !important;
            }
            .tc-st-trader-link:hover {
                color: #79abdd !important;
                border-bottom-color: #79abdd !important;
            }
            @media (max-width: 360px) {
                #tc-native-smart-trader {
                    padding: 8px !important;
                }
                .tc-st-actions {
                    width: 100% !important;
                }
                .tc-st-actions .tc-st-btn {
                    flex: 1 1 auto !important;
                }
                .tc-st-quick-start {
                    display: grid !important;
                }
                .tc-st-filters-bar {
                    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)) !important;
                    gap: 8px !important;
                }
                .tc-item-row-ctrl {
                    margin-left: 2px !important;
                    max-width: calc(100% - 8px) !important;
                }
                .tc-st-trade-card {
                    padding: 8px !important;
                }
            }
        `;

        if (typeof GM_addStyle === 'function') {
            try {
                GM_addStyle(css);
                return;
            } catch {
                console.warn('[Smart Trader] Userscript style injection failed; using a style element.');
            }
        }

        const styleElement = document.createElement('style');
        styleElement.textContent = css;
        (document.head || document.documentElement).appendChild(styleElement);
    }

    // ==========================================
    // TOP PANEL COMPONENT
    // ==========================================
    function injectTopPanel() {
        if (document.getElementById('tc-native-smart-trader')) return;

        const contentTitle = document.querySelector('.content-title');
        const contentWrapper = document.querySelector('.content-wrapper');
        if (!contentWrapper) return;

        let cfg;
        try {
            cfg = getConfig();
        } catch (error) {
            console.error('[Smart Trader] Settings could not be loaded:', error.message);
            cfg = { ...DEFAULT_CONFIG };
        }
        const panel = document.createElement('div');
        panel.id = 'tc-native-smart-trader';
        panel.innerHTML = `
            <div class="tc-st-topbar">
                <div class="tc-st-heading">
                    <span>⚖️ Smart Trader</span>
                    <span class="tc-st-pill" id="tc-st-selected-counter">0 items selected</span>
                </div>
                <div class="tc-st-actions">
                    <button type="button" class="tc-st-btn" id="tc-st-btn-settings" title="Open API keys and optional provider settings" aria-expanded="false" aria-controls="tc-st-settings-box">⚙️ API Keys &amp; Settings</button>
                    <button type="button" class="tc-st-btn" id="tc-st-btn-sel-all">Select All Visible</button>
                    <button type="button" class="tc-st-btn" id="tc-st-btn-clear">Clear All</button>
                    <button type="button" class="tc-st-btn tc-st-btn-action" id="tc-st-btn-run">🚀 Find Best Buyers</button>
                </div>
            </div>
            <div class="tc-st-quick-start" aria-label="Quick start">
                <strong>Quick start:</strong>
                <span>1. Select items below.</span>
                <span>2. Click Find Best Buyers.</span>
                <span>3. Review a buyer, then click Start Trade.</span>
            </div>
            <p id="tc-st-api-key-warning" role="status" aria-live="polite" hidden style="background:#4a1c1c; border:1px solid #7a2a2a; color:#e0a0a0; padding:6px 10px; border-radius:3px; margin:6px 0 0; font-size:11px; line-height:1.4;">
                No Torn Public API key is set. Travel and preferred trader online status will be unknown, and Active in Torn may exclude traders.
            </p>

            <div id="tc-st-settings-box" class="tc-st-settings-panel">
                <div style="font-weight:bold; color:#fff; font-size:12px; margin-bottom:8px; display:flex; justify-content:space-between; align-items:center;">
                    <span>⚙️ Settings</span>
                    <button type="button" class="tc-st-btn" id="tc-st-settings-close" aria-label="Close settings">Close</button>
                </div>
                <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap:12px;">
                    <div>
                        <label for="tc-st-cfg-api-key" style="font-size:11px; color:#aaa; display:block; margin-bottom:3px;">Torn Public API Key</label>
                        <input type="password" id="tc-st-cfg-api-key" autocomplete="off" placeholder="Paste API Key here..." style="width:100%; box-sizing:border-box; height:22px; background:#0d0d0d; border:1px solid #333; color:#fff; font-size:11px; padding:0 6px; border-radius:3px;" />
                        <span style="font-size:10px; color:#777; display:block; margin-top:2px;">Used only for the Torn API profile selection to check travel and preferred trader online status. A Public-level key is sufficient.</span>
                    </div>
                    <div>
                        <label for="tc-st-cfg-te-key" style="font-size:11px; color:#aaa; display:block; margin-bottom:3px;">TornExchange API Key (optional)</label>
                        <input type="password" id="tc-st-cfg-te-key" autocomplete="off" placeholder="TE API key..." style="width:100%; box-sizing:border-box; height:22px; background:#0d0d0d; border:1px solid #333; color:#fff; font-size:11px; padding:0 6px; border-radius:3px;" />
                        <span style="font-size:10px; color:#777; display:block; margin-top:2px;">Sent to TornExchange when Find Best Buyers runs with this source enabled, or when you click Load. Use the minimum access the provider supports.</span>
                        <button type="button" class="tc-st-btn" id="tc-st-btn-te-load" style="margin-top:5px;">Load TornExchange listings</button>
                        <span id="tc-st-te-status" role="status" aria-live="polite" style="font-size:10px; color:#aaa; display:block; margin-top:3px;"></span>
                    </div>
                    <div>
                        <label for="tc-st-cfg-action-min" style="font-size:11px; color:#aaa; display:block; margin-bottom:3px;">Max Inactivity Window (Minutes)</label>
                        <input type="number" id="tc-st-cfg-action-min" min="5" max="1440" style="width:100%; box-sizing:border-box; height:22px; background:#0d0d0d; border:1px solid #333; color:#fff; font-size:11px; padding:0 6px; border-radius:3px;" />
                        <span style="font-size:10px; color:#777; display:block; margin-top:2px;">Default: 120 mins (2h). Filters out idle buyers.</span>
                    </div>
                    <div>
                        <label for="tc-st-cfg-buyers-to-show" style="font-size:11px; color:#aaa; display:block; margin-bottom:3px;">Buyers to show</label>
                        <input type="number" id="tc-st-cfg-buyers-to-show" min="1" max="10" step="1" style="width:100%; box-sizing:border-box;" />
                        <span style="font-size:11px; color:#aaa; display:block; margin-top:2px;">1-10, default 3. Limits outdated comparisons per item and initial fresh results; Show more reveals other fresh buyers without a new search.</span>
                        <span id="tc-st-buyers-to-show-error" role="status" aria-live="polite" style="color:#ffadad; font-size:11px;"></span>
                    </div>
                    <div style="display:flex; flex-direction:column; justify-content:flex-end;">
                        <label style="cursor:pointer; display:flex; align-items:center; justify-content:space-between; font-size:11px; color:#bbbbbb;">
                            <span>Query TornExchange</span>
                            <input type="checkbox" id="tc-st-chk-te-enabled" style="cursor:pointer; width:13px; height:13px; accent-color:#669c04; margin:0;" />
                        </label>
                        <span style="font-size:10px; color:#777; display:block; margin-top:2px;">TornExchange vote counts are unavailable, so its offers cannot pass positive reputation thresholds.</span>
                    </div>
                </div>
                <fieldset style="border:1px solid #333; margin:10px 0 0; padding:8px; min-width:0;">
                    <legend>Preferred Weav3r traders</legend>
                    <p style="font-size:10px; color:#aaa; margin:0 0 6px;">Enter up to three different Torn player IDs. Comparisons do not apply filters. Find Best Buyers checks their status with the Torn API when a key is available.</p>
                    <div style="display:flex; flex-wrap:wrap; gap:8px;">
                        <label style="flex:1 1 120px; min-width:0;">Trader 1 ID <input type="text" inputmode="numeric" id="tc-st-preferred-1" style="width:100%; box-sizing:border-box;" /></label>
                        <label style="flex:1 1 120px; min-width:0;">Trader 2 ID <input type="text" inputmode="numeric" id="tc-st-preferred-2" style="width:100%; box-sizing:border-box;" /></label>
                        <label style="flex:1 1 120px; min-width:0;">Trader 3 ID <input type="text" inputmode="numeric" id="tc-st-preferred-3" style="width:100%; box-sizing:border-box;" /></label>
                    </div>
                    <span id="tc-st-preferred-error" role="status" aria-live="polite" style="color:#e05252; font-size:11px;"></span>
                </fieldset>
                <table aria-label="API key and data disclosure" style="width:100%; table-layout:fixed; border-collapse:collapse; margin-top:8px; font-size:11px; color:#ddd; line-height:1.4;">
                    <caption style="text-align:left; color:#ddd; font-weight:bold; padding:4px 0;">API key and data disclosure</caption>
                    <tbody>
                        <tr><th scope="row" style="width:115px; text-align:left; vertical-align:top; padding:3px;">Data Storage</th><td style="padding:3px; overflow-wrap:anywhere;">Non-secret settings use userscript-manager storage or localStorage; successful marketplace results use Torn-page localStorage and are shared across tabs for five minutes; API keys use userscript-manager storage or memory until reload.</td></tr>
                        <tr><th scope="row" style="text-align:left; vertical-align:top; padding:3px;">Data Sharing</th><td style="padding:3px; overflow-wrap:anywhere;">Service owners: Torn API receives the Public key and trader IDs; Weav3r receives one item ID per item lookup and one preferred trader ID per pricelist lookup; TornExchange receives its key for a bulk lookup.</td></tr>
                        <tr><th scope="row" style="text-align:left; vertical-align:top; padding:3px;">Purpose of Use</th><td style="padding:3px; overflow-wrap:anywhere;">Other: check trader travel and preferred trader online status, compare offers, and help prepare a player-initiated trade.</td></tr>
                        <tr><th scope="row" style="text-align:left; vertical-align:top; padding:3px;">Key Storage &amp; Sharing</th><td style="padding:3px; overflow-wrap:anywhere;">Keys use userscript-manager storage or memory until reload and are sent only to their named service; they are not shared with other users.</td></tr>
                        <tr><th scope="row" style="text-align:left; vertical-align:top; padding:3px;">Key Access Level</th><td style="padding:3px; overflow-wrap:anywhere;">Torn API: Public access with profile selection. TornExchange: use the minimum access required by the provider.</td></tr>
                    </tbody>
                </table>
                <p style="font-size:10px; color:#aaa; line-height:1.4;">
                    Marketplace lookups are user-triggered: Find Best Buyers queues uncached item and configured preferred-trader lookups sequentially, and requests one TornExchange bulk listing when enabled with a key. You can also refresh individual results with their buttons. Fresh results are reused for five minutes; Smart Trader caps Weav3r requests at 10 per rolling minute, and Stop Search stops the queue after its current request. Review the
                    <a href="https://weav3r.dev/terms-of-service" target="_blank" rel="noopener noreferrer">Weav3r terms</a> and
                    <a href="https://tornexchange.com/tos" target="_blank" rel="noopener noreferrer">TornExchange terms</a>
                    before using either provider.                     External marketplace integrations have not been approved by Torn staff.
                </p>
            </div>

            <details class="tc-st-optional-controls" id="tc-st-advanced-filters">
                <summary>Buyer filters (optional)</summary>
                <p class="tc-st-optional-help">The saved defaults work for most users. Change these only when you want to broaden or narrow the result set.</p>
                <div class="tc-st-filters-bar">
                <!-- Price Rating -->
                <div class="tc-st-filter-item">
                    <label for="rng-min-profit">
                        <span style="display:flex; align-items:center;">
                            Price Rating
                            <span class="tc-tooltip-wrap">
                                <span class="tc-tooltip-icon">ⓘ</span>
                                <span class="tc-tooltip-content">
                                    <b style="color:#85b922;">Price Rating % Calculation:</b><br>
                                    <span style="color:#999999;">(Buyer Offer ÷ Top Market Offer) × 100</span><br><br>
                                    Requires at least this % of the best reputation-qualified loaded offer for the item.
                                </span>
                            </span>
                        </span>
                        <b id="lbl-min-profit">95%</b>
                    </label>
                    <input type="range" id="rng-min-profit" min="50" max="100" />
                </div>

                <!-- Min Rating -->
                <div class="tc-st-filter-item">
                    <label for="rng-min-rating">
                        <span style="display:flex; align-items:center;">
                            Min Rating
                            <span class="tc-tooltip-wrap">
                                <span class="tc-tooltip-icon">ⓘ</span>
                                <span class="tc-tooltip-content">
                                    <b style="color:#79abdd;">Min Rating % Calculation:</b><br>
                                    <span style="color:#999999;">Weav3r: (Upvotes ÷ Total Reviews) × 100</span><br>
                                    <span style="color:#999999;">TornExchange: vote counts unavailable</span><br><br>
                                    Offers without known vote counts cannot pass a positive rating threshold. To include TornExchange offers, set both reputation thresholds to 0 and turn off Active in Torn.
                                </span>
                            </span>
                        </span>
                        <b id="lbl-min-rating">90%</b>
                    </label>
                    <input type="range" id="rng-min-rating" min="0" max="100" />
                </div>

                <!-- Min Upvotes -->
                <div class="tc-st-filter-item">
                    <label for="rng-min-up">
                        <span style="display:flex; align-items:center;">
                            Min Upvotes
                            <span class="tc-tooltip-wrap">
                                <span class="tc-tooltip-icon">ⓘ</span>
                                <span class="tc-tooltip-content">
                                    <b style="color:#d4b106;">Min Upvotes Floor:</b><br>
                                    <span style="color:#999999;">Weav3r: upvote count</span><br>
                                    <span style="color:#999999;">TornExchange: vote counts unavailable</span><br><br>
                                    Offers without known vote counts cannot pass a positive upvote threshold.
                                </span>
                            </span>
                        </span>
                        <b id="lbl-min-up">10</b>
                    </label>
                    <input type="range" id="rng-min-up" min="0" max="100" />
                </div>

                <!-- Cluster Bonus -->
                <div class="tc-st-filter-item">
                    <label for="rng-cl-b">
                        <span style="display:flex; align-items:center;">
                            Cluster Bonus
                            <span class="tc-tooltip-wrap">
                                <span class="tc-tooltip-icon">ⓘ</span>
                                <span class="tc-tooltip-content">
                                    <b style="color:#b292e0;">Cluster Bonus Calculation:</b><br>
                                    <span style="color:#999999;">Effective Price = Offer × (1 + Cluster%)</span><br><br>
                                    This boost applies only to the separate consolidation comparison; it does not change basket or per-item revenue rankings.
                                </span>
                            </span>
                        </span>
                        <b id="lbl-cl-b">10%</b>
                    </label>
                    <input type="range" id="rng-cl-b" min="0" max="25" />
                </div>

                <!-- Active in Torn -->
                <div class="tc-st-filter-item" style="display:flex; flex-direction:column; justify-content:flex-end;">
                    <label style="cursor:pointer; display:flex; align-items:center; justify-content:space-between; margin-bottom:2px;">
                        <span style="display:flex; align-items:center; color:#bbbbbb;">
                            Active in Torn
                            <span class="tc-tooltip-wrap">
                                <span class="tc-tooltip-icon">ⓘ</span>
                                <span class="tc-tooltip-content">
                                    <b style="color:#669c04;">Active &amp; In Torn Filter:</b><br>
                                    Requires recent activity data and a successful Torn API status check. Traders with missing or unavailable status data are excluded.
                                </span>
                            </span>
                        </span>
                        <input type="checkbox" id="tc-st-chk-active" style="cursor:pointer; width:13px; height:13px; accent-color:#669c04; margin:0;" />
                    </label>
                    <div style="font-size:10px; color:#777777; margin-top:2px;">Active &lt; <span id="lbl-active-mins">120</span>m (In Torn)</div>
                </div>
                </div>
            </details>

            <details class="tc-st-optional-controls" id="tc-st-advanced-options">
                <summary>Advanced tools &amp; diagnostics</summary>
                <p class="tc-st-optional-help">Use these only for troubleshooting. Normal searches already reuse fresh data and refresh missing or expired selected items.</p>
                <div class="tc-st-advanced-tools">
                    <div class="tc-st-advanced-tool">
                        <button type="button" class="tc-st-btn" id="tc-st-btn-retry-failed">Retry failed selected items</button>
                        <p>Retries selected items whose latest lookup failed or expired. Fresh results are left alone.</p>
                    </div>
                    <div class="tc-st-advanced-tool">
                        <button type="button" class="tc-st-btn" id="tc-st-btn-refresh-selected">Refresh selected items now</button>
                        <p>Clears only selected item offers, then starts Find Best Buyers again. The provider may still return unchanged data.</p>
                    </div>
                    <div class="tc-st-advanced-tool">
                        <button type="button" class="tc-st-btn" id="tc-st-btn-clear-selected-cache">Clear selected item cache</button>
                        <p>Removes selected item offers without making a request. The next Find Best Buyers action reloads them.</p>
                    </div>
                    <div class="tc-st-advanced-tool">
                        <button type="button" class="tc-st-btn" id="tc-st-btn-clear-all-cache">Clear all marketplace cache</button>
                        <p>Clears saved item, pricelist, and TornExchange results. API keys, settings, and rate-limit history are preserved.</p>
                    </div>
                    <div class="tc-st-advanced-tool">
                        <button type="button" class="tc-st-btn" id="tc-st-btn-copy-diagnostics">Copy diagnostics</button>
                        <p>Copies cache age, provider status, and request counts. API keys, tokens, and request URLs are omitted.</p>
                    </div>
                </div>
                <p class="tc-st-diagnostics-note">Diagnostics stay on your device until you copy and share them. Review the copied text before sending it to support.</p>
            </details>

            <div id="tc-st-results-container">
                <div id="tc-st-results-status" role="status" aria-live="polite" aria-atomic="true" style="font-size:12px; margin-bottom:8px; color:#79abdd; font-weight:bold;"></div>
                <div id="tc-st-results-guidance" role="status" aria-live="polite" hidden></div>
                <div id="tc-st-cards-deck"></div>
            </div>
        `;
        panel.querySelector('#tc-st-cfg-api-key').value = cfg.apiKey;
        panel.querySelector('#tc-st-cfg-te-key').value = cfg.teApiKey;
        panel.querySelector('#tc-st-cfg-action-min').value = cfg.lastActionMinutes;
        panel.querySelector('#tc-st-cfg-buyers-to-show').value = cfg.buyersToShow;
        [1, 2, 3].forEach((index) => {
            panel.querySelector(`#tc-st-preferred-${index}`).value = cfg.preferredTraderIds[index - 1] ?? '';
        });
        panel.querySelector('#tc-st-chk-te-enabled').checked = cfg.teEnabled;
        panel.querySelector('#tc-st-chk-active').checked = cfg.activeOnly;
        panel.querySelector('#rng-min-profit').value = cfg.minProfitPct;
        panel.querySelector('#rng-min-rating').value = cfg.minRatingPct;
        panel.querySelector('#rng-min-up').value = cfg.minUpvotes;
        panel.querySelector('#rng-cl-b').value = cfg.consolidationBoost;
        panel.querySelector('#lbl-min-profit').textContent = `${cfg.minProfitPct}%`;
        panel.querySelector('#lbl-min-rating').textContent = `${cfg.minRatingPct}%`;
        panel.querySelector('#lbl-min-up').textContent = String(cfg.minUpvotes);
        panel.querySelector('#lbl-cl-b').textContent = `${cfg.consolidationBoost}%`;
        panel.querySelector('#lbl-active-mins').textContent = String(cfg.lastActionMinutes);

        if (contentTitle) {
            contentTitle.insertAdjacentElement('afterend', panel);
        } else {
            contentWrapper.prepend(panel);
        }

        lastSavedConfig = { ...cfg };
        bindPanelEvents(panel);
    }

    function bindPanelEvents(panel) {
        const setupSlider = (id, lblId, suffix = '') => {
            const el = panel.querySelector(`#${id}`);
            const lbl = panel.querySelector(`#${lblId}`);
            if (!el || !lbl) return;
            el.addEventListener('input', () => {
                lbl.textContent = `${el.value}${suffix}`;
                saveCurrentConfig();
            });
        };

        setupSlider('rng-min-profit', 'lbl-min-profit', '%');
        setupSlider('rng-min-rating', 'lbl-min-rating', '%');
        setupSlider('rng-min-up', 'lbl-min-up');
        setupSlider('rng-cl-b', 'lbl-cl-b', '%');

        const btnSettings = panel.querySelector('#tc-st-btn-settings');
        const settingsBox = panel.querySelector('#tc-st-settings-box');
        const btnCloseSettings = panel.querySelector('#tc-st-settings-close');

        btnSettings.addEventListener('click', () => {
            const isOpen = settingsBox.classList.toggle('open');
            btnSettings.setAttribute('aria-expanded', String(isOpen));
            if (isOpen) panel.querySelector('#tc-st-cfg-api-key').focus();
        });
        btnCloseSettings.addEventListener('click', () => {
            settingsBox.classList.remove('open');
            btnSettings.setAttribute('aria-expanded', 'false');
            btnSettings.focus();
        });

        const chkActive = panel.querySelector('#tc-st-chk-active');
        chkActive.addEventListener('change', saveCurrentConfig);

        const chkTeEnabled = panel.querySelector('#tc-st-chk-te-enabled');
        chkTeEnabled.addEventListener('change', saveCurrentConfig);

        const apiKeyInput = panel.querySelector('#tc-st-cfg-api-key');
        const apiKeyWarning = panel.querySelector('#tc-st-api-key-warning');
        const updateApiKeyWarning = () => {
            apiKeyWarning.hidden = Boolean(apiKeyInput.value.trim());
        };
        apiKeyInput.addEventListener('input', updateApiKeyWarning);
        updateApiKeyWarning();
        apiKeyInput.addEventListener('change', saveCurrentConfig);

        const teKeyInput = panel.querySelector('#tc-st-cfg-te-key');
        teKeyInput.addEventListener('change', saveCurrentConfig);

        const preferredInputs = [1, 2, 3].map((index) => panel.querySelector(`#tc-st-preferred-${index}`));
        preferredInputs.forEach((input) => input.addEventListener('change', saveCurrentConfig));

        const actionMinInput = panel.querySelector('#tc-st-cfg-action-min');
        actionMinInput.addEventListener('input', () => {
            const value = Math.min(1440, Math.max(5, Number.parseInt(actionMinInput.value, 10) || 120));
            panel.querySelector('#lbl-active-mins').textContent = String(value);
        });
        actionMinInput.addEventListener('change', () => {
            actionMinInput.value = String(Math.min(1440, Math.max(5, Number.parseInt(actionMinInput.value, 10) || 120)));
            saveCurrentConfig();
        });
        const buyersToShowInput = panel.querySelector('#tc-st-cfg-buyers-to-show');
        buyersToShowInput.addEventListener('change', saveCurrentConfig);

        function saveCurrentConfig() {
            let config;
            let preferredTraderIds;
            try {
                preferredTraderIds = validatePreferredTraderIds(preferredInputs.map((input) => input.value));
                panel.querySelector('#tc-st-preferred-error').textContent = '';
            } catch (error) {
                panel.querySelector('#tc-st-preferred-error').textContent = error.message;
                reportStatus('Settings were not saved. Correct the preferred trader IDs.');
                return;
            }
            try {
                const buyersToShow = validateBuyersToShow(buyersToShowInput.value.trim());
                buyersToShowInput.value = String(buyersToShow);
                panel.querySelector('#tc-st-buyers-to-show-error').textContent = '';
                config = {
                    apiKey: apiKeyInput.value.trim(),
                    teApiKey: teKeyInput.value.trim(),
                    teEnabled: chkTeEnabled.checked,
                    minProfitPct: panel.querySelector('#rng-min-profit').value,
                    minRatingPct: panel.querySelector('#rng-min-rating').value,
                    minUpvotes: panel.querySelector('#rng-min-up').value,
                    consolidationBoost: panel.querySelector('#rng-cl-b').value,
                    activeOnly: chkActive.checked,
                    lastActionMinutes: actionMinInput.value,
                    buyersToShow,
                    preferredTraderIds
                };
                saveConfig(config);
            } catch (error) {
                if (error.message.startsWith('Buyers to show')) {
                    panel.querySelector('#tc-st-buyers-to-show-error').textContent = error.message;
                    reportStatus('Settings were not saved. Correct the buyers to show value.');
                    return;
                }
                console.error('[Smart Trader] Settings could not be saved:', error.message);
                reportStatus('Settings could not be saved. Check userscript storage permissions.');
                return;
            }

            const configChanged = Object.keys(config).some((key) =>
                key === 'preferredTraderIds'
                    ? JSON.stringify(config[key]) !== JSON.stringify(lastSavedConfig[key])
                    : config[key] !== lastSavedConfig[key]
            );
            if (configChanged) {
                invalidateCurrentAnalysis('Settings changed during analysis. Current results will be discarded.');
            }
            if (config.apiKey !== lastSavedConfig.apiKey) {
                tornCredentialRevision += 1;
                traderTornStatusCache.clear();
                tornApiDisabledReason = '';
                tornApiCooldownUntil = 0;
            }
            if (config.teApiKey !== lastSavedConfig.teApiKey) {
                teCredentialRevision += 1;
                teBulkState = { status: 'idle', data: null, timestamp: 0, error: '' };
                panel.querySelector('#tc-st-te-status').textContent = 'Key changed. Load listings again to use this credential.';
            }
            lastSavedConfig = { ...config };
        }

        panel.querySelector('#tc-st-btn-sel-all').addEventListener('click', selectAllVisibleItems);

        panel.querySelector('#tc-st-btn-clear').addEventListener('click', () => {
            invalidateCurrentAnalysis('Selection cleared. Results from the active analysis will be discarded.');
            selectedItems.clear();
            document.querySelectorAll('.tc-item-row-ctrl input[type="checkbox"]').forEach((cb) => {
                cb.checked = false;
            });
            updateCounter();
            panel.querySelector('#tc-st-results-container').style.display = 'none';
        });

        panel.querySelector('#tc-st-btn-run').addEventListener('click', handleBuyerAnalysisAction);
        panel.querySelector('#tc-st-btn-te-load').addEventListener('click', loadTornExchangeListingsFromButton);

        panel.querySelector('#tc-st-btn-retry-failed').addEventListener('click', retryFailedSelectedItems);
        panel.querySelector('#tc-st-btn-refresh-selected').addEventListener('click', refreshSelectedMarketplaceItems);
        panel.querySelector('#tc-st-btn-clear-selected-cache').addEventListener('click', () => {
            const count = clearSelectedMarketplaceCache();
            reportStatus(
                count > 0
                    ? `Cleared ${count} selected item cache(s). No request was made. Run Find Best Buyers to reload them.`
                    : 'Select at least one inventory item before clearing its marketplace cache.'
            );
        });
        panel.querySelector('#tc-st-btn-clear-all-cache').addEventListener('click', () => {
            const count = clearAllMarketplaceCache();
            reportStatus(
                `Cleared ${count} marketplace cache entr${count === 1 ? 'y' : 'ies'}. No request was made; settings and rate-limit history are unchanged.`
            );
        });
        panel.querySelector('#tc-st-btn-copy-diagnostics').addEventListener('click', async () => {
            try {
                await copyMarketplaceDiagnostics();
                reportStatus('Diagnostics copied. Review the text before sharing it.');
            } catch (error) {
                reportStatus(`Could not copy diagnostics: ${error.message}`);
            }
        });
    }

    function selectAllVisibleItems() {
        selectingAllItems = true;
        try {
            document.querySelectorAll('.tc-item-row-ctrl input[type="checkbox"]').forEach((cb) => {
                const row = cb.closest('li');
                if (!row) return;
                const isVisible =
                    row.offsetParent !== null &&
                    row.getBoundingClientRect().height > 0 &&
                    window.getComputedStyle(row).visibility !== 'hidden';
                if (isVisible && !cb.checked) {
                    cb.checked = true;
                    cb.dispatchEvent(new Event('change'));
                }
            });
        } finally {
            selectingAllItems = false;
            injectRowControls();
        }
    }

    function updateCounter() {
        const count = selectedItems.size;
        const pill = document.getElementById('tc-st-selected-counter');
        if (pill) {
            pill.textContent = `${count} item${count === 1 ? '' : 's'} selected`;
        }
    }

    // ==========================================
    // SEAMLESS IN-ROW INJECTION
    // ==========================================
    function getRowItemName(row, itemId) {
        // Check selectors by priority; a combined selector would match the outer .name-wrap first,
        // which includes the quantity and text injected by other scripts.
        const nameElement = ['.name', '.item-name', '.title', '.name-wrap', '.desc']
            .map((selector) => row.querySelector(selector))
            .find((element) => element?.textContent.trim());
        return nameElement?.textContent.trim().replace(/\s+/g, ' ') || `Item #${itemId}`;
    }

    function injectRowControls() {
        const itemRows = document.querySelectorAll('ul.items-cont > li[data-item], .items-list li[data-item]');

        itemRows.forEach((row) => {
            if (row.closest('#loadout-wrap, .loadout-wrap, .loadout-wrapper, .loadout, .equipped')) return;

            const rawId = row.getAttribute('data-item');
            const itemId = toPositiveId(rawId);
            if (!itemId) return;

            const rowKey = row.getAttribute('data-rowkey');
            const armoryId = row.getAttribute('data-armoryid');
            const selectionKey = rowKey ? `row:${rowKey}` : armoryId ? `row:u${armoryId}` : itemId;
            const itemName = getRowItemName(row, itemId);
            let quantity = 1;
            const qtyEl = row.querySelector('.qty, .quantity, .amount, .count');
            if (qtyEl) {
                const match = qtyEl.textContent.replace(/,/g, '').match(/\d+/);
                if (match) quantity = Number.parseInt(match[0], 10);
            } else {
                const match = row.textContent.replace(/,/g, '').match(/x\s*(\d+)/i);
                if (match) quantity = Number.parseInt(match[1], 10);
            }
            quantity = Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 1;

            let selectedItem = selectedItems.get(selectionKey);
            if (selectedItem && selectedItem.id !== itemId) {
                selectedItems.delete(selectionKey);
                selectedItem = null;
                invalidateCurrentAnalysis('Inventory item changed. Select it again before analyzing buyers.');
                updateCounter();
            }
            if (selectedItem && (selectedItem.maxQty !== quantity || selectedItem.sellQty > quantity)) {
                if (selectedItem.sellQty > quantity) {
                    invalidateCurrentAnalysis('Inventory quantity changed. Run Find Best Buyers again.');
                    selectedItem.sellQty = quantity;
                }
                selectedItem.maxQty = quantity;
            }
            const currentQuantity = selectedItem ? Math.min(selectedItem.sellQty, quantity) : quantity;
            const existing = inventoryRowControls.get(row);
            if (existing && (existing.selectionKey !== selectionKey || existing.itemId !== itemId)) {
                existing.control.remove();
                inventoryRowControls.delete(row);
            }
            if (
                existing &&
                existing.selectionKey === selectionKey &&
                existing.itemId === itemId &&
                row.querySelector('.tc-item-row-ctrl') === existing.control
            ) {
                existing.quantity = quantity;
                existing.checkbox.checked = Boolean(selectedItem);
                if (existing.quantityInput.max !== String(quantity)) existing.quantityInput.max = String(quantity);
                if (selectedItem || Number(existing.quantityInput.value) > quantity) {
                    existing.quantityInput.value = String(currentQuantity);
                }
                return;
            }
            if (row.querySelector('.tc-item-row-ctrl')) return;

            const ctrl = document.createElement('span');
            ctrl.className = 'tc-item-row-ctrl';

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            inventoryControlId += 1;
            checkbox.id = `tc-st-select-${inventoryControlId}`;
            checkbox.checked = Boolean(selectedItem);
            const checkboxLabel = document.createElement('label');
            checkboxLabel.className = 'tc-st-visually-hidden';
            checkboxLabel.htmlFor = checkbox.id;
            checkboxLabel.textContent = `Select ${itemName}`;

            const quantityLabel = document.createElement('label');
            quantityLabel.htmlFor = `tc-st-qty-${inventoryControlId}`;
            quantityLabel.textContent = 'Sell:';

            const quantityInput = document.createElement('input');
            quantityInput.type = 'number';
            quantityInput.id = `tc-st-qty-${inventoryControlId}`;
            quantityInput.min = '1';
            quantityInput.max = String(quantity);
            quantityInput.value = String(currentQuantity);
            quantityInput.setAttribute('aria-label', `Sell quantity for ${itemName}`);

            const maxButton = document.createElement('button');
            maxButton.type = 'button';
            maxButton.textContent = 'MAX';
            maxButton.setAttribute('aria-label', `Set quantity to maximum for ${itemName}`);

            ctrl.append(checkboxLabel, checkbox, quantityLabel, quantityInput, maxButton);
            const controls = { control: ctrl, checkbox, quantityInput, quantity, selectionKey, itemId };
            inventoryRowControls.set(row, controls);
            ctrl.addEventListener('click', (e) => e.stopPropagation());
            ctrl.addEventListener('mousedown', (e) => e.stopPropagation());

            const contentTarget = row.querySelector(':scope > .cont-wrap');
            if (contentTarget) {
                contentTarget.insertAdjacentElement('afterend', ctrl);
            } else {
                const detailsTarget = row.querySelector(':scope > .view-item-info');
                row.insertBefore(ctrl, detailsTarget);
            }

            checkbox.addEventListener('change', () => {
                invalidateCurrentAnalysis();
                if (checkbox.checked) {
                    selectedItems.set(selectionKey, {
                        id: itemId,
                        name: itemName,
                        maxQty: controls.quantity,
                        sellQty: Number.parseInt(quantityInput.value, 10) || 1
                    });
                } else {
                    selectedItems.delete(selectionKey);
                }
                updateCounter();
                if (!selectingAllItems) injectRowControls();
            });

            quantityInput.addEventListener('input', () => {
                const value = Math.max(1, Math.min(controls.quantity, Number.parseInt(quantityInput.value, 10) || 1));
                quantityInput.value = String(value);
                if (selectedItems.has(selectionKey)) {
                    invalidateCurrentAnalysis();
                    selectedItems.get(selectionKey).sellQty = value;
                    injectRowControls();
                }
            });

            maxButton.addEventListener('click', (event) => {
                event.stopPropagation();
                invalidateCurrentAnalysis();
                quantityInput.value = String(controls.quantity);
                checkbox.checked = true;
                selectedItems.set(selectionKey, {
                    id: itemId,
                    name: itemName,
                    maxQty: controls.quantity,
                    sellQty: controls.quantity
                });
                updateCounter();
                injectRowControls();
            });

        });
    }

    async function loadWeav3rForItem(itemId, itemName, button, statusElement) {
        if (button.disabled) return false;
        if (analysisRunning) {
            reportStatus('Wait for the current buyer search to finish before starting another marketplace lookup.');
            return false;
        }

        const requestId = `weav3r:${itemId}`;
        if (marketplaceRequestsInFlight.has(requestId)) return false;
        button.disabled = true;
        marketplaceRequestsInFlight.add(requestId);
        invalidateCurrentAnalysis();
        let succeeded = false;

        try {
            await withMarketplaceLookupLock(requestId, async () => {
                const reservation = await startWeav3rRequest(() => fetchWeav3rTraders(itemId));
                if (!reservation.request) {
                    statusElement.textContent = 'Smart Trader request cap reached. Wait before retrying.';
                    reportStatus(statusElement.textContent);
                    return;
                }
                statusElement.textContent = 'Loading Weav3r offers...';
                reportStatus(`Loading Weav3r offers for ${itemName}. This click sends one item lookup request.`);
                const result = await reservation.request;
                const { traders } = result;
                const storedResult = { ...result, status: 'success', timestamp: Date.now() };
                weav3rResults.set(itemId, storedResult);
                persistWeav3rItemCache(itemId, storedResult);
                statusElement.textContent =
                    traders.length > 0 ? `${traders.length} Weav3r offer(s) loaded.` : 'Weav3r returned no offers for this item.';
                reportStatus(`Weav3r lookup completed for ${itemName}.`);
                succeeded = true;
            });
        } catch (error) {
            const previous = getLastSuccessfulResult(weav3rResults.get(itemId));
            weav3rResults.set(itemId, { status: 'error', traders: [], error: error.message, previous });
            statusElement.textContent = `Weav3r lookup failed: ${error.message}`;
            reportStatus(`Weav3r lookup failed for ${itemName}: ${error.message}`);
            console.warn('[Smart Trader] Weav3r lookup failed:', error.message);
        } finally {
            marketplaceRequestsInFlight.delete(requestId);
            button.disabled = false;
        }
        return succeeded;
    }

    async function loadTornExchangeListingsFromButton() {
        const button = document.getElementById('tc-st-btn-te-load');
        const statusElement = document.getElementById('tc-st-te-status');
        if (!button || !statusElement || button.disabled) return;
        if (analysisRunning) {
            statusElement.textContent = 'Wait for the current buyer search to finish before refreshing TornExchange listings.';
            reportStatus(statusElement.textContent);
            return;
        }

        let config;
        try {
            config = getConfig();
        } catch (error) {
            statusElement.textContent = 'Settings could not be read. Check userscript storage permissions.';
            reportStatus(statusElement.textContent);
            console.error('[Smart Trader] Settings could not be read:', error.message);
            return;
        }

        if (!config.teEnabled) {
            statusElement.textContent = 'Enable Query TornExchange before loading its data.';
            return;
        }
        if (!config.teApiKey) {
            statusElement.textContent = 'Enter a TornExchange API key before loading its data.';
            return;
        }

        invalidateCurrentAnalysis();
        button.disabled = true;
        statusElement.textContent = 'Loading TornExchange listings...';
        reportStatus('Loading TornExchange listings. This click sends one bulk request to TornExchange.');

        const result = await fetchAndStoreTornExchangeListings(config, true);
        if (result.success) {
            statusElement.textContent = `${result.itemCount} item listing(s) loaded.`;
            reportStatus('TornExchange listings loaded. Find Best Buyers reuses these cached results until they expire.');
        } else {
            statusElement.textContent = `TornExchange lookup failed: ${result.error}`;
            reportStatus(`TornExchange lookup failed: ${result.error}`);
        }
        button.disabled = false;
    }

    async function fetchAndStoreTornExchangeListings(config, forceRefresh = false) {
        const credentialRevision = teCredentialRevision;
        return withMarketplaceLookupLock('tornexchange', async () => {
            if (!forceRefresh) {
                const sharedResult = hydrateTornExchangeCache();
                if (isFreshMarketplaceResult(sharedResult, TE_BULK_CACHE_TTL_MS)) {
                    return { success: true, itemCount: Object.keys(sharedResult.data).length, fromCache: true };
                }
            }

            const previous = getLastSuccessfulResult(teBulkState);
            teBulkState = { status: 'loading', data: null, timestamp: 0, error: '', previous };
            marketplaceRequestsInFlight.add('tornexchange');

            try {
                const listings = await fetchAllTornExchangeListings(config.teApiKey);
                if (credentialRevision !== teCredentialRevision) {
                    throw new Error('The TornExchange key changed during the request. Load listings again.');
                }

                teBulkState = { status: 'success', data: listings, timestamp: Date.now(), error: '' };
                persistTornExchangeCache(teBulkState);
                const statusElement = document.getElementById('tc-st-te-status');
                if (statusElement) statusElement.textContent = `${Object.keys(listings).length} item listing(s) loaded.`;
                return { success: true, itemCount: Object.keys(listings).length };
            } catch (error) {
                const message = error instanceof Error ? error.message : 'Unknown error';
                teBulkState = {
                    status: 'error',
                    data: null,
                    timestamp: 0,
                    error: message,
                    previous: credentialRevision === teCredentialRevision ? previous : undefined
                };
                const statusElement = document.getElementById('tc-st-te-status');
                if (statusElement) statusElement.textContent = `TornExchange lookup failed: ${message}`;
                console.warn('[Smart Trader] TornExchange lookup failed:', message);
                return { success: false, error: message };
            } finally {
                marketplaceRequestsInFlight.delete('tornexchange');
            }
        });
    }

    async function acquireMarketplaceDataForAnalysis(items, config, statusElement) {
        hydrateSharedMarketplaceCaches(items, config);
        const itemTasks = items
            .filter((item) => !isFreshMarketplaceResult(weav3rResults.get(item.id)))
            .map((item) => ({ type: 'item', item }));
        const pricelistTasks = config.preferredTraderIds
            .filter((traderId) => !isFreshMarketplaceResult(preferredPricelists.get(traderId)))
            .map((traderId) => ({ type: 'pricelist', traderId }));
        const tasks = [...itemTasks, ...pricelistTasks];
        const cachedItemCount = items.length - itemTasks.length;
        const cachedPricelistCount = config.preferredTraderIds.length - pricelistTasks.length;
        const queue = { cancelled: false, wake: null, waitingForRateLimit: false };
        let loadedItemCount = 0;
        let staleItemCount = 0;
        let loadedPricelistCount = 0;
        let sharedCacheCount = 0;
        let failedWeav3rCount = 0;
        let rateLimited = false;
        let tornExchangeMessage = '';
        activeMarketplaceQueue = queue;

        try {
            for (let index = 0; index < tasks.length; index += 1) {
                const task = tasks[index];
                if (queue.cancelled) break;
                const requestId = task.type === 'item' ? `weav3r:${task.item.id}` : `weav3r-pricelist:${task.traderId}`;
                marketplaceRequestsInFlight.add(requestId);
                if (statusElement) {
                    statusElement.textContent =
                        task.type === 'item'
                            ? `Loading Weav3r offers for ${task.item.name} (${index + 1}/${tasks.length}). Click Stop Search to stop after this request.`
                            : `Loading Weav3r pricelist for trader ${task.traderId} (${index + 1}/${tasks.length}). Click Stop Search to stop after this request.`;
                }

                try {
                    const outcome = await withMarketplaceLookupLock(requestId, async () => {
                        const sharedResult =
                            task.type === 'item'
                                ? hydrateWeav3rItemCache(task.item.id)
                                : hydrateWeav3rPricelistCache(task.traderId);
                        if (isFreshMarketplaceResult(sharedResult)) return { fromCache: true };

                        const reservation = await waitForWeav3rRequestSlot(queue, statusElement, () =>
                            task.type === 'item' ? fetchWeav3rTraders(task.item.id) : fetchWeav3rPricelist(task.traderId)
                        );
                        if (!reservation) return { cancelled: true };
                        const result = await reservation.request;
                        if (task.type === 'item') {
                            const storedResult = { ...result, status: 'success', timestamp: Date.now() };
                            weav3rResults.set(task.item.id, storedResult);
                            persistWeav3rItemCache(task.item.id, storedResult);
                            return { usable: isUsableMarketplaceResult(storedResult), loadedItem: true };
                        }
                        const storedResult = { status: 'success', prices: result, timestamp: Date.now() };
                        preferredPricelists.set(task.traderId, storedResult);
                        persistWeav3rPricelistCache(task.traderId, storedResult);
                        return { loadedPricelist: true };
                    });
                    if (outcome.cancelled) break;
                    if (outcome.fromCache) {
                        sharedCacheCount += 1;
                    } else if (outcome.loadedItem) {
                        if (outcome.usable) {
                            loadedItemCount += 1;
                        } else {
                            staleItemCount += 1;
                        }
                    } else {
                        loadedPricelistCount += 1;
                    }
                } catch (error) {
                    const message = error instanceof Error ? error.message : 'Unknown error';
                    if (message.startsWith('Shared Weav3r rate-limit')) throw error;
                    failedWeav3rCount += 1;
                    if (task.type === 'item') {
                        const previous = getLastSuccessfulResult(weav3rResults.get(task.item.id));
                        weav3rResults.set(task.item.id, { status: 'error', traders: [], error: message, previous });
                    } else {
                        const previous = getLastSuccessfulResult(preferredPricelists.get(task.traderId));
                        preferredPricelists.set(task.traderId, { status: 'error', error: message, previous });
                    }
                    if (/\bHTTP 429\b/.test(message)) {
                        rateLimited = true;
                        break;
                    }
                } finally {
                    marketplaceRequestsInFlight.delete(requestId);
                }
            }

            if (!queue.cancelled && !rateLimited && config.teEnabled) {
                if (!config.teApiKey) {
                    tornExchangeMessage = 'TornExchange was skipped because no API key is configured.';
                } else if (isFreshMarketplaceResult(teBulkState, TE_BULK_CACHE_TTL_MS)) {
                    tornExchangeMessage = 'Reused fresh TornExchange listings.';
                } else {
                    if (statusElement)
                        statusElement.textContent = 'Loading TornExchange bulk listings. Click Stop Search to stop after this request.';
                    const result = await fetchAndStoreTornExchangeListings(config);
                    tornExchangeMessage = result.success
                        ? `Loaded ${result.itemCount} TornExchange item listing(s).`
                        : `TornExchange lookup failed: ${result.error}`;
                }
            }

            const summary = [];
            if (loadedItemCount > 0) summary.push(`Loaded ${loadedItemCount} Weav3r item result(s)`);
            if (staleItemCount > 0)
                summary.push(`Weav3r returned expired offers for ${staleItemCount} item(s); excluded from recommendations`);
            if (loadedPricelistCount > 0) summary.push(`loaded ${loadedPricelistCount} preferred pricelist(s)`);
            if (cachedItemCount + cachedPricelistCount > 0) {
                summary.push(`reused ${cachedItemCount + cachedPricelistCount} fresh Weav3r result(s)`);
            }
            if (sharedCacheCount > 0) {
                summary.push(`reused ${sharedCacheCount} result(s) loaded by another tab`);
            }
            if (failedWeav3rCount > 0) summary.push(`${failedWeav3rCount} Weav3r lookup(s) failed`);
            if (rateLimited) summary.push('Weav3r returned HTTP 429; remaining marketplace lookups were stopped');
            if (tornExchangeMessage) summary.push(tornExchangeMessage);
            if (queue.cancelled) summary.push('Search cancelled; analyzing data already loaded');
            if (summary.length === 0) summary.push('All requested marketplace data is already fresh in cache');

            return { message: `${summary.join('. ')}.`, cancelled: queue.cancelled };
        } finally {
            if (queue.wake) queue.wake();
            if (activeMarketplaceQueue === queue) activeMarketplaceQueue = null;
        }
    }

    function createBadge(text, className, title = '') {
        const badge = document.createElement('span');
        badge.className = className;
        badge.textContent = text;
        if (title) badge.title = title;
        return badge;
    }

    function buildTradeNote(entries) {
        const validEntries = entries.filter((entry) => entry.quantity > 0 && Number.isFinite(entry.unitPrice));
        if (validEntries.length === 0) return '';
        if (validEntries.length === 1) {
            const [entry] = validEntries;
            return `${formatNum(entry.quantity)}x ${entry.name}: ${formatMoney(entry.unitPrice)} each | ${formatMoney(entry.quantity * entry.unitPrice)}`;
        }

        const grandTotal = validEntries.reduce((total, entry) => total + entry.quantity * entry.unitPrice, 0);
        const compactDetails = validEntries
            .map((entry) => `${formatNum(entry.quantity)}x ${entry.name} x ${formatMoney(entry.unitPrice)}`)
            .join(' | ');
        const totalSuffix = ` || ${formatMoney(grandTotal)}`;
        const availableDetailsLength = MAX_TRADE_NOTE_LENGTH - totalSuffix.length;
        if (compactDetails.length <= availableDetailsLength) return `${compactDetails}${totalSuffix}`;

        return `${compactDetails.slice(0, availableDetailsLength - 3).trimEnd()}...${totalSuffix}`;
    }

    function takePendingTradeNote(traderId, now = Date.now()) {
        let pending;
        try {
            pending = getStoredValue(PENDING_TRADE_NOTE_KEY, null);
        } catch {
            return '';
        }
        if (!pending || typeof pending.note !== 'string' || !Number.isFinite(pending.createdAt)) return '';
        if (now - pending.createdAt > PENDING_TRADE_NOTE_TTL_MS || pending.traderId !== String(traderId)) return '';

        try {
            setStoredValue(PENDING_TRADE_NOTE_KEY, null);
        } catch {
            console.warn('[Smart Trader] Could not clear the pending trade description.');
        }
        return pending.note;
    }

    function createCopyButton(label, getText, successMessage) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tc-st-btn';
        button.textContent = label;
        button.addEventListener('click', async () => {
            try {
                if (!navigator.clipboard?.writeText) {
                    throw new Error('Clipboard access is unavailable in this browser.');
                }
                await navigator.clipboard.writeText(getText());
                button.textContent = 'Copied';
                reportStatus(successMessage);
            } catch (error) {
                reportStatus(`Could not copy: ${error.message}`);
            }
        });
        return button;
    }

    function createCopyNoteButton(note) {
        const button = createCopyButton('Copy Note', () => note, 'Trade description copied.');
        button.title = `Copy the trade description: ${note}`;
        return button;
    }

    function createTradeLink(traderId, note = '') {
        const tradeLink = document.createElement('a');
        const tradeUrl = new URL('https://www.torn.com/trade.php');
        const description = note ? `&description=${encodeURIComponent(note)}` : '';
        tradeUrl.hash = `step=start&userID=${encodeURIComponent(String(traderId))}${description}`;
        tradeLink.href = tradeUrl.href;
        tradeLink.target = '_blank';
        tradeLink.rel = 'noopener noreferrer';
        tradeLink.className = 'tc-st-btn tc-st-btn-action';
        tradeLink.style.textDecoration = 'none';
        tradeLink.style.flexShrink = '0';
        tradeLink.style.whiteSpace = 'nowrap';
        tradeLink.textContent = 'Start Trade';
        if (note) {
            tradeLink.title = `Opens the trade page with this description prefilled: ${note}`;
        }
        return tradeLink;
    }

    function renderPreferredTraders(items, traderMap, preferredTraderIds, cardsDeck, displayedTrades = [], preferredStatuses = new Map()) {
        if (preferredTraderIds.length === 0) return;

        const heading = document.createElement('div');
        heading.setAttribute('role', 'heading');
        heading.setAttribute('aria-level', '3');
        heading.style.cssText = 'clear:both; font-size:13px; font-weight:bold; line-height:1.3; color:#fff; margin:12px 0 4px;';
        heading.textContent = 'Preferred Weav3r traders';
        cardsDeck.appendChild(heading);
        const explanation = document.createElement('p');
        explanation.style.cssText = 'font-size:11px; line-height:1.4; color:#aaa; margin:0 0 8px;';
        explanation.textContent =
            'Preferred prices compare with loaded offers before filters and are not recommendations. Status badges show the last Torn API check, not price eligibility. Confirm prices and availability before trading.';
        cardsDeck.appendChild(explanation);

        const alreadyShown = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = 'Preferred comparisons for buyers shown above';
        alreadyShown.appendChild(summary);
        let hasAlreadyShown = false;
        preferredTraderIds.forEach((traderId) => {
            const card = document.createElement('div');
            card.className = 'tc-st-trade-card';
            fillPreferredTraderCard(card, traderId, items, traderMap, preferredStatuses.get(traderId));
            const displayedTrade = displayedTrades.find((trade) => getTraderId(trade.trader) === traderId);
            const offers = getPreferredOffers(traderId, items);
            const matchesDisplayedTrade =
                displayedTrade &&
                isFreshMarketplaceResult(preferredPricelists.get(traderId)) &&
                offers.every((offer) => {
                    const entry = displayedTrade.items.find((tradeItem) => tradeItem.item.id === offer.item.id);
                    return (
                        entry &&
                        offer.price > 0 &&
                        !offer.stale &&
                        offer.price === entry.unitPrice &&
                        !(offer.quote?.bulkThreshold && offer.quote.bulkBuyPrice)
                    );
                });
            if (matchesDisplayedTrade) {
                alreadyShown.appendChild(card);
                hasAlreadyShown = true;
            } else {
                cardsDeck.appendChild(card);
            }
        });
        if (hasAlreadyShown) cardsDeck.appendChild(alreadyShown);
    }

    function findKnownTraderName(traderId) {
        for (const result of weav3rResults.values()) {
            if (result?.status !== 'success') continue;
            const trader = result.traders.find((entry) => getTraderId(entry) === traderId);
            if (trader) return getTraderName(trader);
        }
        return '';
    }

    function getPreferredOffers(traderId, items) {
        const pricelist = preferredPricelists.get(traderId);
        return items.map((item) => {
            const result = weav3rResults.get(item.id);
            const listing = getLastSuccessfulResult(result);
            const previousPricelist = getLastSuccessfulResult(pricelist);
            const listingTrader = listing
                ? listing.traders
                      .filter((entry) => getTraderId(entry) === traderId)
                      .reduce((best, entry) => (!best || entry.price > best.price ? entry : best), null)
                : null;
            const pricelistQuote = previousPricelist?.prices.get(item.id);
            const preferPricelist =
                pricelistQuote &&
                (!listingTrader ||
                    (isFreshMarketplaceResult(pricelist) &&
                        (!isFreshMarketplaceResult(result) || previousPricelist.timestamp > listing.timestamp)));
            if (preferPricelist) {
                return {
                    item,
                    result,
                    price: pricelistQuote.price,
                    source: 'pricelist',
                    stale: !isFreshMarketplaceResult(pricelist),
                    quote: pricelistQuote
                };
            }
            if (listingTrader)
                return {
                    item,
                    result,
                    price: listingTrader.price,
                    source: 'listing',
                    stale: !isUsableMarketplaceResult(result),
                    quote: pricelistQuote
                };
            return { item, result, price: 0, source: '' };
        });
    }

    function describePreferredOffer(item, price, source, bestPrice) {
        const sourceLabel = source === 'pricelist' ? ' (Weav3r pricelist)' : '';
        const prefix = `${formatNum(item.sellQty)}x ${item.name}: ${formatMoney(price)} each${sourceLabel}`;
        if (!(bestPrice > 0)) return `${prefix}; no other loaded offer to compare.`;
        const difference = price - bestPrice;
        const percentage = (difference / bestPrice) * 100;
        const sign = difference < 0 ? '-' : '+';
        return (
            `${prefix}; ` +
            `${sign}${formatMoney(Math.abs(difference))} each (${sign}${formatMoney(Math.abs(difference * item.sellQty))} total, ` +
            `${percentage.toFixed(1)}%) vs highest loaded offer before filters ${formatMoney(bestPrice)}.`
        );
    }

    function createPricelistButton(traderId, onLoaded) {
        const pricelist = preferredPricelists.get(traderId);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tc-st-btn';
        button.style.cssText = 'padding:4px 8px; font-size:11px;';
        button.textContent = pricelist?.status === 'success' ? 'Reload pricelist' : 'Load pricelist';
        button.title = `Load trader ${traderId}'s full Weav3r pricelist (one request to weav3r.dev).`;
        button.addEventListener('click', () => {
            if (analysisRunning) {
                reportStatus('Wait for the current buyer search to finish before refreshing a preferred trader pricelist.');
                return;
            }
            loadPreferredPricelist(traderId, button).then(() => {
                onLoaded();
                scheduleAnalysisExpiry(getFreshnessDeadline(preferredPricelists.get(traderId)));
            });
        });
        return button;
    }

    async function loadPreferredPricelist(traderId, button) {
        if (button?.disabled) return;
        if (analysisRunning) {
            reportStatus('Wait for the current buyer search to finish before refreshing a preferred trader pricelist.');
            return;
        }
        const requestId = `weav3r-pricelist:${traderId}`;
        if (marketplaceRequestsInFlight.has(requestId)) return;
        marketplaceRequestsInFlight.add(requestId);
        if (button) {
            button.disabled = true;
            button.textContent = 'Loading...';
        }
        try {
            await withMarketplaceLookupLock(requestId, async () => {
                const reservation = await startWeav3rRequest(() => fetchWeav3rPricelist(traderId));
                if (!reservation.request) {
                    reportStatus('Smart Trader request cap reached. Wait before retrying the pricelist lookup.');
                    return;
                }
                invalidateCurrentAnalysis('', true);
                reportStatus(`Loading Weav3r pricelist for trader ${traderId}...`);
                const prices = await reservation.request;
                const storedResult = { status: 'success', prices, timestamp: Date.now() };
                preferredPricelists.set(traderId, storedResult);
                persistWeav3rPricelistCache(traderId, storedResult);
                reportStatus(`Loaded ${prices.size} Weav3r pricelist entries for trader ${traderId}.`);
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            const previous = getLastSuccessfulResult(preferredPricelists.get(traderId));
            preferredPricelists.set(traderId, { status: 'error', error: message, previous });
            console.warn(`[Smart Trader] Weav3r pricelist lookup failed: ${message}`);
            reportStatus(`Weav3r pricelist lookup failed for trader ${traderId}: ${message}`);
        } finally {
            marketplaceRequestsInFlight.delete(requestId);
            if (button) button.disabled = false;
        }
    }

    function fillPreferredTraderCard(card, traderId, items, traderMap, status = null) {
        card.replaceChildren();
        const offers = getPreferredOffers(traderId, items);
        const knownName = findKnownTraderName(traderId);
        const title = document.createElement('div');
        title.className = 'tc-st-card-header';
        const name = document.createElement('strong');
        name.style.cssText = 'flex:1 1 140px; min-width:0; overflow-wrap:anywhere;';
        name.textContent = knownName ? `${knownName} [${traderId}]` : `Trader #${traderId}`;
        const badges = document.createElement('span');
        badges.className = 'tc-st-card-details';
        const online = status?.online ?? 'unknown';
        badges.appendChild(
            createBadge(
                `Online status: ${online}`,
                online === 'online' ? 'tc-st-badge-up' : 'tc-st-badge-items',
                status?.timestamp
                    ? `Torn API checked at ${new Date(status.timestamp).toLocaleTimeString()}.`
                    : (status?.error ?? 'Online status unavailable. Run Find Best Buyers to check.')
            )
        );
        badges.appendChild(
            createBadge(
                status?.state === 'in_torn' ? 'In Torn' : status?.state === 'traveling' ? 'Traveling or abroad' : 'Location unknown',
                'tc-st-badge-items',
                'Location from the Torn API; preferred prices are not checked against the selected filters.'
            )
        );
        badges.appendChild(
            createBadge(
                `${offers.filter((offer) => offer.price > 0 && !offer.stale).length}/${items.length} fresh prices`,
                'tc-st-badge-items'
            )
        );
        const statusDetail = document.createElement('span');
        statusDetail.style.cssText = 'display:block; font-size:10px; font-weight:normal; color:#aaa;';
        statusDetail.textContent = status?.timestamp
            ? `Status checked at ${new Date(status.timestamp).toLocaleTimeString()}.`
            : (status?.error ?? 'Status has not been checked.');
        const tradeNote = buildTradeNote(
            offers
                .filter((offer) => offer.price > 0 && !offer.stale)
                .map((offer) => ({ quantity: offer.item.sellQty, name: offer.item.name, unitPrice: offer.price }))
        );
        const titleActions = document.createElement('div');
        titleActions.className = 'tc-st-card-actions';
        if (tradeNote) titleActions.appendChild(createCopyNoteButton(tradeNote));
        titleActions.appendChild(createTradeLink(traderId, tradeNote));
        titleActions.appendChild(createPricelistButton(traderId, () => fillPreferredTraderCard(card, traderId, items, traderMap, status)));
        name.appendChild(badges);
        name.appendChild(statusDetail);
        title.append(name, titleActions);
        card.appendChild(title);

        const pricelist = preferredPricelists.get(traderId);
        if (pricelist?.status === 'error') {
            const pricelistError = document.createElement('p');
            pricelistError.style.cssText = 'margin:6px 0; overflow-wrap:anywhere; color:#e57373;';
            pricelistError.textContent = `Weav3r pricelist lookup failed: ${pricelist.error}`;
            card.appendChild(pricelistError);
        }

        offers.forEach(({ item, result, price, source, stale, quote }) => {
            const row = document.createElement('p');
            row.style.cssText = 'margin:6px 0; overflow-wrap:anywhere;';
            if (price > 0) {
                row.textContent = describePreferredOffer(item, price, source, traderMap[item.id]?.bestObservedPrice ?? 0);
                if (stale) row.textContent = `Stale estimate (excluded from fresh recommendations): ${row.textContent}`;
                if (quote?.bulkThreshold && quote.bulkBuyPrice)
                    row.textContent += ' Bulk pricing available; payout semantics unconfirmed, base-price estimate only.';
            } else if (isFreshMarketplaceResult(pricelist)) {
                row.textContent = `${item.name}: No Weav3r offer found, including the trader's pricelist.`;
            } else if (pricelist?.status === 'success') {
                row.textContent = `${item.name}: The pricelist has expired; run Find Best Buyers or reload it to check for an offer.`;
            } else if (!result) {
                row.textContent = `${item.name}: Weav3r offers not loaded. Run Find Best Buyers or use the individual refresh buttons.`;
            } else if (result.status === 'error') {
                row.textContent = `${item.name}: Weav3r lookup failed: ${result.error}`;
            } else if (!isFreshMarketplaceResult(result)) {
                row.textContent = `${item.name}: Weav3r item offers have expired; reload before checking availability.`;
            } else {
                row.textContent = `${item.name}: No Weav3r offer found. Refresh the pricelist to check for omitted traders.`;
            }
            card.appendChild(row);
        });
    }

    function renderTradeCards(
        groupedTrades,
        unassignedItems,
        cardsDeck,
        preferredTraderIds = [],
        singleItemBuyers = false,
        startIndex = 0,
        benchmarkLabel = 'best eligible',
        allItems = null
    ) {
        groupedTrades.forEach((trade, index) => {
            const trader = trade.trader;
            const traderId = getTraderId(trader);
            const card = document.createElement('div');
            card.className = 'tc-st-trade-card';

            const header = document.createElement('div');
            header.className = 'tc-st-card-header';

            const traderDetails = document.createElement('div');
            traderDetails.className = 'tc-st-card-details';

            const tradeNumber = document.createElement('span');
            tradeNumber.style.cssText = 'font-size:13px; font-weight:bold; color:#ffffff;';
            const position = index + startIndex;
            tradeNumber.textContent = singleItemBuyers
                ? position === 0
                    ? 'Best eligible buyer: '
                    : `Buyer ${position + 1}: `
                : `Trade ${position + 1}: `;
            traderDetails.appendChild(tradeNumber);

            if (traderId) {
                const profileLink = document.createElement('a');
                const profileUrl = new URL('https://www.torn.com/profiles.php');
                profileUrl.searchParams.set('XID', String(traderId));
                profileLink.href = profileUrl.href;
                profileLink.target = '_blank';
                profileLink.rel = 'noopener noreferrer';
                profileLink.className = 'tc-st-trader-link';
                profileLink.title = `View ${getTraderName(trader)}'s Torn profile`;
                profileLink.textContent = `${getTraderName(trader)} [${traderId}]`;
                tradeNumber.appendChild(profileLink);
            } else {
                const traderName = document.createElement('span');
                traderName.className = 'tc-st-trader-link';
                traderName.textContent = getTraderName(trader);
                tradeNumber.appendChild(traderName);
            }
            if (preferredTraderIds.includes(traderId)) {
                traderDetails.appendChild(
                    createBadge('Preferred trader', 'tc-st-badge-preferred', 'This player ID is in your preferred trader settings.')
                );
            }

            const upvotes = trader.rating.upvotes;
            const downvotes = trader.rating.downvotes;
            const sources = new Set(trade.items.map((entry) => entry.trader?.source ?? trader.source));
            traderDetails.appendChild(
                createBadge(
                    trader.source === 'tornexchange'
                        ? `TE net votes: ${trader.vote_score}`
                        : trader.reputationKnown === false
                          ? 'W3 reputation unavailable'
                          : `👍 ${formatNum(upvotes)} / 👎 ${formatNum(downvotes)}`,
                    'tc-st-badge-up',
                    trader.source === 'tornexchange'
                        ? 'Net vote score; upvote and downvote counts are unknown.'
                        : 'Feedback from the header observation only. Each item quote must independently meet the filters.'
                )
            );
            traderDetails.appendChild(createBadge(`${trade.items.length} item(s)`, 'tc-st-badge-items'));
            traderDetails.appendChild(
                createBadge(
                    sources.size > 1 ? 'W3 + TE' : trader.source === 'tornexchange' ? 'TE' : 'W3',
                    trader.source === 'tornexchange' ? 'tc-st-badge-te' : 'tc-st-badge-w3',
                    'Each item row identifies the provider of its selected price. Feedback is not shared between sources.'
                )
            );

            if (trader.last_action > 0) {
                const activity = document.createElement('span');
                activity.style.cssText = 'color:#888888; font-size:10px;';
                activity.textContent = `Active: ${formatTimeAgo(trader.last_action)}`;
                traderDetails.appendChild(activity);
            }

            const actions = document.createElement('div');
            actions.className = 'tc-st-card-actions';
            actions.appendChild(
                createCopyButton(
                    'Copy Items',
                    () => trade.items.map((entry) => `${formatNum(entry.item.sellQty)}x ${entry.item.name}`).join(', '),
                    'Trade item names and quantities copied.'
                )
            );

            const tradeNote = buildTradeNote(
                trade.items.map((entry) => ({
                    quantity: entry.item.sellQty,
                    name: entry.item.name,
                    unitPrice: entry.unitPrice
                }))
            );
            if (tradeNote) actions.appendChild(createCopyNoteButton(tradeNote));
            if (traderId) actions.appendChild(createTradeLink(traderId, tradeNote));

            header.append(traderDetails, actions);
            card.appendChild(header);

            const itemList = document.createElement('div');
            itemList.style.cssText = 'margin-top:8px; font-size:12px;';
            trade.items.forEach((entry) => {
                const itemRow = document.createElement('div');
                itemRow.className = 'tc-st-item-row';

                const itemSummary = document.createElement('span');
                itemSummary.append(document.createTextNode(`${formatNum(entry.item.sellQty)}x `));
                const itemName = document.createElement('strong');
                itemName.textContent = entry.item.name;
                itemSummary.append(itemName, document.createTextNode(` @ ${formatMoney(entry.unitPrice)}`));
                const source = entry.trader?.source ?? trader.source;
                itemSummary.appendChild(
                    document.createTextNode(` (${source === 'tornexchange' ? 'TE' : 'W3'}${entry.trader?.sponsored ? '; sponsored' : ''})`)
                );

                const priceBadge = document.createElement('span');
                priceBadge.style.cssText = entry.isBestFit
                    ? 'color:#b4da78; font-size:11px; font-weight:bold; margin-left:4px;'
                    : 'color:#ffadad; font-size:11px; font-weight:bold; margin-left:4px;';
                if (entry.isBestFit) {
                    priceBadge.textContent = benchmarkLabel === 'best eligible' ? '(Best eligible)' : '(At price-filter benchmark)';
                    priceBadge.title =
                        benchmarkLabel === 'best eligible'
                            ? 'Highest eligible fresh base-price offer among the loaded candidates.'
                            : 'Highest reputation-qualified loaded offer, or highest loaded offer if none qualify.';
                } else {
                    priceBadge.textContent = `(${Math.abs(entry.diffPct).toFixed(1)}% below ${benchmarkLabel})`;
                    priceBadge.title = `Offer difference: ${formatMoney(Math.abs(entry.diffCashUnit))} each, ${formatMoney(Math.abs(entry.diffCashTotal))} total, compared with ${formatMoney(entry.maxPrice)}.`;
                }
                itemSummary.appendChild(priceBadge);

                const total = document.createElement('span');
                total.style.cssText = 'color:#85b922; font-weight:bold;';
                total.textContent = formatMoney(entry.totalPrice);
                itemRow.append(itemSummary, total);
                itemList.appendChild(itemRow);
            });
            card.appendChild(itemList);

            if (allItems) {
                const missing = allItems.filter((item) => !trade.items.some((entry) => entry.item.id === item.id));
                const note = document.createElement('p');
                note.textContent = `Not included: ${missing.map((item) => item.name).join(', ')}.`;
                card.appendChild(note);
            }

            if (trade.items.length > 1) {
                const subtotal = document.createElement('div');
                subtotal.style.cssText = 'text-align:right; margin-top:6px; font-size:13px; font-weight:bold;';
                subtotal.textContent = `Trade subtotal: ${formatMoney(trade.total)}`;
                card.appendChild(subtotal);
            }
            cardsDeck.appendChild(card);
        });

        if (unassignedItems.length > 0) {
            const unassignedBox = document.createElement('div');
            unassignedBox.style.cssText = 'margin-top:10px; color:#e05252; font-size:11px; font-weight:bold;';
            const heading = document.createElement('p');
            heading.textContent = 'No buyers met the loaded filters for:';
            const items = document.createElement('p');
            items.style.cssText = 'color:#999999; font-weight:normal;';
            items.textContent = unassignedItems.map((item) => `${formatNum(item.sellQty)}x ${item.name}`).join(', ');
            unassignedBox.append(heading, items);
            cardsDeck.appendChild(unassignedBox);
        }
    }

    function appendAnalysisMessage(cardsDeck, message, heading = false) {
        const element = document.createElement(heading ? 'h3' : 'p');
        element.style.cssText = 'clear:both; font-size:12px; line-height:1.4; overflow-wrap:anywhere; margin:10px 0 6px;';
        element.textContent = message;
        cardsDeck.appendChild(element);
    }

    function renderLimitedTradeCards(
        trades,
        unassignedItems,
        cardsDeck,
        preferredTraderIds,
        buyersToShow,
        benchmarkLabel,
        allItems = null
    ) {
        const initialTrades = trades.slice(0, buyersToShow);
        renderTradeCards(initialTrades, unassignedItems, cardsDeck, preferredTraderIds, false, 0, benchmarkLabel, allItems);
        if (initialTrades.length === trades.length) return;

        const moreButton = document.createElement('button');
        moreButton.type = 'button';
        moreButton.className = 'tc-st-btn';
        moreButton.textContent = `Show more (${trades.length - initialTrades.length})`;
        const moreCards = document.createElement('div');
        moreButton.addEventListener(
            'click',
            () => {
                renderTradeCards(
                    trades.slice(initialTrades.length),
                    [],
                    moreCards,
                    preferredTraderIds,
                    false,
                    initialTrades.length,
                    benchmarkLabel,
                    allItems
                );
                moreButton.hidden = true;
            },
            { once: true }
        );
        cardsDeck.appendChild(moreButton);
        cardsDeck.appendChild(moreCards);
    }

    function renderMarketplaceEvidence(items, traderMap, container, acquisitionMessage = '') {
        const cardsDeck = document.createElement('details');
        cardsDeck.style.cssText = 'clear:both; font-size:12px; overflow-wrap:anywhere; margin-top:10px;';
        const summary = document.createElement('summary');
        summary.textContent = 'Marketplace details (data age, warnings and stale estimates)';
        cardsDeck.appendChild(summary);
        container.appendChild(cardsDeck);
        if (acquisitionMessage) appendAnalysisMessage(cardsDeck, acquisitionMessage);
        appendAnalysisMessage(
            cardsDeck,
            'Best among loaded eligible offers. Provider coverage is limited; base-price estimates are not guaranteed payouts.'
        );
        items.forEach((item) => {
            const data = traderMap[item.id];
            const age = data.receivedAt ? formatTimeAgo(data.receivedAt / 1000) : 'unknown';
            const providerAge = data.generatedAt ? formatTimeAgo(data.generatedAt) : 'unknown';
            appendAnalysisMessage(
                cardsDeck,
                `${item.name}: Weav3r received ${age}; provider generated ${providerAge}. ${[...data.errors, ...data.notes].join(' ')}`
            );
            if (!isUsableMarketplaceResult(weav3rResults.get(item.id))) {
                const retryRow = document.createElement('div');
                retryRow.style.cssText = 'display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin:4px 0 8px;';
                const explanation = document.createElement('span');
                explanation.textContent = `This item has no usable Weav3r result. Retry only this item, or adjust the filters if its offer data is available.`;
                const retryButton = document.createElement('button');
                retryButton.type = 'button';
                retryButton.className = 'tc-st-btn';
                retryButton.textContent = 'Retry this item';
                const retryStatus = document.createElement('span');
                retryStatus.setAttribute('role', 'status');
                retryStatus.style.cssText = 'color:#aaa; font-size:10px;';
                retryButton.addEventListener('click', async () => {
                    removeSharedMarketplaceCache(getSharedMarketplaceCacheKey('weav3r_item', item.id));
                    const loaded = await loadWeav3rForItem(item.id, item.name, retryButton, retryStatus);
                    if (loaded) await runBuyerAnalysis({ skipMarketplaceAcquisition: true });
                });
                retryRow.append(explanation, retryButton, retryStatus);
                cardsDeck.appendChild(retryRow);
            }
            if (data.teReceivedAt) {
                appendAnalysisMessage(
                    cardsDeck,
                    `${item.name}: TornExchange received ${formatTimeAgo(data.teReceivedAt / 1000)}; provider generation time unknown.`
                );
            }
            const bulkKnown = [...preferredPricelists.values()].some((result) => {
                const quote = getLastSuccessfulResult(result)?.prices.get(item.id);
                return quote?.bulkThreshold && quote.bulkBuyPrice;
            });
            if (bulkKnown) {
                appendAnalysisMessage(
                    cardsDeck,
                    `${item.name}: a loaded pricelist has bulk pricing. Semantics are unconfirmed; recommendations use base prices only.`
                );
            }
            if (data.staleOffers.length > 0) {
                const offers = [...data.staleOffers].sort(compareTraderOffers);
                appendAnalysisMessage(
                    cardsDeck,
                    `Stale/failed-refresh estimates, excluded from recommendations for ${item.name}: ${offers
                        .slice(0, 3)
                        .map((offer) => `${getTraderName(offer)} (${offer.source}): ${formatMoney(offer.price)} each`)
                        .join('; ')}.${offers.length > 3 ? ` ${offers.length - 3} more omitted.` : ''}`
                );
            }
        });
    }

    function renderStaleComparisons(items, traderMap, cardsDeck, buyersToShow) {
        items.forEach((item) => {
            const data = traderMap[item.id];
            if (data.traders.length > 0) return;
            const offers = [...data.staleOffers].sort(compareTraderOffers).slice(0, buyersToShow);
            if (offers.length === 0) return;

            appendAnalysisMessage(cardsDeck, `${item.name}: outdated prices for comparison only`, true);
            appendAnalysisMessage(
                cardsDeck,
                'Not recommendations: prices, activity and reputation may have changed and filters have not been checked. Verify with the trader.'
            );
            offers.forEach((offer) => {
                const row = document.createElement('p');
                row.style.cssText = 'font-size:12px; line-height:1.4; overflow-wrap:anywhere; margin:4px 0;';
                const traderId = getTraderId(offer);
                const name = document.createElement(traderId ? 'a' : 'span');
                name.textContent = traderId ? `${getTraderName(offer)} [${traderId}]` : getTraderName(offer);
                if (traderId) {
                    name.href = `https://www.torn.com/profiles.php?XID=${traderId}`;
                    name.target = '_blank';
                    name.rel = 'noopener noreferrer';
                    name.className = 'tc-st-trader-link';
                }
                const timestamp = offer.source === 'tornexchange' ? data.teReceivedAt / 1000 : data.generatedAt || data.receivedAt / 1000;
                const ageLabel = offer.source === 'tornexchange' || !data.generatedAt ? 'received' : 'provider generated';
                const age = timestamp > Date.now() / 1000 ? 'unknown' : formatTimeAgo(timestamp);
                row.append(name, document.createTextNode(`: ${formatMoney(offer.price)} each (${offer.source}, ${ageLabel} ${age}).`));
                cardsDeck.appendChild(row);
            });
        });
    }

    function renderBuyerAlternatives(result, items, config, traderMap, cardsDeck, preferredStatuses = new Map()) {
        const { preferredTraderIds } = config;
        const displayedTrades = renderFullBasketBuyers(result, items, preferredTraderIds, config.buyersToShow, cardsDeck);
        if (items.length === 1) {
            renderPreferredTraders(items, traderMap, preferredTraderIds, cardsDeck, displayedTrades, preferredStatuses);
            return;
        }
        const otherOptions = document.createElement('details');
        otherOptions.className = 'tc-st-other-options';
        const otherOptionsSummary = document.createElement('summary');
        otherOptionsSummary.textContent = 'Other buying options and comparisons';
        otherOptions.appendChild(otherOptionsSummary);
        cardsDeck.appendChild(otherOptions);
        renderPreferredTraders(items, traderMap, preferredTraderIds, otherOptions, displayedTrades, preferredStatuses);
        if (result.partialBaskets.length > 0) {
            appendAnalysisMessage(otherOptions, 'Partial baskets (not full-basket recommendations)', true);
            appendAnalysisMessage(
                otherOptions,
                'These are alternative partial trades, not a combined plan; check for overlapping items before trading. Only listed items are included in each estimate.'
            );
            appendAnalysisMessage(
                otherOptions,
                'Other selected items have no eligible offer from that buyer in the loaded data. Refresh outdated offers or review your filters; see Marketplace details for source warnings.'
            );
            renderLimitedTradeCards(result.partialBaskets, [], otherOptions, preferredTraderIds, config.buyersToShow, 'best eligible', items);
        }
        appendAnalysisMessage(otherOptions, `Per-item alternatives: ${formatMoney(result.perItemTotal)} base estimate`, true);
        renderLimitedTradeCards(
            result.perItemGrouped,
            result.perItemUnassigned,
            otherOptions,
            preferredTraderIds,
            config.buyersToShow,
            'best eligible'
        );
        appendAnalysisMessage(otherOptions, 'Optional consolidation comparison', true);
        const consolidatedTotal = result.grouped.reduce((total, trade) => total + trade.total, 0);
        appendAnalysisMessage(
            otherOptions,
            `Configured cluster bonus: ${formatMoney(consolidatedTotal)}; ${formatMoney(Math.max(0, result.perItemTotal - consolidatedTotal))} less than the best loaded per-item assignments. The grouping bonus is not cash revenue.`
        );
        renderLimitedTradeCards(
            result.grouped,
            result.unassigned,
            otherOptions,
            preferredTraderIds,
            config.buyersToShow,
            'price-filter benchmark'
        );
    }

    function renderFullBasketBuyers(result, items, preferredTraderIds, buyersToShow, cardsDeck) {
        const singleItem = items.length === 1;
        appendAnalysisMessage(cardsDeck, singleItem ? 'Top buyers' : 'Full-basket buyers', true);
        if (result.baskets.length > 0) {
            const initial = result.baskets.slice(0, buyersToShow);
            const count = document.createElement('p');
            count.textContent = `Showing ${initial.length} of ${result.baskets.length} eligible buyers.`;
            count.style.cssText = 'font-size:12px; line-height:1.4; margin:4px 0 8px;';
            cardsDeck.appendChild(count);
            renderTradeCards(initial, [], cardsDeck, preferredTraderIds, singleItem);
            if (initial.length < result.baskets.length) {
                const moreButton = document.createElement('button');
                moreButton.type = 'button';
                moreButton.className = 'tc-st-btn';
                moreButton.textContent = `Show more (${result.baskets.length - initial.length})`;
                const moreCards = document.createElement('div');
                moreButton.addEventListener(
                    'click',
                    () => {
                        renderTradeCards(
                            result.baskets.slice(initial.length),
                            [],
                            moreCards,
                            preferredTraderIds,
                            singleItem,
                            initial.length
                        );
                        count.textContent = `Showing ${result.baskets.length} of ${result.baskets.length} eligible buyers.`;
                        moreButton.hidden = true;
                    },
                    { once: true }
                );
                cardsDeck.appendChild(moreButton);
                cardsDeck.appendChild(moreCards);
            }
            return initial;
        } else {
            appendAnalysisMessage(
                cardsDeck,
                singleItem
                    ? 'No eligible buyers have fresh offers matching the selected filters.'
                    : `No single eligible trader has fresh, filter-matching offers for all ${items.length} selected items.`
            );
            if (!singleItem) renderMostCoveredTrader(items, result.partialBaskets, preferredTraderIds, cardsDeck);
        }
        return [];
    }

    function renderMostCoveredTrader(items, partialBaskets, preferredTraderIds, cardsDeck) {
        const coverageByTrader = new Map();
        const getCoverage = (traderId, trader = null) => {
            const key = String(traderId);
            let coverage = coverageByTrader.get(key);
            if (!coverage) {
                coverage = {
                    traderId: Number(traderId),
                    trader,
                    itemIds: new Set(),
                    eligibleItemIds: new Set(),
                    preferredItemIds: new Set()
                };
                coverageByTrader.set(key, coverage);
            } else if (!coverage.trader && trader) {
                coverage.trader = trader;
            }
            return coverage;
        };

        partialBaskets.forEach((basket) => {
            const traderId = getTraderId(basket.trader);
            if (!traderId) return;
            const coverage = getCoverage(traderId, basket.trader);
            basket.items.forEach(({ item }) => {
                coverage.itemIds.add(item.id);
                coverage.eligibleItemIds.add(item.id);
            });
        });

        preferredTraderIds.forEach((traderId) => {
            const coverage = getCoverage(traderId);
            getPreferredOffers(traderId, items).forEach((offer) => {
                if (!(offer.price > 0) || offer.stale) return;
                coverage.itemIds.add(offer.item.id);
                coverage.preferredItemIds.add(offer.item.id);
            });
        });

        const mostCovered = [...coverageByTrader.values()]
            .filter((coverage) => coverage.itemIds.size > 0)
            .sort(
                (left, right) =>
                    right.itemIds.size - left.itemIds.size ||
                    right.eligibleItemIds.size - left.eligibleItemIds.size ||
                    left.traderId - right.traderId
            )[0];
        if (!mostCovered) {
            appendAnalysisMessage(
                cardsDeck,
                'No loaded trader prices cover any selected items, so missing items cannot be identified yet.'
            );
            return;
        }

        const missing = items.filter((item) => !mostCovered.itemIds.has(item.id));
        const knownName = mostCovered.trader ? getTraderName(mostCovered.trader) : findKnownTraderName(mostCovered.traderId);
        const traderName = knownName ? `${knownName} [${mostCovered.traderId}]` : `Trader #${mostCovered.traderId}`;
        const evidence = [];
        if (mostCovered.eligibleItemIds.size > 0) evidence.push('eligible marketplace offers');
        if (mostCovered.preferredItemIds.size > 0) evidence.push('preferred-trader comparison prices');
        const missingText =
            missing.length > 0 ? ` Missing from this trader's loaded data: ${missing.map((item) => item.name).join(', ')}.` : '';
        const preferredNote =
            mostCovered.preferredItemIds.size > 0 ? ' Preferred-trader prices are not filtered by eligibility or status.' : '';
        appendAnalysisMessage(
            cardsDeck,
            `Most loaded coverage: ${traderName} has prices for ${mostCovered.itemIds.size}/${items.length} selected items (${evidence.join(' and ')}).${missingText}${preferredNote}`
        );
    }

    function handleBuyerAnalysisAction() {
        const now = Date.now();
        if (now - lastBuyerActionAt < BUYER_ACTION_DEBOUNCE_MS) return;
        lastBuyerActionAt = now;

        if (!analysisRunning) {
            runBuyerAnalysis();
            return;
        }

        const waitingForRateLimit = activeMarketplaceQueue?.waitingForRateLimit;
        if (cancelActiveMarketplaceQueue()) {
            reportStatus(
                waitingForRateLimit
                    ? 'Search cancelled before the next marketplace request. Loaded data will be analyzed.'
                    : 'Stopping after the current marketplace request. Loaded data will be analyzed.'
            );
            return;
        }

        analysisGeneration += 1;
        cancelActiveTornStatusRequests();
        reportStatus('Buyer search cancelled. Active Torn API status checks were stopped.');
    }

    async function runBuyerAnalysis({ skipMarketplaceAcquisition = false } = {}) {
        const runButton = document.getElementById('tc-st-btn-run');
        const itemsById = new Map();
        selectedItems.forEach((item) => {
            const existing = itemsById.get(item.id);
            if (existing) {
                existing.sellQty += item.sellQty;
            } else {
                itemsById.set(item.id, { ...item });
            }
        });
        const items = [...itemsById.values()];
        const resultsBox = document.getElementById('tc-st-results-container');
        const statusEl = document.getElementById('tc-st-results-status');
        const cardsDeck = document.getElementById('tc-st-cards-deck');

        if (analysisRunning || !runButton || !resultsBox || !statusEl || !cardsDeck) return;
        if (items.length === 0) {
            resultsBox.style.display = 'block';
            cardsDeck.replaceChildren();
            reportStatus('Select at least one inventory item before analyzing buyers.');
            return;
        }
        if (marketplaceRequestsInFlight.size > 0) {
            reportStatus('Wait for the current marketplace lookup to finish before analyzing buyers.');
            return;
        }

        let config;
        try {
            config = getConfig();
        } catch (error) {
            reportStatus('Settings could not be read. Check userscript storage permissions.');
            console.error('[Smart Trader] Settings could not be read:', error.message);
            return;
        }

        analysisRunning = true;
        const currentGeneration = ++analysisGeneration;
        if (analysisExpiryTimer !== null) clearTimeout(analysisExpiryTimer);
        analysisExpiryTimer = null;
        analysisExpiresAt = Infinity;
        runButton.disabled = false;
        runButton.textContent = 'Stop Search';
        resultsBox.style.display = 'block';
        cardsDeck.replaceChildren();
        statusEl.textContent = 'Loading missing marketplace data...';
        let expiryDeadline = Infinity;

        try {
            const acquisition = skipMarketplaceAcquisition
                ? { message: 'Reanalyzed already loaded marketplace data after the item retry', cancelled: false }
                : await acquireMarketplaceDataForAnalysis(items, config, statusEl);
            if (currentGeneration !== analysisGeneration) return;

            expiryDeadline = Math.min(
                ...items.map((item) => getFreshnessDeadline(weav3rResults.get(item.id))),
                ...(config.teEnabled ? [getFreshnessDeadline(teBulkState, TE_BULK_CACHE_TTL_MS)] : []),
                ...config.preferredTraderIds.map((traderId) => getFreshnessDeadline(preferredPricelists.get(traderId)))
            );
            runButton.disabled = true;
            runButton.textContent = 'Analyzing...';

            const traderMap = {};
            const sourceErrors = new Set();
            items.forEach((item) => {
                const itemData = getItemTraders(item.id, config);
                traderMap[item.id] = itemData;
                itemData.errors.forEach((error) => sourceErrors.add(`${item.name}: ${error}`));
            });

            const hasCurrentTornExchangeData =
                config.teEnabled && isUsableMarketplaceResult(teBulkState, TE_BULK_CACHE_TTL_MS);
            const preferredStatuses = new Map();
            const preferredDeadline = Date.now() + TORN_STATUS_ANALYSIS_DEADLINE_MS;
            await Promise.all(
                config.preferredTraderIds.map(async (traderId) => {
                    const status = await verifyTraderLiveStatus(traderId, config.apiKey, preferredStatuses, preferredDeadline);
                    preferredStatuses.set(traderId, status);
                })
            );
            if (currentGeneration !== analysisGeneration) return;
            const hasMarketplaceData = items.some(
                (item) => isUsableMarketplaceResult(weav3rResults.get(item.id)) || hasCurrentTornExchangeData
            );
            if (!hasMarketplaceData) {
                const prompt = document.createElement('p');
                prompt.style.cssText = 'font-size:12px; line-height:1.4; margin:0 0 8px;';
                prompt.textContent =
                    'No usable marketplace offers are available. The provider may not have newer data yet; trying again immediately may return the same prices.';
                cardsDeck.appendChild(prompt);
                renderStaleComparisons(items, traderMap, cardsDeck, config.buyersToShow);
                renderPreferredTraders(items, traderMap, config.preferredTraderIds, cardsDeck, [], preferredStatuses);
                renderMarketplaceEvidence(items, traderMap, cardsDeck, acquisition.message);
                reportStatus(
                    acquisition.cancelled
                        ? 'Search cancelled; analyzing data already loaded. No usable offers are available.'
                        : 'No usable offers are available. Very old prices were excluded; see Marketplace details.'
                );
                return;
            }

            const result = await groupTradesAsync(
                items,
                traderMap,
                config,
                (message) => {
                    if (currentGeneration === analysisGeneration) statusEl.textContent = message;
                },
                preferredStatuses
            );
            if (currentGeneration !== analysisGeneration) return;

            renderBuyerAlternatives(result, items, config, traderMap, cardsDeck, preferredStatuses);
            renderStaleComparisons(items, traderMap, cardsDeck, config.buyersToShow);
            renderMarketplaceEvidence(items, traderMap, cardsDeck, acquisition.message);
            if (result.grouped.length === 0) {
                const emptyMessage = document.createElement('p');
                emptyMessage.textContent =
                    sourceErrors.size > 0
                        ? 'No recommendations from the loaded sources. Some marketplace data is missing or unavailable; review the source messages.'
                        : 'No buyers matched the loaded marketplace data and selected filters.';
                cardsDeck.prepend(emptyMessage);
            }

            const totalYield = result.grouped.reduce((sum, trade) => sum + trade.total, 0);
            const summary =
                items.length === 1
                    ? [
                          `Analysis complete: ${result.baskets.length} eligible buyer(s) among loaded offers.`,
                          result.baskets.length > 0
                              ? `Best eligible base estimate: ${formatMoney(result.perItemTotal)}.`
                              : 'No eligible base-price estimate is available.',
                          acquisition.message
                      ]
                    : [
                          `Analysis complete: ${result.baskets.length} full-basket buyer(s) among loaded eligible offers.`,
                          `Per-item base estimate: ${formatMoney(result.perItemTotal)}. Consolidation estimate: ${formatMoney(totalYield)}.`,
                          acquisition.message
                      ];
            if (sourceErrors.size > 0) {
                summary.push('Marketplace data may be incomplete; see Marketplace details.');
            }
            if (result.unknownActivityCount > 0) {
                summary.push(`${result.unknownActivityCount} trader record(s) lacked recent activity data and were excluded.`);
            }
            if (result.statusErrors.length > 0) {
                summary.push(`Some Torn status checks were unknown: ${result.statusErrors.slice(0, 3).join(' ')}`);
            }
            reportStatus(summary.join(' '));
        } catch (error) {
            if (currentGeneration === analysisGeneration) {
                reportStatus(`Buyer analysis failed: ${error.message}`);
                console.error('[Smart Trader] Buyer analysis failed:', error.message);
            }
        } finally {
            analysisRunning = false;
            runButton.disabled = false;
            runButton.textContent = '🚀 Find Best Buyers';
            if (currentGeneration === analysisGeneration) scheduleAnalysisExpiry(expiryDeadline);
            if (currentGeneration !== analysisGeneration && resultsBox.style.display !== 'none') {
                statusEl.textContent = 'Analysis results were discarded because the selection or settings changed. Run the analysis again.';
            }
        }
    }

    // ==========================================
    // TRADE PAGE DESCRIPTION PREFILL
    // ==========================================
    function getTradeStartTarget(locationLike) {
        const hashParams = new URLSearchParams(String(locationLike.hash || '').replace(/^#\/?/, ''));
        const searchParams = new URLSearchParams(String(locationLike.search || ''));
        const step = hashParams.get('step') ?? searchParams.get('step');
        if (step !== 'start') return null;
        return toPositiveId(hashParams.get('userID') ?? searchParams.get('userID'));
    }

    function findTradeDescriptionInput(root) {
        // Torn's trade_initiate.js reads the description from `.init-trade .inputs textarea`.
        const selectors = ['.init-trade .inputs textarea', '.init-trade textarea'];
        for (const selector of selectors) {
            const input = root.querySelector(selector);
            if (input && !input.disabled && !input.readOnly && input.type !== 'hidden') return input;
        }
        return null;
    }

    function fillTradeDescription(input, note) {
        if (input.value) {
            if (scriptFilledTradeDescriptions.get(input) !== input.value) return false;
        }
        const value = input.maxLength > 0 ? note.slice(0, input.maxLength) : note;
        const prototype = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const valueSetter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
        if (valueSetter) {
            valueSetter.call(input, value);
        } else {
            input.value = value;
        }
        scriptFilledTradeDescriptions.set(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        // Torn enables its submit button from a keyup handler; this only updates local UI state.
        input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
        return true;
    }

    function stopActiveTradePrefillWait() {
        if (activeTradePrefillObserver) {
            activeTradePrefillObserver.disconnect();
            activeTradePrefillObserver = null;
        }
        if (activeTradePrefillTimeoutId !== null) {
            clearTimeout(activeTradePrefillTimeoutId);
            activeTradePrefillTimeoutId = null;
        }
    }

    function initTradePagePrefill() {
        stopActiveTradePrefillWait();
        const traderId = getTradeStartTarget(location);
        if (!traderId) return;
        const hashParams = new URLSearchParams(String(location.hash || '').replace(/^#\/?/, ''));
        const searchParams = new URLSearchParams(String(location.search || ''));
        const note = hashParams.get('description') || searchParams.get('description') || takePendingTradeNote(traderId);
        if (!note) return;

        const tryFill = () => {
            const input = findTradeDescriptionInput(document);
            if (!input) return false;
            fillTradeDescription(input, note);
            return true;
        };
        if (tryFill()) return;

        const observer = new MutationObserver(() => {
            if (tryFill()) {
                observer.disconnect();
                clearTimeout(activeTradePrefillTimeoutId);
                activeTradePrefillTimeoutId = null;
                activeTradePrefillObserver = null;
            }
        });
        activeTradePrefillObserver = observer;
        observer.observe(document.body, { childList: true, subtree: true });
        activeTradePrefillTimeoutId = setTimeout(() => {
            observer.disconnect();
            activeTradePrefillObserver = null;
            activeTradePrefillTimeoutId = null;
            console.warn('[Smart Trader] Trade description field not found; use Copy Note to fill it manually.');
        }, TRADE_DESCRIPTION_WAIT_MS);
    }

    // ==========================================
    // INITIALIZATION & OBSERVER
    // ==========================================
    function init() {
        if (location.pathname === '/trade.php') {
            initTradePagePrefill();
            if (typeof window.addEventListener === 'function') {
                window.addEventListener('hashchange', initTradePagePrefill);
                window.addEventListener('popstate', initTradePagePrefill);
            }
            return;
        }

        injectStyles();
        injectTopPanel();
        injectRowControls();

        let frameScheduled = false;
        const observer = new MutationObserver(() => {
            if (frameScheduled) return;
            frameScheduled = true;
            requestAnimationFrame(() => {
                frameScheduled = false;
                injectTopPanel();
                injectRowControls();
            });
        });

        observer.observe(document.body, {
            childList: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['data-item', 'data-rowkey', 'data-armoryid'],
            subtree: true
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
