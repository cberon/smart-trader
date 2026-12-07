// ==UserScript==
// @name         Torn City - Smart Trader
// @namespace    https://torn.com/
// @version      5.10.0
// @description  Compare manually loaded marketplace offers and prepare item trade recommendations on Torn.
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
        preferredTraderIds: []
    };

    const STORAGE_PREFIX = 'tc_smart_trader_';
    const TORN_STATUS_CACHE_TTL_MS = 60 * 1000;
    const TORN_REQUEST_WINDOW_MS = 60 * 1000;
    const TORN_REQUEST_LIMIT_PER_WINDOW = 50;
    const TORN_STATUS_CONCURRENCY = 4;
    const TORN_STATUS_ANALYSIS_DEADLINE_MS = 15 * 1000;
    const REQUEST_TIMEOUT_MS = 5000;
    const TE_BULK_CACHE_TTL_MS = 5 * 60 * 1000;
    const PENDING_TRADE_NOTE_KEY = 'pendingTradeNote';
    const PENDING_TRADE_NOTE_TTL_MS = 10 * 60 * 1000;
    const TRADE_DESCRIPTION_WAIT_MS = 30 * 1000;

    const selectedItems = new Map();
    const weav3rResults = new Map();
    const preferredPricelists = new Map();
    const traderTornStatusCache = new Map();
    const marketplaceRequestsInFlight = new Set();
    const activeTornStatusRequests = new Set();
    let analysisGeneration = 0;
    let analysisRunning = false;
    let tornCredentialRevision = 0;
    let lastSavedConfig = null;
    let teCredentialRevision = 0;
    let teBulkState = { status: 'idle', data: null, timestamp: 0, error: '' };
    let tornApiDisabledReason = '';
    let tornApiCooldownUntil = 0;
    const tornApiRequestTimes = [];

    function getStoredValue(key, fallbackValue) {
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

    function setStoredValue(key, value) {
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

    function getConfig() {
        return {
            apiKey: String(getStoredValue('tc_torn_api_key', DEFAULT_CONFIG.apiKey) ?? ''),
            minProfitPct: readNumber('tc_min_p_pct', DEFAULT_CONFIG.minProfitPct, 50, 100),
            minRatingPct: readNumber('tc_min_r_pct', DEFAULT_CONFIG.minRatingPct, 50, 100),
            minUpvotes: readNumber('tc_min_up', DEFAULT_CONFIG.minUpvotes, 0, 100),
            consolidationBoost: readNumber('tc_cluster_b', DEFAULT_CONFIG.consolidationBoost, 0, 25),
            activeOnly: readBoolean('tc_active_only', DEFAULT_CONFIG.activeOnly),
            lastActionMinutes: readNumber('tc_last_act_min', DEFAULT_CONFIG.lastActionMinutes, 5, 1440),
            teApiKey: String(getStoredValue('tc_te_api_key', DEFAULT_CONFIG.teApiKey) ?? ''),
            teEnabled: readBoolean('tc_te_enabled', DEFAULT_CONFIG.teEnabled),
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
            vote_score: Number.isFinite(Number(rawTrader.vote_score)) ? Number(rawTrader.vote_score) : 0,
            source
        };
    }

    function reportStatus(message) {
        const statusElement = document.getElementById('tc-st-results-status');
        if (statusElement) statusElement.textContent = message;
    }

    function cancelActiveTornStatusRequests() {
        [...activeTornStatusRequests].forEach((cancelRequest) => cancelRequest());
    }

    function invalidateCurrentAnalysis(message = '') {
        if (!analysisRunning) return;
        analysisGeneration += 1;
        cancelActiveTornStatusRequests();
        if (message) reportStatus(message);
    }

    function httpGet(url, provider, timeoutMs = REQUEST_TIMEOUT_MS, activeRequests = null, { allowArray = false } = {}) {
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
            if (typeof state !== 'string' || state.length === 0) {
                throw new Error('Torn API response did not include a valid player status.');
            }

            if (requestCredentialRevision !== tornCredentialRevision) {
                throw new Error('The Torn API key changed during the status check.');
            }

            const result = {
                state: ['traveling', 'abroad'].includes(state.toLowerCase()) ? 'traveling' : 'in_torn',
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
        const response = await httpGet(url, 'Weav3r');
        if (!Array.isArray(response.traders)) {
            throw new Error('Weav3r response did not include a traders list.');
        }

        return response.traders.map((trader) => {
            const normalized = normalizeTrader(trader, 'weav3r');
            if (!normalized) throw new Error('Weav3r returned an invalid trader record.');
            return normalized;
        });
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
            prices.set(itemId, Math.max(price, prices.get(itemId) ?? 0));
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
                    rating: {
                        upvotes: Math.max(voteScore, 0),
                        downvotes: Math.max(-voteScore, 0),
                        total: Math.abs(voteScore)
                    }
                },
                'tornexchange'
            );
            if (!normalized) throw new Error('TornExchange returned an invalid trader record.');
            return normalized;
        });
    }

    function mergeTraderSources(weav3rTraders, tornExchangeTraders) {
        const merged = [];
        const seenIds = new Set();
        const seenNames = new Set();

        [...weav3rTraders, ...tornExchangeTraders].forEach((trader) => {
            const traderId = getTraderId(trader);
            const normalizedName = getTraderName(trader).toLowerCase();
            if ((traderId && seenIds.has(traderId)) || seenNames.has(normalizedName)) return;
            if (traderId) seenIds.add(traderId);
            seenNames.add(normalizedName);
            merged.push(trader);
        });

        return merged;
    }

    function getItemTraders(itemId, config) {
        const weav3rResult = weav3rResults.get(itemId);
        const weav3rTraders = weav3rResult?.status === 'success' ? weav3rResult.traders : [];
        const tornExchangeTraders = [];
        const errors = [];

        if (!weav3rResult) {
            errors.push('Weav3r offers have not been loaded for this item.');
        } else if (weav3rResult.status === 'error') {
            errors.push(`Weav3r: ${weav3rResult.error}`);
        }

        if (config.teEnabled) {
            if (!config.teApiKey) {
                errors.push('TornExchange is enabled, but no API key is configured.');
            } else if (teBulkState.status === 'error') {
                errors.push(`TornExchange: ${teBulkState.error}`);
            } else if (teBulkState.status !== 'success' || Date.now() - teBulkState.timestamp >= TE_BULK_CACHE_TTL_MS) {
                errors.push('TornExchange listings have not been loaded or have expired.');
            } else {
                try {
                    tornExchangeTraders.push(...getTornExchangeTraders(teBulkState.data, itemId));
                } catch (error) {
                    errors.push(`TornExchange: ${error.message}`);
                }
            }
        }

        return {
            traders: mergeTraderSources(weav3rTraders, tornExchangeTraders),
            bestObservedPrice: [...weav3rTraders, ...tornExchangeTraders].reduce((maximum, trader) => Math.max(maximum, trader.price), 0),
            errors
        };
    }

    async function groupTradesAsync(items, traderMap, config, onStatusUpdate) {
        const trades = {};
        const unassigned = [];
        const maxAgeSec = (config.lastActionMinutes || 120) * 60;
        const deadlineAt = Date.now() + TORN_STATUS_ANALYSIS_DEADLINE_MS;
        const runStatusCache = new Map();
        const statusErrors = new Set();
        let unknownActivityCount = 0;

        for (const item of items) {
            const available = traderMap[item.id]?.traders ?? [];
            if (config.activeOnly) {
                unknownActivityCount += available.filter((trader) => getActivityStatus(trader, maxAgeSec) === 'unknown').length;
            }
            const reputableList = available.filter((trader) => {
                const upvotes = trader.rating.upvotes;
                const total = trader.rating.total || upvotes + trader.rating.downvotes;
                const ratingPct = total > 0 ? (upvotes / total) * 100 : 0;
                return trader.price > 0 && upvotes >= config.minUpvotes && ratingPct >= config.minRatingPct;
            });
            const benchmarkPool = reputableList.length > 0 ? reputableList : available;
            const maxPrice = benchmarkPool.reduce((maximum, trader) => Math.max(maximum, trader.price), 0);
            const preliminaryCandidates = available.filter((trader) => {
                if (trader.price <= 0) return false;
                if (config.activeOnly && getActivityStatus(trader, maxAgeSec) !== 'active') return false;

                const priceRatingPct = maxPrice > 0 ? (trader.price / maxPrice) * 100 : 0;
                if (priceRatingPct < config.minProfitPct) return false;
                const upvotes = trader.rating.upvotes;
                if (upvotes < config.minUpvotes) return false;
                const total = trader.rating.total || upvotes + trader.rating.downvotes;
                const ratingPct = total > 0 ? (upvotes / total) * 100 : 0;
                if (ratingPct < config.minRatingPct) return false;
                return true;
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
                .sort((left, right) => right.effectivePrice - left.effectivePrice);

            let bestTrader = null;
            if (!config.activeOnly) {
                bestTrader = rankedCandidates[0]?.trader ?? null;
            } else {
                if (rankedCandidates.some(({ trader }) => !getTraderId(trader))) {
                    statusErrors.add('Some marketplace trader records had no valid Torn player ID and could not be verified.');
                }
                const candidatesWithIds = rankedCandidates.filter(({ trader }) => getTraderId(trader)).map(({ trader }) => trader);

                for (let index = 0; index < candidatesWithIds.length; index += TORN_STATUS_CONCURRENCY) {
                    const batch = candidatesWithIds.slice(index, index + TORN_STATUS_CONCURRENCY);
                    if (onStatusUpdate) {
                        onStatusUpdate(`Checking Torn status for ${batch.length} candidate trader(s)...`);
                    }
                    const statuses = await Promise.all(
                        batch.map((trader) => verifyTraderLiveStatus(getTraderId(trader), config.apiKey, runStatusCache, deadlineAt))
                    );

                    statuses.forEach((status) => {
                        if (status.state === 'unknown' && status.error) statusErrors.add(status.error);
                    });
                    const eligibleIndex = statuses.findIndex((status) => status.state === 'in_torn');
                    if (eligibleIndex >= 0) {
                        bestTrader = batch[eligibleIndex];
                        break;
                    }
                }
            }

            if (bestTrader) {
                const key = getTraderKey(bestTrader);
                if (!trades[key]) {
                    trades[key] = { trader: bestTrader, items: [], total: 0 };
                }
                const subtotal = bestTrader.price * item.sellQty;
                const diffCashUnit = bestTrader.price - maxPrice;
                const diffCashTotal = diffCashUnit * item.sellQty;
                const diffPct = maxPrice > 0 ? (diffCashUnit / maxPrice) * 100 : 0;
                const isBestFit = diffCashUnit >= 0 || Math.abs(diffPct) < 0.05;

                trades[key].items.push({
                    item,
                    unitPrice: bestTrader.price,
                    maxPrice,
                    diffCashUnit,
                    diffCashTotal,
                    diffPct,
                    isBestFit,
                    totalPrice: subtotal
                });
                trades[key].total += subtotal;
            } else {
                unassigned.push(item);
            }
        }

        return {
            grouped: Object.values(trades).sort((a, b) => b.total - a.total),
            unassigned,
            statusErrors: Array.from(statusErrors),
            unknownActivityCount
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
                display: inline-flex !important;
                flex-wrap: wrap !important;
                align-items: center !important;
                gap: 3px !important;
                background: #1a1a1a !important;
                padding: 0 4px !important;
                border-radius: 3px !important;
                border: 1px solid #333333 !important;
                margin: 0 0 0 6px !important;
                min-height: 18px !important;
                height: auto !important;
                max-height: none !important;
                line-height: normal !important;
                vertical-align: middle !important;
                white-space: normal !important;
                box-sizing: border-box !important;
                font-family: Arial, Helvetica, sans-serif !important;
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
                .tc-st-filters-bar {
                    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)) !important;
                    gap: 8px !important;
                }
                .tc-item-row-ctrl {
                    margin-left: 2px !important;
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
                    <button type="button" class="tc-st-btn" id="tc-st-btn-settings" title="Open Settings (API Keys & Inactivity Window)" aria-expanded="false" aria-controls="tc-st-settings-box">⚙️ Settings</button>
                    <button type="button" class="tc-st-btn" id="tc-st-btn-sel-all">Select All Visible</button>
                    <button type="button" class="tc-st-btn" id="tc-st-btn-clear">Clear All</button>
                    <button type="button" class="tc-st-btn tc-st-btn-action" id="tc-st-btn-run">🚀 Find Best Buyers</button>
                </div>
            </div>
 
            <div id="tc-st-settings-box" class="tc-st-settings-panel">
                <div style="font-weight:bold; color:#fff; font-size:12px; margin-bottom:8px; display:flex; justify-content:space-between; align-items:center;">
                    <span>⚙️ Settings</span>
                    <button type="button" class="tc-st-btn" id="tc-st-settings-close" aria-label="Close settings">Close</button>
                </div>
                <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap:12px;">
                    <div>
                        <label for="tc-st-cfg-api-key" style="font-size:11px; color:#aaa; display:block; margin-bottom:3px;">Torn Public API Key</label>
                        <input type="password" id="tc-st-cfg-api-key" autocomplete="off" placeholder="Paste API Key here..." style="width:100%; box-sizing:border-box; height:22px; background:#0d0d0d; border:1px solid #333; color:#fff; font-size:11px; padding:0 6px; border-radius:3px;" />
                        <span style="font-size:10px; color:#777; display:block; margin-top:2px;">Used only for the Torn API profile selection to check travel status. A Public-level key is sufficient.</span>
                    </div>
                    <div>
                        <label for="tc-st-cfg-te-key" style="font-size:11px; color:#aaa; display:block; margin-bottom:3px;">TornExchange API Key (optional)</label>
                        <input type="password" id="tc-st-cfg-te-key" autocomplete="off" placeholder="TE API key..." style="width:100%; box-sizing:border-box; height:22px; background:#0d0d0d; border:1px solid #333; color:#fff; font-size:11px; padding:0 6px; border-radius:3px;" />
                        <span style="font-size:10px; color:#777; display:block; margin-top:2px;">Sent to TornExchange only when you choose to load its listings. Use the minimum access the provider supports.</span>
                        <button type="button" class="tc-st-btn" id="tc-st-btn-te-load" style="margin-top:5px;">Load TornExchange listings</button>
                        <span id="tc-st-te-status" role="status" aria-live="polite" style="font-size:10px; color:#aaa; display:block; margin-top:3px;"></span>
                    </div>
                    <div>
                        <label for="tc-st-cfg-action-min" style="font-size:11px; color:#aaa; display:block; margin-bottom:3px;">Max Inactivity Window (Minutes)</label>
                        <input type="number" id="tc-st-cfg-action-min" min="5" max="1440" style="width:100%; box-sizing:border-box; height:22px; background:#0d0d0d; border:1px solid #333; color:#fff; font-size:11px; padding:0 6px; border-radius:3px;" />
                        <span style="font-size:10px; color:#777; display:block; margin-top:2px;">Default: 120 mins (2h). Filters out idle buyers.</span>
                    </div>
                    <div style="display:flex; flex-direction:column; justify-content:flex-end;">
                        <label style="cursor:pointer; display:flex; align-items:center; justify-content:space-between; font-size:11px; color:#bbbbbb;">
                            <span>Query TornExchange</span>
                            <input type="checkbox" id="tc-st-chk-te-enabled" style="cursor:pointer; width:13px; height:13px; accent-color:#669c04; margin:0;" />
                        </label>
                        <span style="font-size:10px; color:#777; display:block; margin-top:2px;">TE vote_score is mapped into the rating pipeline so Min Rating &amp; Min Upvotes apply uniformly.</span>
                    </div>
                </div>
                <fieldset style="border:1px solid #333; margin:10px 0 0; padding:8px; min-width:0;">
                    <legend>Preferred Weav3r traders</legend>
                    <p style="font-size:10px; color:#aaa; margin:0 0 6px;">Enter up to three different Torn player IDs. Comparisons use loaded Weav3r offers and do not verify filters or live status.</p>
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
                        <tr><th scope="row" style="width:115px; text-align:left; vertical-align:top; padding:3px;">Data Storage</th><td style="padding:3px; overflow-wrap:anywhere;">Keys and settings are stored locally until changed or cleared; marketplace listings are held in page memory.</td></tr>
                        <tr><th scope="row" style="text-align:left; vertical-align:top; padding:3px;">Data Sharing</th><td style="padding:3px; overflow-wrap:anywhere;">Service owners: Torn API receives the Public key and trader IDs; Weav3r receives one item ID per item lookup, or one preferred trader ID per pricelist lookup; TornExchange receives its key for the manual bulk lookup.</td></tr>
                        <tr><th scope="row" style="text-align:left; vertical-align:top; padding:3px;">Purpose of Use</th><td style="padding:3px; overflow-wrap:anywhere;">Other: verify trader travel status, compare offers, and help prepare a player-initiated trade.</td></tr>
                        <tr><th scope="row" style="text-align:left; vertical-align:top; padding:3px;">Key Storage &amp; Sharing</th><td style="padding:3px; overflow-wrap:anywhere;">Keys are stored locally and sent in request URLs only to the service that uses each key; they are not shared with other users.</td></tr>
                        <tr><th scope="row" style="text-align:left; vertical-align:top; padding:3px;">Key Access Level</th><td style="padding:3px; overflow-wrap:anywhere;">Torn API: Public access with profile selection. TornExchange: use the minimum access required by the provider.</td></tr>
                    </tbody>
                </table>
                <p style="font-size:10px; color:#aaa; line-height:1.4;">
                    Marketplace lookups are user-triggered: one item ID goes to Weav3r per item lookup, one preferred trader ID per Load pricelist click, and TornExchange receives its key only when you click the load button. Review the
                    <a href="https://weav3r.dev/terms" target="_blank" rel="noopener noreferrer">Weav3r terms</a> and
                    <a href="https://tornexchange.com/tos" target="_blank" rel="noopener noreferrer">TornExchange terms</a>
                    before using either provider. External marketplace integrations have not been approved by Torn staff.
                </p>
            </div>
 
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
                                    Requires the buyer to offer at least this % of the best offer across all sources (Weav3r + TornExchange).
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
                                    <span style="color:#999999;">TornExchange: vote_score &gt; 0 = 100%</span><br><br>
                                    Both sources are filtered by the same threshold. TE entries with vote_score ≤ 0 fail.
                                </span>
                            </span>
                        </span>
                        <b id="lbl-min-rating">90%</b>
                    </label>
                    <input type="range" id="rng-min-rating" min="50" max="100" />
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
                                    <span style="color:#999999;">TornExchange: vote_score</span><br><br>
                                    Both sources must meet this threshold. TE traders with 0 votes are filtered out.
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
                                    If a buyer is already selected for one of your items, their offer for other items gets this % boost to bundle multiple items into fewer trades.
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
 
            <div id="tc-st-results-container">
                <div id="tc-st-results-status" role="status" aria-live="polite" aria-atomic="true" style="font-size:12px; margin-bottom:8px; color:#79abdd; font-weight:bold;"></div>
                <div id="tc-st-cards-deck"></div>
            </div>
        `;
        panel.querySelector('#tc-st-cfg-api-key').value = cfg.apiKey;
        panel.querySelector('#tc-st-cfg-te-key').value = cfg.teApiKey;
        panel.querySelector('#tc-st-cfg-action-min').value = cfg.lastActionMinutes;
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
                    preferredTraderIds
                };
                saveConfig(config);
            } catch (error) {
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

        panel.querySelector('#tc-st-btn-sel-all').addEventListener('click', () => {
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
        });

        panel.querySelector('#tc-st-btn-clear').addEventListener('click', () => {
            invalidateCurrentAnalysis('Selection cleared. Results from the active analysis will be discarded.');
            selectedItems.clear();
            document.querySelectorAll('.tc-item-row-ctrl input[type="checkbox"]').forEach((cb) => {
                cb.checked = false;
            });
            updateCounter();
            panel.querySelector('#tc-st-results-container').style.display = 'none';
        });

        panel.querySelector('#tc-st-btn-run').addEventListener('click', runBuyerAnalysis);
        panel.querySelector('#tc-st-btn-te-load').addEventListener('click', loadTornExchangeListingsFromButton);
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
            if (row.querySelector('.tc-item-row-ctrl')) return;

            const rawId = row.getAttribute('data-item');
            const itemId = toPositiveId(rawId);
            if (!itemId) return;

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

            const selectedItem = selectedItems.get(itemId);
            const currentQuantity = selectedItem ? Math.min(selectedItem.sellQty, quantity) : quantity;
            const ctrl = document.createElement('span');
            ctrl.className = 'tc-item-row-ctrl';

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.id = `tc-st-select-${itemId}`;
            checkbox.checked = Boolean(selectedItem);
            const checkboxLabel = document.createElement('label');
            checkboxLabel.className = 'tc-st-visually-hidden';
            checkboxLabel.htmlFor = checkbox.id;
            checkboxLabel.textContent = `Select ${itemName}`;

            const quantityLabel = document.createElement('label');
            quantityLabel.htmlFor = `tc-st-qty-${itemId}`;
            quantityLabel.textContent = 'Sell:';

            const quantityInput = document.createElement('input');
            quantityInput.type = 'number';
            quantityInput.id = `tc-st-qty-${itemId}`;
            quantityInput.min = '1';
            quantityInput.max = String(quantity);
            quantityInput.value = String(currentQuantity);
            quantityInput.setAttribute('aria-label', `Sell quantity for ${itemName}`);

            const maxButton = document.createElement('button');
            maxButton.type = 'button';
            maxButton.textContent = 'MAX';
            maxButton.setAttribute('aria-label', `Set quantity to maximum for ${itemName}`);

            const lookupButton = document.createElement('button');
            lookupButton.type = 'button';
            lookupButton.textContent = 'Load Weav3r';
            lookupButton.setAttribute('aria-label', `Load Weav3r offers for ${itemName}`);

            const lookupStatus = document.createElement('span');
            lookupStatus.className = 'tc-item-lookup-status';
            lookupStatus.setAttribute('role', 'status');
            lookupStatus.setAttribute('aria-live', 'polite');

            ctrl.append(checkboxLabel, checkbox, quantityLabel, quantityInput, maxButton, lookupButton, lookupStatus);
            ctrl.addEventListener('click', (e) => e.stopPropagation());
            ctrl.addEventListener('mousedown', (e) => e.stopPropagation());

            const titleTarget = row.querySelector('.name, .title, .item-name');
            if (titleTarget) {
                titleTarget.insertAdjacentElement('afterend', ctrl);
            } else {
                const fallbackTarget = row.querySelector('.name-wrap, .cont-wrap, .details') || row;
                fallbackTarget.appendChild(ctrl);
            }

            checkbox.addEventListener('change', () => {
                invalidateCurrentAnalysis();
                if (checkbox.checked) {
                    selectedItems.set(itemId, {
                        id: itemId,
                        name: itemName,
                        maxQty: quantity,
                        sellQty: Number.parseInt(quantityInput.value, 10) || 1
                    });
                } else {
                    selectedItems.delete(itemId);
                }
                updateCounter();
            });

            quantityInput.addEventListener('input', () => {
                const value = Math.max(1, Math.min(quantity, Number.parseInt(quantityInput.value, 10) || 1));
                quantityInput.value = String(value);
                if (selectedItems.has(itemId)) {
                    invalidateCurrentAnalysis();
                    selectedItems.get(itemId).sellQty = value;
                }
            });

            maxButton.addEventListener('click', (event) => {
                event.stopPropagation();
                invalidateCurrentAnalysis();
                quantityInput.value = String(quantity);
                checkbox.checked = true;
                selectedItems.set(itemId, {
                    id: itemId,
                    name: itemName,
                    maxQty: quantity,
                    sellQty: quantity
                });
                updateCounter();
            });

            lookupButton.addEventListener('click', async (event) => {
                event.stopPropagation();
                await loadWeav3rForItem(itemId, itemName, lookupButton, lookupStatus);
            });
        });
    }

    async function loadWeav3rForItem(itemId, itemName, button, statusElement) {
        if (button.disabled) return;

        invalidateCurrentAnalysis();
        button.disabled = true;
        const requestId = `weav3r:${itemId}`;
        marketplaceRequestsInFlight.add(requestId);
        statusElement.textContent = 'Loading Weav3r offers...';
        reportStatus(`Loading Weav3r offers for ${itemName}. This click sends one item lookup request.`);

        try {
            const traders = await fetchWeav3rTraders(itemId);
            weav3rResults.set(itemId, { status: 'success', traders, timestamp: Date.now() });
            statusElement.textContent =
                traders.length > 0 ? `${traders.length} Weav3r offer(s) loaded.` : 'Weav3r returned no offers for this item.';
            reportStatus(`Weav3r lookup completed for ${itemName}.`);
        } catch (error) {
            weav3rResults.set(itemId, { status: 'error', traders: [], error: error.message });
            statusElement.textContent = `Weav3r lookup failed: ${error.message}`;
            reportStatus(`Weav3r lookup failed for ${itemName}: ${error.message}`);
            console.warn('[Smart Trader] Weav3r lookup failed:', error.message);
        } finally {
            marketplaceRequestsInFlight.delete(requestId);
            button.disabled = false;
        }
    }

    async function loadTornExchangeListingsFromButton() {
        const button = document.getElementById('tc-st-btn-te-load');
        const statusElement = document.getElementById('tc-st-te-status');
        if (!button || !statusElement || button.disabled) return;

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

        const credentialRevision = teCredentialRevision;
        invalidateCurrentAnalysis();
        button.disabled = true;
        marketplaceRequestsInFlight.add('tornexchange');
        teBulkState = { status: 'loading', data: null, timestamp: 0, error: '' };
        statusElement.textContent = 'Loading TornExchange listings...';
        reportStatus('Loading TornExchange listings. This click sends one bulk request to TornExchange.');

        try {
            const listings = await fetchAllTornExchangeListings(config.teApiKey);
            if (credentialRevision !== teCredentialRevision) {
                throw new Error('The TornExchange key changed during the request. Load listings again.');
            }

            teBulkState = { status: 'success', data: listings, timestamp: Date.now(), error: '' };
            statusElement.textContent = `${Object.keys(listings).length} item listing(s) loaded.`;
            reportStatus('TornExchange listings loaded. Find Best Buyers uses these cached results without another marketplace request.');
        } catch (error) {
            teBulkState = { status: 'error', data: null, timestamp: 0, error: error.message };
            statusElement.textContent = `TornExchange lookup failed: ${error.message}`;
            reportStatus(`TornExchange lookup failed: ${error.message}`);
            console.warn('[Smart Trader] TornExchange lookup failed:', error.message);
        } finally {
            marketplaceRequestsInFlight.delete('tornexchange');
            button.disabled = false;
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
        return entries
            .filter((entry) => entry.quantity > 0 && Number.isFinite(entry.unitPrice))
            .map(
                (entry) =>
                    `${formatNum(entry.quantity)}x ${entry.name}: ${formatMoney(entry.unitPrice)} each | ${formatMoney(entry.quantity * entry.unitPrice)}`
            )
            .join('; ');
    }

    function savePendingTradeNote(traderId, note) {
        if (!note) return;
        try {
            setStoredValue(PENDING_TRADE_NOTE_KEY, { traderId: String(traderId), note, createdAt: Date.now() });
        } catch (error) {
            reportStatus(`Could not save the trade description: ${error.message}`);
        }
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
        tradeUrl.hash = `step=start&userID=${traderId}`;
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
            tradeLink.addEventListener('click', () => savePendingTradeNote(traderId, note));
        }
        return tradeLink;
    }

    function renderPreferredTraders(items, traderMap, preferredTraderIds, cardsDeck) {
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
            'Prices compare with the highest loaded offer per item, before filters. Preferred offers and live status are not verified; check before trading.';
        cardsDeck.appendChild(explanation);

        preferredTraderIds.forEach((traderId) => {
            const card = document.createElement('div');
            card.className = 'tc-st-trade-card';
            fillPreferredTraderCard(card, traderId, items, traderMap);
            cardsDeck.appendChild(card);
        });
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
            const listingTrader =
                result?.status === 'success'
                    ? result.traders
                          .filter((entry) => getTraderId(entry) === traderId)
                          .reduce((best, entry) => (!best || entry.price > best.price ? entry : best), null)
                    : null;
            if (listingTrader) return { item, result, price: listingTrader.price, source: 'listing' };
            const pricelistPrice = pricelist?.status === 'success' ? pricelist.prices.get(item.id) : undefined;
            if (pricelistPrice) return { item, result, price: pricelistPrice, source: 'pricelist' };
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
            `${percentage.toFixed(1)}%) vs best loaded offer ${formatMoney(bestPrice)}.`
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
            loadPreferredPricelist(traderId, button).then(onLoaded);
        });
        return button;
    }

    async function loadPreferredPricelist(traderId, button) {
        if (button?.disabled) return;
        const requestId = `weav3r-pricelist:${traderId}`;
        if (marketplaceRequestsInFlight.has(requestId)) return;
        marketplaceRequestsInFlight.add(requestId);
        if (button) {
            button.disabled = true;
            button.textContent = 'Loading...';
        }
        reportStatus(`Loading Weav3r pricelist for trader ${traderId}...`);
        try {
            const prices = await fetchWeav3rPricelist(traderId);
            preferredPricelists.set(traderId, { status: 'success', prices, timestamp: Date.now() });
            reportStatus(`Loaded ${prices.size} Weav3r pricelist entries for trader ${traderId}.`);
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            preferredPricelists.set(traderId, { status: 'error', error: message });
            console.warn(`[Smart Trader] Weav3r pricelist lookup failed: ${message}`);
            reportStatus(`Weav3r pricelist lookup failed for trader ${traderId}.`);
        } finally {
            marketplaceRequestsInFlight.delete(requestId);
            if (button) button.disabled = false;
        }
    }

    function fillPreferredTraderCard(card, traderId, items, traderMap) {
        card.replaceChildren();
        const offers = getPreferredOffers(traderId, items);
        const knownName = findKnownTraderName(traderId);
        const title = document.createElement('div');
        title.style.cssText =
            'display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; overflow-wrap:anywhere;';
        const name = document.createElement('strong');
        name.style.cssText = 'flex:1 1 140px; min-width:0; overflow-wrap:anywhere;';
        name.textContent = knownName ? `${knownName} [${traderId}]` : `Trader #${traderId}`;
        const tradeNote = buildTradeNote(
            offers
                .filter((offer) => offer.price > 0)
                .map((offer) => ({ quantity: offer.item.sellQty, name: offer.item.name, unitPrice: offer.price }))
        );
        const titleActions = document.createElement('div');
        titleActions.style.cssText = 'display:flex; flex-wrap:wrap; gap:6px;';
        if (tradeNote) titleActions.appendChild(createCopyNoteButton(tradeNote));
        titleActions.appendChild(createTradeLink(traderId, tradeNote));
        titleActions.appendChild(createPricelistButton(traderId, () => fillPreferredTraderCard(card, traderId, items, traderMap)));
        title.append(name, titleActions);
        card.appendChild(title);

        const pricelist = preferredPricelists.get(traderId);
        if (pricelist?.status === 'error') {
            const pricelistError = document.createElement('p');
            pricelistError.style.cssText = 'margin:6px 0; overflow-wrap:anywhere; color:#e57373;';
            pricelistError.textContent = `Weav3r pricelist lookup failed: ${pricelist.error}`;
            card.appendChild(pricelistError);
        }

        const pricelistLoaded = pricelist?.status === 'success';
        offers.forEach(({ item, result, price, source }) => {
            const row = document.createElement('p');
            row.style.cssText = 'margin:6px 0; overflow-wrap:anywhere;';
            if (price > 0) {
                row.textContent = describePreferredOffer(item, price, source, traderMap[item.id]?.bestObservedPrice ?? 0);
            } else if (pricelistLoaded) {
                row.textContent = `${item.name}: No Weav3r offer found, including the trader's pricelist.`;
            } else if (!result) {
                row.textContent = `${item.name}: Weav3r offers not loaded. Use Load Weav3r on this item or Load pricelist.`;
            } else if (result.status === 'error') {
                row.textContent = `${item.name}: Weav3r lookup failed: ${result.error}`;
            } else {
                row.textContent = `${item.name}: No Weav3r offer found. Try Load pricelist; item lookups can omit traders.`;
            }
            card.appendChild(row);
        });
    }

    function renderTradeCards(groupedTrades, unassignedItems, cardsDeck) {
        groupedTrades.forEach((trade, index) => {
            const trader = trade.trader;
            const traderId = getTraderId(trader);
            const card = document.createElement('div');
            card.className = 'tc-st-trade-card';

            const header = document.createElement('div');
            header.style.cssText = 'display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;';

            const traderDetails = document.createElement('div');
            traderDetails.style.cssText = 'display:flex; align-items:center; flex-wrap:wrap; gap:5px;';

            const tradeNumber = document.createElement('span');
            tradeNumber.style.cssText = 'font-size:13px; font-weight:bold; color:#ffffff;';
            tradeNumber.textContent = `Trade ${index + 1}: `;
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

            const upvotes = trader.rating.upvotes;
            const downvotes = trader.rating.downvotes;
            traderDetails.appendChild(
                createBadge(
                    `👍 ${formatNum(upvotes)} / 👎 ${formatNum(downvotes)}`,
                    'tc-st-badge-up',
                    trader.source === 'tornexchange'
                        ? `Rating mapped from TornExchange vote score ${trader.vote_score}.`
                        : 'Rating from Weav3r marketplace.'
                )
            );
            traderDetails.appendChild(createBadge(`${trade.items.length} item(s)`, 'tc-st-badge-items'));
            traderDetails.appendChild(
                createBadge(
                    trader.source === 'tornexchange' ? 'TE' : 'W3',
                    trader.source === 'tornexchange' ? 'tc-st-badge-te' : 'tc-st-badge-w3',
                    trader.source === 'tornexchange'
                        ? 'Price and trader information from TornExchange.'
                        : 'Price and trader information from Weav3r.'
                )
            );

            if (trader.last_action > 0) {
                const activity = document.createElement('span');
                activity.style.cssText = 'color:#888888; font-size:10px;';
                activity.textContent = `Active: ${formatTimeAgo(trader.last_action)}`;
                traderDetails.appendChild(activity);
            }

            const actions = document.createElement('div');
            actions.style.cssText = 'display:flex; flex-wrap:wrap; gap:6px;';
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
                itemRow.style.cssText =
                    'display:flex; justify-content:space-between; flex-wrap:wrap; gap:4px; padding:3px 0; border-bottom:1px dotted #333333;';

                const itemSummary = document.createElement('span');
                itemSummary.append(document.createTextNode(`${formatNum(entry.item.sellQty)}x `));
                const itemName = document.createElement('strong');
                itemName.textContent = entry.item.name;
                itemSummary.append(itemName, document.createTextNode(` @ ${formatMoney(entry.unitPrice)}`));

                const priceBadge = document.createElement('span');
                priceBadge.style.cssText = entry.isBestFit
                    ? 'color:#85b922; font-size:10px; font-weight:bold; margin-left:4px;'
                    : 'color:#e05252; font-size:10px; font-weight:bold; margin-left:4px;';
                if (entry.isBestFit) {
                    priceBadge.textContent = '(Best)';
                    priceBadge.title = 'Top offer across loaded sources.';
                } else {
                    priceBadge.textContent = `(${entry.diffPct.toFixed(1)}%)`;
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

            const subtotal = document.createElement('div');
            subtotal.style.cssText = 'text-align:right; margin-top:6px; font-size:13px; font-weight:bold;';
            subtotal.textContent = `Trade subtotal: ${formatMoney(trade.total)}`;
            card.appendChild(subtotal);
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

    async function runBuyerAnalysis() {
        const runButton = document.getElementById('tc-st-btn-run');
        const items = Array.from(selectedItems.values(), (item) => ({ ...item }));
        const resultsBox = document.getElementById('tc-st-results-container');
        const statusEl = document.getElementById('tc-st-results-status');
        const cardsDeck = document.getElementById('tc-st-cards-deck');

        if (analysisRunning || !runButton || !resultsBox || !statusEl || !cardsDeck) return;
        if (items.length === 0) {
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
        runButton.disabled = true;
        resultsBox.style.display = 'block';
        cardsDeck.replaceChildren();
        statusEl.textContent = 'Analyzing manually loaded marketplace data...';

        try {
            const traderMap = {};
            const sourceErrors = new Set();
            items.forEach((item) => {
                const itemData = getItemTraders(item.id, config);
                traderMap[item.id] = itemData;
                itemData.errors.forEach((error) => sourceErrors.add(`${item.name}: ${error}`));
            });

            const hasCurrentTornExchangeData =
                config.teEnabled && teBulkState.status === 'success' && Date.now() - teBulkState.timestamp < TE_BULK_CACHE_TTL_MS;
            const hasMarketplaceData = items.some((item) => weav3rResults.get(item.id)?.status === 'success' || hasCurrentTornExchangeData);
            if (!hasMarketplaceData) {
                const prompt = document.createElement('p');
                prompt.style.cssText = 'font-size:12px; line-height:1.4; margin:0 0 8px;';
                prompt.textContent =
                    'No marketplace listings are loaded. Use a Weav3r button for each item and, if enabled, load TornExchange listings in Settings.';
                cardsDeck.appendChild(prompt);
                renderPreferredTraders(items, traderMap, config.preferredTraderIds, cardsDeck);
                statusEl.textContent = Array.from(sourceErrors).join(' ');
                return;
            }

            const result = await groupTradesAsync(items, traderMap, config, (message) => {
                if (currentGeneration === analysisGeneration) statusEl.textContent = message;
            });
            if (currentGeneration !== analysisGeneration) return;

            renderTradeCards(result.grouped, result.unassigned, cardsDeck);
            renderPreferredTraders(items, traderMap, config.preferredTraderIds, cardsDeck);
            if (result.grouped.length === 0) {
                const emptyMessage = document.createElement('p');
                emptyMessage.textContent =
                    sourceErrors.size > 0
                        ? 'No recommendations from the loaded sources. Some marketplace data is missing or unavailable; review the source messages.'
                        : 'No buyers matched the loaded marketplace data and selected filters.';
                cardsDeck.prepend(emptyMessage);
            }

            const totalYield = result.grouped.reduce((sum, trade) => sum + trade.total, 0);
            const summary = [
                `Analysis complete: ${result.grouped.length} trade(s) recommended.`,
                `Expected revenue: ${formatMoney(totalYield)}.`
            ];
            if (sourceErrors.size > 0) {
                summary.push(`Marketplace data may be incomplete: ${Array.from(sourceErrors).slice(0, 3).join(' ')}`);
            }
            if (result.unknownActivityCount > 0) {
                summary.push(`${result.unknownActivityCount} trader record(s) lacked recent activity data and were excluded.`);
            }
            if (result.statusErrors.length > 0) {
                summary.push(`Some Torn status checks were unknown: ${result.statusErrors.slice(0, 3).join(' ')}`);
            }
            statusEl.textContent = summary.join(' ');
        } catch (error) {
            if (currentGeneration === analysisGeneration) {
                statusEl.textContent = `Buyer analysis failed: ${error.message}`;
                console.error('[Smart Trader] Buyer analysis failed:', error.message);
            }
        } finally {
            analysisRunning = false;
            runButton.disabled = false;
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
        if (input.value) return false;
        const value = input.maxLength > 0 ? note.slice(0, input.maxLength) : note;
        const prototype = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const valueSetter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
        if (valueSetter) {
            valueSetter.call(input, value);
        } else {
            input.value = value;
        }
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        // Torn enables its submit button from a keyup handler; this only updates local UI state.
        input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
        return true;
    }

    function initTradePagePrefill() {
        const traderId = getTradeStartTarget(location);
        if (!traderId) return;
        const note = takePendingTradeNote(traderId);
        if (!note) return;

        const tryFill = () => {
            const input = findTradeDescriptionInput(document);
            if (!input) return false;
            fillTradeDescription(input, note);
            return true;
        };
        if (tryFill()) return;

        const observer = new MutationObserver(() => {
            if (tryFill()) observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        setTimeout(() => observer.disconnect(), TRADE_DESCRIPTION_WAIT_MS);
    }

    // ==========================================
    // INITIALIZATION & OBSERVER
    // ==========================================
    function init() {
        if (location.pathname === '/trade.php') {
            initTradePagePrefill();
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

        observer.observe(document.body, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
