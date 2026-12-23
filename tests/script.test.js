'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const sourcePath = [
    path.join(__dirname, '..', 'src', 'smart-trader.user.js'),
    path.join(__dirname, '..', 'src', 'torn-city-smart-trader.user.js')
].find((candidate) => fs.existsSync(candidate));
assert.ok(sourcePath, 'userscript source file should exist');
const source = fs.readFileSync(sourcePath, 'utf8');
const hookMarker = "    if (document.readyState === 'loading') {";
const testHook = `    globalThis.__smartTraderTestApi = {
        getActivityStatus,
        httpGet,
        verifyTraderLiveStatus,
        cancelActiveTornStatusRequests,
        fetchWeav3rTraders,
        loadWeav3rForItem,
        loadTornExchangeListingsFromButton,
        groupTradesAsync,
        getConfig,
        saveConfig,
        validatePreferredTraderIds,
        getItemTraders,
        mergeTraderSources,
        getTornExchangeTraders,
        normalizeTrader,
        isFreshMarketplaceResult,
        isUsableMarketplaceResult,
        clearSelectedMarketplaceCache,
        clearAllMarketplaceCache,
        buildMarketplaceDiagnostics,
        copyMarketplaceDiagnostics,
        getRowItemName,
        injectRowControls,
        selectAllVisibleItems,
        init,
        renderPreferredTraders,
        renderBuyerAlternatives,
        renderMarketplaceEvidence,
        runBuyerAnalysis,
        handleBuyerAnalysisAction,
        acquireMarketplaceDataForAnalysis,
        buildTradeNote,
        createTradeLink,
        takePendingTradeNote,
        getTradeStartTarget,
        findTradeDescriptionInput,
        fillTradeDescription,
        initTradePagePrefill,
        createCopyNoteButton,
        fetchWeav3rPricelist,
        loadPreferredPricelist,
        fillPreferredTraderCard,
        selectedItems,
        weav3rResults,
        preferredPricelists
    };
`;

assert.ok(source.includes(hookMarker), 'userscript initialization marker should exist');

test('settings explain unknown TornExchange reputation and the consolidation-only bonus', () => {
    assert.match(source, /TornExchange vote counts are unavailable, so its offers cannot pass positive reputation thresholds/);
    assert.match(source, /TornExchange: vote counts unavailable/);
    assert.doesNotMatch(source, /vote_score (?:is mapped|&gt; 0 = 100%)/);
    assert.match(source, /boost applies only to the separate consolidation comparison/);
    assert.match(source, /tc-st-api-key-warning/);
});

test('the main panel gives a quick path and hides optional controls and recovery guidance', () => {
    assert.match(source, /Quick start:/);
    assert.match(source, /1\. Select items below/);
    assert.match(source, /3\. Review a buyer, then click Start Trade/);
    assert.match(source, /<details class="tc-st-optional-controls"/);
    assert.match(source, /Buyer filters \(optional\)/);
    assert.match(source, /Other buying options and comparisons/);
    assert.match(source, /tc-st-results-guidance/);
    assert.match(source, /Next: select one or more inventory items/);
    assert.match(source, /Advanced tools &amp; diagnostics/);
    assert.match(source, /Retry failed selected items/);
    assert.match(source, /Clear all marketplace cache/);
    assert.match(source, /Copy diagnostics/);
    assert.doesNotMatch(source, /lookupButton\.textContent = 'Load Weav3r'/);
});

test('API keys use userscript storage and never persist to page localStorage', () => {
    const { api, context } = createHarness();
    const userscriptStorage = configureUserscriptStorage(context);
    const config = api.getConfig();
    config.apiKey = 'torn-secret';
    config.teApiKey = 'te-secret';

    api.saveConfig(config);

    assert.equal(userscriptStorage.get('tc_torn_api_key'), 'torn-secret');
    assert.equal(userscriptStorage.get('tc_te_api_key'), 'te-secret');
    assert.equal(context.localStorage.getItem('tc_smart_trader_tc_torn_api_key'), null);
    assert.equal(context.localStorage.getItem('tc_smart_trader_tc_te_api_key'), null);
    assert.equal(api.getConfig().apiKey, 'torn-secret');
    assert.equal(api.getConfig().teApiKey, 'te-secret');
});

test('legacy API keys migrate to userscript storage and are removed from page localStorage', () => {
    const { api, context } = createHarness({
        tc_smart_trader_tc_torn_api_key: JSON.stringify('legacy-torn-secret'),
        tc_smart_trader_tc_te_api_key: JSON.stringify('legacy-te-secret')
    });
    const userscriptStorage = configureUserscriptStorage(context);
    const config = api.getConfig();

    assert.equal(config.apiKey, 'legacy-torn-secret');
    assert.equal(config.teApiKey, 'legacy-te-secret');
    assert.equal(userscriptStorage.get('tc_torn_api_key'), 'legacy-torn-secret');
    assert.equal(userscriptStorage.get('tc_te_api_key'), 'legacy-te-secret');
    assert.equal(context.localStorage.getItem('tc_smart_trader_tc_torn_api_key'), null);
    assert.equal(context.localStorage.getItem('tc_smart_trader_tc_te_api_key'), null);
});

test('userscript storage failures keep API keys in memory without a localStorage fallback', () => {
    const { api, context } = createHarness();
    context.GM_getValue = (key, fallbackValue) => fallbackValue;
    context.GM_setValue = () => {
        throw new Error('userscript storage unavailable');
    };
    const config = api.getConfig();
    config.apiKey = 'torn-secret';
    config.teApiKey = 'te-secret';

    api.saveConfig(config);

    assert.equal(api.getConfig().apiKey, 'torn-secret');
    assert.equal(api.getConfig().teApiKey, 'te-secret');
    assert.equal(context.localStorage.getItem('tc_smart_trader_tc_torn_api_key'), null);
    assert.equal(context.localStorage.getItem('tc_smart_trader_tc_te_api_key'), null);
});

test('legacy API keys use memory only when userscript storage is unavailable', () => {
    const { api, context } = createHarness({
        tc_smart_trader_tc_torn_api_key: JSON.stringify('legacy-torn-secret'),
        tc_smart_trader_tc_te_api_key: JSON.stringify('legacy-te-secret')
    });

    const config = api.getConfig();

    assert.equal(config.apiKey, 'legacy-torn-secret');
    assert.equal(config.teApiKey, 'legacy-te-secret');
    assert.equal(context.localStorage.getItem('tc_smart_trader_tc_torn_api_key'), null);
    assert.equal(context.localStorage.getItem('tc_smart_trader_tc_te_api_key'), null);
    assert.equal(api.getConfig().apiKey, 'legacy-torn-secret');
    assert.equal(api.getConfig().teApiKey, 'legacy-te-secret');
});

test('a fresh marketplace result is shared and reused by another tab', async () => {
    const shared = {};
    const sourceTab = createHarness({}, {}, shared);
    let sourceRequests = 0;
    sourceTab.context.GM_xmlhttpRequest = (options) => {
        sourceRequests += 1;
        options.onload({
            status: 200,
            responseText: JSON.stringify({
                item_id: 42,
                generated_at: Math.floor(Date.now() / 1000),
                traders: []
            })
        });
    };

    await sourceTab.api.loadWeav3rForItem(42, 'Shared item', makeElement(), makeElement());

    const otherTab = createHarness({}, {}, shared);
    otherTab.api.selectedItems.set(42, { id: 42, name: 'Shared item', sellQty: 1 });
    let otherRequests = 0;
    otherTab.context.GM_xmlhttpRequest = () => {
        otherRequests += 1;
    };
    const status = makeElement();
    const elements = {
        'tc-st-btn-run': makeElement(),
        'tc-st-results-container': makeElement(),
        'tc-st-results-status': status,
        'tc-st-cards-deck': makeElement()
    };
    Object.assign(otherTab.context.document, {
        getElementById(id) {
            return elements[id] ?? null;
        }
    });

    await otherTab.api.runBuyerAnalysis();

    assert.equal(sourceRequests, 1);
    assert.equal(otherRequests, 0);
    assert.match(status.textContent, /reused 1 fresh Weav3r result/);
});

test('simultaneous tabs coordinate the same item lookup and make one request', async () => {
    const shared = {};
    const firstTab = createHarness({ tc_smart_trader_tc_active_only: 'false' }, {}, shared);
    const secondTab = createHarness({ tc_smart_trader_tc_active_only: 'false' }, {}, shared);
    const pendingOptions = [];
    const makeAnalysisElements = () => ({
        'tc-st-btn-run': makeElement(),
        'tc-st-results-container': makeElement(),
        'tc-st-results-status': makeElement(),
        'tc-st-cards-deck': makeElement()
    });
    const firstElements = makeAnalysisElements();
    const secondElements = makeAnalysisElements();
    firstTab.context.document.getElementById = (id) => firstElements[id] ?? null;
    secondTab.context.document.getElementById = (id) => secondElements[id] ?? null;
    [firstTab, secondTab].forEach((tab) => {
        tab.api.selectedItems.set(42, { id: 42, name: 'Shared item', sellQty: 1 });
        tab.context.GM_xmlhttpRequest = (options) => {
            pendingOptions.push(options);
        };
    });

    const firstAnalysis = firstTab.api.runBuyerAnalysis();
    const secondAnalysis = secondTab.api.runBuyerAnalysis();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pendingOptions.length, 1);

    pendingOptions[0].onload({
        status: 200,
        responseText: JSON.stringify({
            item_id: 42,
            generated_at: Math.floor(Date.now() / 1000),
            traders: []
        })
    });
    await Promise.all([firstAnalysis, secondAnalysis]);

    assert.equal(pendingOptions.length, 1);
    assert.ok(secondTab.api.weav3rResults.has(42) || firstTab.api.weav3rResults.has(42));
});

test('inventory rows expose selection controls without a routine marketplace lookup button', () => {
    const { api, context } = createHarness();
    const content = {
        insertAdjacentElement(position, element) {
            this.control = element;
        }
    };
    const row = {
        textContent: 'Test item',
        closest: () => null,
        getAttribute: (name) => (name === 'data-item' ? '42' : null),
        querySelector(selector) {
            if (selector === '.tc-item-row-ctrl') return content.control;
            if (selector === '.name') return { textContent: 'Test item' };
            if (selector === ':scope > .cont-wrap') return content;
            return null;
        }
    };
    context.document.querySelectorAll = () => [row];

    api.injectRowControls();

    assert.deepEqual(
        content.control.children.filter((child) => child.tagName === 'BUTTON').map((button) => button.textContent),
        ['MAX']
    );
});

test('marketplace cache clearing is scoped and preserves settings and rate-limit history', () => {
    const sharedEntries = {
        tc_smart_trader_marketplace_cache_weav3r_item_42: '{"status":"success"}',
        tc_smart_trader_marketplace_cache_weav3r_item_43: '{"status":"success"}',
        tc_smart_trader_marketplace_cache_weav3r_pricelist_123: '{"status":"success","prices":[]}',
        tc_smart_trader_marketplace_cache_tornexchange_all: '{"status":"success"}',
        tc_smart_trader_weav3r_request_times: '[1,2,3]',
        tc_smart_trader_tc_min_p_pct: '90'
    };
    const { api, context } = createHarness(sharedEntries);
    api.selectedItems.set(42, { id: 42, name: 'Selected', sellQty: 1 });
    api.weav3rResults.set(42, { status: 'success', timestamp: Date.now(), traders: [] });
    api.weav3rResults.set(43, { status: 'success', timestamp: Date.now(), traders: [] });

    assert.equal(api.clearSelectedMarketplaceCache(), 1);
    assert.equal(context.localStorage.getItem('tc_smart_trader_marketplace_cache_weav3r_item_42'), null);
    assert.notEqual(context.localStorage.getItem('tc_smart_trader_marketplace_cache_weav3r_item_43'), null);

    const clearedCount = api.clearAllMarketplaceCache();

    assert.equal(clearedCount, 3);
    assert.equal(context.localStorage.getItem('tc_smart_trader_marketplace_cache_weav3r_item_43'), null);
    assert.equal(context.localStorage.getItem('tc_smart_trader_marketplace_cache_weav3r_pricelist_123'), null);
    assert.equal(context.localStorage.getItem('tc_smart_trader_marketplace_cache_tornexchange_all'), null);
    assert.equal(context.localStorage.getItem('tc_smart_trader_weav3r_request_times'), '[1,2,3]');
    assert.equal(context.localStorage.getItem('tc_smart_trader_tc_min_p_pct'), '90');
});

test('diagnostics include cache state without credentials or request URLs', async () => {
    const { api, context } = createHarness();
    const userscriptStorage = configureUserscriptStorage(context, {
        tc_torn_api_key: '1234567890abcdef',
        tc_te_api_key: 'te-secret-token'
    });
    const secret = '1234567890abcdef';
    api.selectedItems.set(42, { id: 42, name: 'Secret item', sellQty: 2 });
    api.weav3rResults.set(42, {
        status: 'error',
        error: `Provider failed at https://example.test/data?key=${secret}&token=hidden`
    });
    context.localStorage.setItem('tc_smart_trader_weav3r_request_times', JSON.stringify([Date.now()]));

    const diagnostics = api.buildMarketplaceDiagnostics();
    await api.copyMarketplaceDiagnostics();

    const json = JSON.stringify(diagnostics);
    assert.equal(json.includes(secret), false);
    assert.equal(json.includes('te-secret-token'), false);
    assert.equal(json.includes('https://example.test'), false);
    assert.match(json, /\[url removed\]/);
    assert.equal(context.clipboardWrites.length, 1);
    assert.equal(context.clipboardWrites[0].includes(secret), false);
    assert.equal(userscriptStorage.get('tc_torn_api_key'), secret);
});

test('marketplace details show retry controls only for unusable item results', () => {
    const { api } = createHarness();
    const item = { id: 42, name: 'Failed item', sellQty: 1 };
    const failedContainer = makeElement();
    api.weav3rResults.set(42, { status: 'error', error: 'HTTP 503' });
    api.renderMarketplaceEvidence(
        [item],
        {
            42: {
                receivedAt: undefined,
                generatedAt: undefined,
                errors: ['Weav3r: HTTP 503'],
                notes: [],
                staleOffers: []
            }
        },
        failedContainer
    );
    const details = failedContainer.children[0];
    assert.ok(details.children.some((child) => child.children.some((entry) => entry.textContent === 'Retry this item')));

    const freshContainer = makeElement();
    api.weav3rResults.set(42, { status: 'success', timestamp: Date.now(), traders: [] });
    api.renderMarketplaceEvidence(
        [item],
        {
            42: {
                receivedAt: Date.now(),
                generatedAt: Math.floor(Date.now() / 1000),
                errors: [],
                notes: ['Weav3r returned no offers for this item.'],
                staleOffers: []
            }
        },
        freshContainer
    );
    const freshDetails = freshContainer.children[0];
    assert.equal(
        freshDetails.children.some((child) => child.children.some((entry) => entry.textContent === 'Retry this item')),
        false
    );
});

test('a contextual item retry sends one marketplace request and reanalyzes loaded data', async () => {
    const elements = {
        'tc-st-btn-run': makeElement(),
        'tc-st-results-container': makeElement(),
        'tc-st-results-status': makeElement(),
        'tc-st-cards-deck': makeElement()
    };
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_active_only: 'false',
            tc_smart_trader_tc_te_enabled: 'true',
            tc_smart_trader_tc_te_api_key: JSON.stringify('te-key')
        },
        elements
    );
    const item = { id: 42, name: 'Failed item', sellQty: 1 };
    api.selectedItems.set(42, item);
    api.weav3rResults.set(42, { status: 'error', error: 'HTTP 503' });
    const requests = [];
    context.GM_xmlhttpRequest = (options) => {
        requests.push(options.url);
        options.onload({
            status: 200,
            responseText: JSON.stringify({
                item_id: 42,
                generated_at: Math.floor(Date.now() / 1000),
                traders: []
            })
        });
    };
    const container = makeElement();
    api.renderMarketplaceEvidence(
        [item],
        {
            42: {
                errors: ['Weav3r: HTTP 503'],
                notes: [],
                staleOffers: []
            }
        },
        container
    );
    const retryRow = container.children[0].children.find((child) =>
        child.children.some((entry) => entry.textContent === 'Retry this item')
    );
    const retryButton = retryRow.children.find((entry) => entry.textContent === 'Retry this item');

    await retryButton.listeners.click();

    assert.equal(requests.length, 1);
    assert.match(requests[0], /weav3r\.dev\/api\/marketplace\/42\/traders/);
    assert.doesNotMatch(requests[0], /tornexchange/);
});

class FakeEvent {
    constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
    }
}

class FakeTextControl {
    constructor(tagName = 'TEXTAREA', maxLength = -1) {
        this.tagName = tagName;
        this.maxLength = maxLength;
        this.value = '';
        this.events = [];
    }

    dispatchEvent(event) {
        this.events.push(event);
        return true;
    }
}

function createHarness(storageEntries = {}, elements = {}, shared = {}) {
    if (!shared.storage) shared.storage = new Map(Object.entries(storageEntries));
    if (!shared.locks) shared.locks = createLocks();
    const storage = shared.storage;
    const locks = shared.locks;
    const clipboardWrites = [];
    const document = {
        readyState: 'loading',
        addEventListener() {},
        createElement(tagName) {
            return {
                tagName: tagName.toUpperCase(),
                textContent: '',
                style: {},
                children: [],
                listeners: {},
                addEventListener(type, listener) {
                    this.listeners[type] = listener;
                },
                setAttribute(name, value) {
                    this[name] = String(value);
                },
                append(...children) {
                    this.children.push(...children);
                },
                appendChild(child) {
                    this.children.push(child);
                },
                replaceChildren() {
                    this.children = [];
                },
                prepend(child) {
                    this.children.unshift(child);
                }
            };
        },
        createTextNode(text) {
            return { textContent: text };
        },
        getElementById(id) {
            return elements[id] ?? null;
        }
    };
    const window = {};
    window.top = window;
    window.self = window;
    const timers = new Map();
    let nextTimerId = 0;

    const context = {
        console: {
            error() {},
            warn() {},
            log() {}
        },
        document,
        localStorage: {
            get length() {
                return storage.size;
            },
            key(index) {
                return [...storage.keys()][index] ?? null;
            },
            getItem(key) {
                return storage.get(key) ?? null;
            },
            setItem(key, value) {
                storage.set(key, value);
            },
            removeItem(key) {
                storage.delete(key);
            }
        },
        URL,
        URLSearchParams,
        Event: FakeEvent,
        KeyboardEvent: FakeEvent,
        HTMLInputElement: FakeTextControl,
        HTMLTextAreaElement: FakeTextControl,
        navigator: { clipboard: { writeText: async (text) => clipboardWrites.push(text) }, locks },
        clipboardWrites,
        timers,
        setTimeout(callback, delay) {
            const id = (nextTimerId += 1);
            timers.set(id, { callback, delay });
            return id;
        },
        clearTimeout(id) {
            timers.delete(id);
        },
        window
    };
    const instrumentedSource = source.replace(hookMarker, `${testHook}${hookMarker}`);
    vm.runInNewContext(instrumentedSource, context, { filename: sourcePath });

    return { api: context.__smartTraderTestApi, context };
}

function createLocks() {
    const tails = new Map();
    return {
        request(name, callback) {
            const tail = tails.get(name) ?? Promise.resolve();
            const result = tail.then(callback);
            tails.set(
                name,
                result.then(
                    () => undefined,
                    () => undefined
                )
            );
            return result;
        }
    };
}

function configureUserscriptStorage(context, entries = {}) {
    const storage = new Map(Object.entries(entries));
    context.GM_getValue = (key, fallbackValue) => (storage.has(key) ? storage.get(key) : fallbackValue);
    context.GM_setValue = (key, value) => storage.set(key, value);
    return storage;
}

function makeElement() {
    return {
        disabled: false,
        textContent: '',
        style: {},
        children: [],
        appendChild(child) {
            this.children.push(child);
        },
        replaceChildren() {
            this.children = [];
        },
        prepend(child) {
            this.children.unshift(child);
        }
    };
}

function getOtherOptions(cardsDeck) {
    const otherOptions = cardsDeck.children.find((child) => child.className === 'tc-st-other-options');
    assert.ok(otherOptions, 'optional comparisons should be grouped in a collapsible section');
    assert.equal(otherOptions.tagName, 'DETAILS');
    assert.equal(otherOptions.open, undefined);
    return otherOptions;
}

test('row item name prefers the specific name element over the outer wrapper', () => {
    const { api } = createHarness();
    const createRow = (textBySelector) => ({
        querySelector: (selector) => (selector in textBySelector ? { textContent: textBySelector[selector] } : null)
    });

    const wrappedRow = createRow({ '.name-wrap': 'Xanax x5 $830,000', '.name': '  Xanax\n  Pack  ' });
    assert.equal(api.getRowItemName(wrappedRow, 206), 'Xanax Pack');

    const emptyNameRow = createRow({ '.name': '   ', '.desc': 'Feathery Hotel Coupon' });
    assert.equal(api.getRowItemName(emptyNameRow, 367), 'Feathery Hotel Coupon');

    assert.equal(api.getRowItemName(createRow({}), 42), 'Item #42');
});

test('inventory controls follow the native item content without separating its title and stats', () => {
    const { api, context } = createHarness();
    const content = {
        insertAdjacentElement(position, element) {
            assert.equal(position, 'afterend');
            this.control = element;
        }
    };
    const row = {
        closest: () => null,
        getAttribute: (name) => (name === 'data-item' ? '42' : null),
        querySelector(selector) {
            if (selector === '.tc-item-row-ctrl') return content.control;
            if (selector === '.name') return { textContent: 'Test item' };
            if (selector === '.qty, .quantity, .amount, .count') return { textContent: '5' };
            if (selector === ':scope > .cont-wrap') return content;
            return null;
        }
    };
    context.document.querySelectorAll = () => [row];

    api.injectRowControls();
    api.injectRowControls();

    const control = content.control;
    assert.equal(control.className, 'tc-item-row-ctrl');
    const checkbox = control.children[1];
    const quantity = control.children[3];
    const maxButton = control.children[4];
    assert.equal(quantity.value, '5');
    checkbox.checked = true;
    checkbox.listeners.change();
    assert.equal(api.selectedItems.get(42).sellQty, 5);
    quantity.value = '2';
    quantity.listeners.input();
    assert.equal(api.selectedItems.get(42).sellQty, 2);
    maxButton.listeners.click({ stopPropagation() {} });
    assert.equal(api.selectedItems.get(42).sellQty, 5);
});

test('inventory controls precede expanded item details when native content is absent', () => {
    const { api, context } = createHarness();
    const details = {};
    const row = {
        textContent: 'Test item',
        closest: () => null,
        getAttribute: (name) => (name === 'data-item' ? '43' : null),
        querySelector(selector) {
            if (selector === '.name') return { textContent: 'Test item' };
            if (selector === ':scope > .view-item-info') return details;
            return null;
        },
        insertBefore(element, target) {
            this.control = element;
            assert.equal(target, details);
        }
    };
    context.document.querySelectorAll = () => [row];

    api.injectRowControls();

    assert.equal(row.control.className, 'tc-item-row-ctrl');
});

function makeInventoryRow(itemId, rowKey, quantity) {
    const row = {
        itemId,
        rowKey,
        quantity,
        control: null,
        closest: () => null,
        getAttribute(name) {
            if (name === 'data-item') return String(this.itemId);
            if (name === 'data-rowkey') return this.rowKey;
            if (name === 'data-armoryid') return this.armoryId ?? null;
            return null;
        },
        querySelector(selector) {
            if (selector === '.tc-item-row-ctrl') return this.control;
            if (selector === '.name') return { textContent: 'Test item' };
            if (selector === '.qty, .quantity, .amount, .count') return { textContent: String(this.quantity) };
            if (selector === ':scope > .cont-wrap') {
                return {
                    insertAdjacentElement: (position, control) => {
                        this.control = control;
                        control.remove = () => (this.control = null);
                    }
                };
            }
            return null;
        }
    };
    return row;
}

test('duplicate item instances remain independent and aggregate into one lookup and trade note', async () => {
    const deck = makeElement();
    const { api, context } = createHarness(
        { tc_smart_trader_tc_active_only: 'false' },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': makeElement(),
            'tc-st-cards-deck': deck
        }
    );
    const first = makeInventoryRow(42, 'u1', 1);
    const second = makeInventoryRow(42, 'u2', 1);
    context.document.querySelectorAll = () => [first, second];
    api.injectRowControls();
    for (const row of [first, second]) {
        row.control.children[1].checked = true;
        row.control.children[1].listeners.change();
    }
    assert.notEqual(first.control.children[1].id, second.control.children[1].id);
    assert.equal(api.selectedItems.size, 2);
    first.control.children[1].checked = false;
    first.control.children[1].listeners.change();
    assert.equal(api.selectedItems.size, 1);
    assert.equal(second.control.children[1].checked, true);
    first.control.children[1].checked = true;
    first.control.children[1].listeners.change();

    let requests = 0;
    context.GM_xmlhttpRequest = (options) => {
        requests += 1;
        options.onload({
            status: 200,
            responseText: JSON.stringify({ traders: [{ id: 123, name: 'Trader', price: 100, rating: { upvotes: 20, downvotes: 0 } }] })
        });
    };
    await api.runBuyerAnalysis();
    assert.equal(requests, 1);
    const card = deck.children.find((child) => child.className === 'tc-st-trade-card');
    const tradeLink = card.children[0].children[1].children.find((child) => child.href);
    assert.match(decodeURIComponent(tradeLink.href), /2x Test item/);
});

test('selected quantities follow in-place and replacement inventory updates', () => {
    const { api, context } = createHarness();
    let row = makeInventoryRow(42, 'u1', 5);
    context.document.querySelectorAll = () => [row];
    api.injectRowControls();
    row.control.children[1].checked = true;
    row.control.children[1].listeners.change();
    row.quantity = 3;
    api.injectRowControls();
    assert.equal(row.control.children[3].max, '3');
    assert.equal(api.selectedItems.get('row:u1').sellQty, 3);
    row = makeInventoryRow(42, 'u1', 2);
    api.injectRowControls();
    assert.equal(row.control.children[1].checked, true);
    assert.equal(row.control.children[3].value, '2');
    assert.equal(api.selectedItems.get('row:u1').sellQty, 2);
});

test('armory identifiers and native row keys synchronize the same item instance', () => {
    const { api, context } = createHarness();
    const first = makeInventoryRow(42, 'u123', 1);
    const second = makeInventoryRow(42, null, 1);
    second.armoryId = '123';
    context.document.querySelectorAll = () => [first, second];
    api.injectRowControls();
    first.control.children[1].checked = true;
    first.control.children[1].listeners.change();
    assert.equal(second.control.children[1].checked, true);
    assert.equal(api.selectedItems.size, 1);
});

test('Select All reconciles once while preserving duplicate and hidden row behavior', () => {
    const { api, context } = createHarness();
    const rows = [
        makeInventoryRow(42, 'u1', 2),
        makeInventoryRow(42, 'u1', 2),
        makeInventoryRow(43, 'u2', 1),
        makeInventoryRow(44, 'u3', 1)
    ];
    rows.forEach((row, index) => {
        row.offsetParent = {};
        row.getBoundingClientRect = () => ({ height: 20 });
        row.visible = index < 3;
    });
    let inventoryScans = 0;
    context.window.getComputedStyle = (row) => ({ visibility: row.visible ? 'visible' : 'hidden' });
    context.document.querySelectorAll = (selector) => {
        if (selector === '.tc-item-row-ctrl input[type="checkbox"]') return rows.map((row) => row.control.children[1]);
        inventoryScans += 1;
        return rows;
    };
    api.injectRowControls();
    rows.forEach((row) => {
        const checkbox = row.control.children[1];
        checkbox.closest = () => row;
        checkbox.dispatchEvent = () => checkbox.listeners.change();
    });
    inventoryScans = 0;
    api.selectAllVisibleItems();
    assert.equal(inventoryScans, 1);
    assert.equal(api.selectedItems.size, 2);
    assert.equal(api.selectedItems.get('row:u1').sellQty, 2);
    assert.equal(rows[1].control.children[1].checked, true);
    assert.equal(rows[2].control.children[1].checked, true);
    assert.equal(rows[3].control.children[1].checked, false);
});

test('inventory observer reconciles a selected quantity when a text node changes', () => {
    const { api, context } = createHarness();
    const row = makeInventoryRow(42, 'u1', 5);
    let observer;
    context.location = { pathname: '/item.php' };
    context.GM_addStyle = () => {};
    context.document.body = {};
    context.document.querySelector = () => null;
    context.document.querySelectorAll = () => [row];
    context.requestAnimationFrame = (callback) => callback();
    context.MutationObserver = class {
        constructor(callback) {
            this.callback = callback;
            observer = this;
        }
        observe(target, options) {
            this.options = options;
        }
    };
    api.init();
    row.control.children[1].checked = true;
    row.control.children[1].listeners.change();
    row.quantity = 2;
    if (observer.options.characterData) observer.callback([{ type: 'characterData' }]);
    assert.equal(api.selectedItems.get('row:u1').sellQty, 2);
    assert.equal(row.control.children[3].value, '2');
    row.itemId = 43;
    row.rowKey = 'u2';
    if (observer.options.attributes && observer.options.attributeFilter.includes('data-item')) {
        observer.callback([{ type: 'attributes', attributeName: 'data-item' }]);
    }
    assert.equal(row.control.children[1].checked, false);
    row.control.children[1].checked = true;
    row.control.children[1].listeners.change();
    assert.equal(api.selectedItems.get('row:u2').id, 43);
    row.itemId = 44;
    observer.callback([{ type: 'attributes', attributeName: 'data-item' }]);
    assert.equal(row.control.children[1].checked, false);
    assert.equal(api.selectedItems.has('row:u2'), false);
});

test('empty selection reveals feedback and removes stale result cards', async () => {
    const results = makeElement();
    results.style.display = 'none';
    const status = makeElement();
    const deck = makeElement();
    deck.children.push(makeElement());
    const { api } = createHarness(
        {},
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': results,
            'tc-st-results-status': status,
            'tc-st-cards-deck': deck
        }
    );
    await api.runBuyerAnalysis();
    assert.equal(results.style.display, 'block');
    assert.match(status.textContent, /Select at least one/);
    assert.equal(deck.children.length, 0);
});

test('rapid buyer-action clicks do not cancel the search just started', () => {
    const status = makeElement();
    const { api, context } = createHarness(
        { tc_smart_trader_tc_active_only: 'false' },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': status,
            'tc-st-cards-deck': makeElement()
        }
    );
    api.selectedItems.set(42, { id: 42, name: 'Test item', sellQty: 1 });
    context.GM_xmlhttpRequest = () => ({ abort() {} });

    api.handleBuyerAnalysisAction();
    api.handleBuyerAnalysisAction();

    assert.doesNotMatch(status.textContent, /stopping|cancelled/i);
});

test('per-item results include actionable cards for traders shown in partial-basket results', () => {
    const { api } = createHarness();
    const cardsDeck = makeElement();
    const items = [
        { id: 42, name: 'First item', sellQty: 1 },
        { id: 43, name: 'Second item', sellQty: 1 }
    ];
    const makeTrader = (id, name) => ({
        player_id: id,
        player_name: name,
        source: 'weav3r',
        rating: { upvotes: 10, downvotes: 0 }
    });
    const partialTrader = makeTrader(123, 'Partial trader');
    const distinctTrader = makeTrader(456, 'Distinct trader');
    const makeTrade = (trader) => ({
        trader,
        items: [
            {
                item: items[0],
                trader,
                unitPrice: 100,
                totalPrice: 100,
                maxPrice: 100,
                diffCashUnit: 0,
                diffCashTotal: 0,
                diffPct: 0,
                isBestFit: true
            }
        ],
        total: 100
    });

    api.renderBuyerAlternatives(
        {
            baskets: [],
            partialBaskets: [makeTrade(partialTrader)],
            perItemGrouped: [makeTrade(partialTrader), makeTrade(distinctTrader)],
            perItemUnassigned: [],
            perItemTotal: 200,
            grouped: [],
            unassigned: []
        },
        items,
        { preferredTraderIds: [], buyersToShow: 3 },
        {},
        cardsDeck
    );

    const otherOptions = getOtherOptions(cardsDeck);
    const tradeCards = otherOptions.children.filter((child) => child.className === 'tc-st-trade-card');
    assert.equal(tradeCards.length, 3);
    const profileIds = tradeCards.map((card) => {
        const tradeNumber = card.children[0].children[0].children[0];
        return tradeNumber.children.find((child) => child.href).href;
    });
    assert.match(profileIds[0], /XID=123/);
    assert.match(profileIds[1], /XID=123/);
    assert.match(profileIds[2], /XID=456/);
});

test('partial baskets are limited, expandable, and trade only their covered items', () => {
    const { api } = createHarness();
    const cardsDeck = makeElement();
    const items = [
        { id: 42, name: 'First item', sellQty: 2 },
        { id: 43, name: 'Second item', sellQty: 1 }
    ];
    const partialBaskets = [123, 456, 789].map((id) => {
        const trader = { player_id: id, player_name: `Trader ${id}`, source: 'weav3r', rating: { upvotes: 1, downvotes: 0 } };
        return {
            trader,
            items: [
                {
                    item: items[0],
                    trader,
                    unitPrice: 100,
                    totalPrice: 200,
                    maxPrice: 100,
                    diffCashUnit: 0,
                    diffCashTotal: 0,
                    diffPct: 0,
                    isBestFit: true
                }
            ],
            total: 200
        };
    });

    api.renderBuyerAlternatives(
        { baskets: [], partialBaskets, perItemGrouped: [], perItemUnassigned: [], perItemTotal: 0, grouped: [], unassigned: [] },
        items,
        { preferredTraderIds: [], buyersToShow: 1 },
        {},
        cardsDeck
    );

    const otherOptions = getOtherOptions(cardsDeck);
    const card = otherOptions.children.find((child) => child.className === 'tc-st-trade-card');
    assert.equal(otherOptions.children.filter((child) => child.className === 'tc-st-trade-card').length, 1);
    assert.ok(card.children.some((child) => child.textContent === 'Not included: Second item.'));
    const actions = card.children[0].children[1].children;
    assert.deepEqual(
        actions.map((action) => action.textContent),
        ['Copy Items', 'Copy Note', 'Start Trade']
    );
    assert.match(decodeURIComponent(actions[2].href), /userID=123&description=2x First item: \$100 each/);
    assert.doesNotMatch(decodeURIComponent(actions[2].href), /Second item/);
    const more = otherOptions.children.find((child) => child.textContent === 'Show more (2)');
    const moreCards = otherOptions.children[otherOptions.children.indexOf(more) + 1];
    more.listeners.click();
    assert.equal(moreCards.children.length, 2);
    assert.equal(more.hidden, true);
    assert.match(moreCards.children[1].children[0].children[1].children[2].href, /userID=789/);
});

test('per-item and consolidation sections show the configured number of cards with expandable remainder', () => {
    const { api } = createHarness();
    const cardsDeck = makeElement();
    const items = [
        { id: 42, name: 'First item', sellQty: 1 },
        { id: 43, name: 'Second item', sellQty: 1 }
    ];
    const trades = [123, 456, 789].map((id) => {
        const trader = {
            player_id: id,
            player_name: `Trader ${id}`,
            source: 'weav3r',
            rating: { upvotes: 10, downvotes: 0 }
        };
        return {
            trader,
            items: [
                {
                    item: items[0],
                    trader,
                    unitPrice: 100,
                    totalPrice: 100,
                    maxPrice: 100,
                    diffCashUnit: 0,
                    diffCashTotal: 0,
                    diffPct: 0,
                    isBestFit: true
                }
            ],
            total: 100
        };
    });

    api.renderBuyerAlternatives(
        {
            baskets: [],
            partialBaskets: [],
            perItemGrouped: trades,
            perItemUnassigned: [],
            perItemTotal: 300,
            grouped: trades,
            unassigned: []
        },
        items,
        { preferredTraderIds: [], buyersToShow: 1 },
        {},
        cardsDeck
    );

    const otherOptions = getOtherOptions(cardsDeck);
    const moreButtons = otherOptions.children.filter((child) => child.className === 'tc-st-btn');
    assert.deepEqual(
        moreButtons.map((button) => button.textContent),
        ['Show more (2)', 'Show more (2)']
    );
    assert.equal(otherOptions.children.filter((child) => child.className === 'tc-st-trade-card').length, 2);

    moreButtons[0].listeners.click();

    assert.equal(moreButtons[0].hidden, true);
    assert.equal(moreButtons[1].hidden, undefined);
});

test('activity filter treats missing and future timestamps as unknown', () => {
    const { api } = createHarness();
    const now = Math.floor(Date.now() / 1000);

    assert.equal(api.getActivityStatus({}, 7200), 'unknown');
    assert.equal(api.getActivityStatus({ last_action: now + 60 }, 7200), 'unknown');
    assert.equal(api.getActivityStatus({ last_trade: now - 60 }, 7200), 'active');
    assert.equal(api.getActivityStatus({ last_action: now - 9000 }, 7200), 'inactive');
});

test('Torn status failures remain unknown and are not cached across analyses', async () => {
    const { api, context } = createHarness();
    let requestCount = 0;
    context.GM_xmlhttpRequest = (options) => {
        requestCount += 1;
        options.onload({
            status: 200,
            responseText: JSON.stringify({ status: {} })
        });
    };

    const first = await api.verifyTraderLiveStatus(123, '1234567890abcdef', new Map());
    const second = await api.verifyTraderLiveStatus(123, '1234567890abcdef', new Map());

    assert.equal(first.state, 'unknown');
    assert.equal(second.state, 'unknown');
    assert.equal(requestCount, 2);
});

test('unrecognized Torn status fails closed instead of treating a trader as present', async () => {
    const { api, context } = createHarness();
    context.GM_xmlhttpRequest = (options) =>
        options.onload({ status: 200, responseText: JSON.stringify({ status: { state: 'Unexpected' } }) });

    const result = await api.verifyTraderLiveStatus(123, '1234567890abcdef', new Map());
    assert.equal(result.state, 'unknown');
    assert.match(result.error, /valid player status/);
});

test('missing Torn API key does not trigger a request', async () => {
    const { api, context } = createHarness();
    let requestCount = 0;
    context.GM_xmlhttpRequest = () => {
        requestCount += 1;
    };

    const result = await api.verifyTraderLiveStatus(123, '', new Map());

    assert.equal(result.state, 'unknown');
    assert.match(result.error, /Add a Torn Public API key/);
    assert.equal(requestCount, 0);
});

test('Torn status success is reused from the short-lived cache', async () => {
    const { api, context } = createHarness();
    let requestCount = 0;
    context.GM_xmlhttpRequest = (options) => {
        requestCount += 1;
        options.onload({
            status: 200,
            responseText: JSON.stringify({ status: { state: 'Okay' } })
        });
    };

    const first = await api.verifyTraderLiveStatus(123, '1234567890abcdef', new Map());
    const second = await api.verifyTraderLiveStatus(123, '1234567890abcdef', new Map());

    assert.equal(first.state, 'in_torn');
    assert.equal(second.state, 'in_torn');
    assert.equal(requestCount, 1);
});

test('Torn status records online, idle, offline and unknown without inferring missing activity', async () => {
    const { api, context } = createHarness();
    let online;
    context.GM_xmlhttpRequest = (options) =>
        options.onload({ status: 200, responseText: JSON.stringify({ status: { state: 'Abroad' }, last_action: { status: online } }) });
    for (const [id, value, expected] of [
        [1, 'Online', 'online'],
        [2, 'Idle', 'idle'],
        [3, 'Offline', 'offline'],
        [4, undefined, 'unknown']
    ]) {
        online = value;
        const result = await api.verifyTraderLiveStatus(id, '1234567890abcdef', new Map());
        assert.equal(result.online, expected);
        assert.equal(result.state, 'traveling');
    }
});

test('preferred badges show status, location, fresh coverage, and failure guidance', () => {
    const { api } = createHarness();
    const items = [{ id: 42, name: 'Item', sellQty: 1 }];
    api.preferredPricelists.set(123, { status: 'success', timestamp: Date.now(), prices: new Map([[42, { price: 100 }]]) });
    for (const state of ['online', 'idle', 'offline', 'unknown']) {
        const card = makeElement();
        api.fillPreferredTraderCard(card, 123, items, {}, { online: state, state: 'traveling', timestamp: Date.now() });
        const badges = card.children[0].children[0].children[0].children;
        assert.deepEqual(
            badges.map((badge) => badge.textContent),
            [`Online status: ${state}`, 'Traveling or abroad', '1/1 fresh prices']
        );
        assert.match(badges[0].title, /Torn API checked/);
    }
    const card = makeElement();
    api.fillPreferredTraderCard(card, 123, items, {}, { state: 'unknown', error: 'Torn API key error 2; edit the key before retrying.' });
    const badges = card.children[0].children[0].children[0].children;
    assert.match(badges[0].title, /key error 2/);
    assert.equal(badges[1].textContent, 'Location unknown');
    assert.match(card.children[0].children[0].children[1].textContent, /key error 2/);
});

test('Torn status checks use bounded concurrency and stop at the analysis deadline', async () => {
    const { api, context } = createHarness();
    let currentTime = 1_700_000_000_000;
    context.Date = { now: () => currentTime };
    let requestCount = 0;
    let activeCount = 0;
    let maximumConcurrency = 0;
    context.GM_xmlhttpRequest = (options) => {
        requestCount += 1;
        activeCount += 1;
        maximumConcurrency = Math.max(maximumConcurrency, activeCount);
        const playerId = Number(new URL(options.url).pathname.split('/').pop());
        assert.ok(options.timeout > 0 && options.timeout <= 5000);
        queueMicrotask(() => {
            activeCount -= 1;
            if (playerId === 4) currentTime += 16_000;
            const state = playerId <= 4 ? 'traveling' : 'Okay';
            options.onload({
                status: 200,
                responseText: JSON.stringify({ status: { state } })
            });
        });
        return { abort() {} };
    };
    const traders = Array.from({ length: 5 }, (_, index) => ({
        player_id: index + 1,
        player_name: `Trader ${index + 1}`,
        price: 100,
        last_action: Math.floor(currentTime / 1000),
        rating: { upvotes: 20, downvotes: 0, total: 20 }
    }));

    const result = await api.groupTradesAsync(
        [{ id: 42, name: 'Test item', sellQty: 1 }],
        { 42: { traders } },
        {
            activeOnly: true,
            apiKey: '1234567890abcdef',
            lastActionMinutes: 120,
            minProfitPct: 50,
            minUpvotes: 0,
            minRatingPct: 0,
            consolidationBoost: 0
        }
    );

    assert.equal(maximumConcurrency, 4);
    assert.equal(requestCount, 4);
    assert.equal(result.grouped.length, 0);
    assert.match(result.statusErrors.join(' '), /exceeded the analysis time limit/);
});

test('active Torn status requests can be aborted when analysis becomes stale', async () => {
    const { api, context } = createHarness();
    let abortCount = 0;
    context.GM_xmlhttpRequest = (options) => ({
        abort() {
            abortCount += 1;
            options.onabort();
        }
    });

    const statusRequest = api.verifyTraderLiveStatus(123, '1234567890abcdef', new Map());
    api.cancelActiveTornStatusRequests();
    const result = await statusRequest;

    assert.equal(abortCount, 1);
    assert.equal(result.state, 'unknown');
});

test('HTTP errors do not expose credentials embedded in request URLs', async () => {
    const { api, context } = createHarness();
    const secret = 'secret-token-value';
    context.GM_xmlhttpRequest = (options) => {
        options.onload({ status: 500, responseText: secret });
    };

    await assert.rejects(api.httpGet(`https://example.test/data?key=${secret}`, 'Provider'), (error) => {
        assert.match(error.message, /HTTP 500/);
        assert.equal(error.message.includes(secret), false);
        return true;
    });
});

test('a Weav3r item lookup sends one request and distinguishes an empty result', async () => {
    const { api, context } = createHarness();
    const button = makeElement();
    const status = makeElement();
    let requestCount = 0;
    context.GM_xmlhttpRequest = (options) => {
        requestCount += 1;
        assert.match(options.url, /marketplace\/42\/traders$/);
        options.onload({
            status: 200,
            responseText: JSON.stringify({ traders: [] })
        });
    };

    await api.loadWeav3rForItem(42, 'Test item', button, status);

    assert.equal(requestCount, 1);
    assert.equal(button.disabled, false);
    assert.match(status.textContent, /no offers/);
    assert.equal(api.weav3rResults.get(42).status, 'success');
    assert.deepEqual(Array.from(api.weav3rResults.get(42).traders), []);
});

test('Weav3r lookup normalizes trader identifiers, prices, and ratings', async () => {
    const { api, context } = createHarness();
    context.GM_xmlhttpRequest = (options) => {
        assert.equal(options.method, 'GET');
        assert.equal(options.url, 'https://weav3r.dev/api/marketplace/42/traders');
        options.onload({
            status: 200,
            responseText: JSON.stringify({
                traders: [
                    {
                        user_id: '123',
                        name: '  Trader  ',
                        price: '1250',
                        rating: { upvotes: '20', downvotes: '2', total: '22' },
                        last_action: '1700000000'
                    }
                ]
            })
        });
    };

    const { traders } = await api.fetchWeav3rTraders(42);

    assert.equal(traders.length, 1);
    assert.equal(traders[0].player_id, 123);
    assert.equal(traders[0].player_name, 'Trader');
    assert.equal(traders[0].price, 1250);
    assert.equal(traders[0].rating.upvotes, 20);
    assert.equal(traders[0].rating.downvotes, 2);
    assert.equal(traders[0].rating.total, 22);
    assert.equal(traders[0].last_action, 1700000000);
    assert.equal(traders[0].source, 'weav3r');
});

test('Weav3r rejects invalid item IDs without starting a request', async () => {
    const { api, context } = createHarness();
    let requestCount = 0;
    context.GM_xmlhttpRequest = () => {
        requestCount += 1;
    };

    for (const itemId of [0, -1, 1.5, 'invalid']) {
        await assert.rejects(api.fetchWeav3rTraders(itemId), /Invalid item ID/);
    }
    assert.equal(requestCount, 0);
});

test('Weav3r lookup reports HTTP, JSON, response shape, and trader record failures', async () => {
    const cases = [
        { response: { status: 503, responseText: '{}' }, error: /HTTP 503/ },
        { response: { status: 200, responseText: '{' }, error: /invalid JSON/ },
        { response: { status: 200, responseText: '{}' }, error: /traders list/ },
        { response: { status: 200, responseText: '{"traders":[{"id":123,"price":0}]}' }, error: /invalid trader record/ }
    ];

    for (const { response, error } of cases) {
        const { api, context } = createHarness();
        const button = makeElement();
        const status = makeElement();
        api.weav3rResults.set(42, { status: 'success', traders: [{ price: 99 }] });
        context.GM_xmlhttpRequest = (options) => options.onload(response);

        await api.loadWeav3rForItem(42, 'Test item', button, status);

        assert.equal(button.disabled, false);
        assert.equal(api.weav3rResults.get(42).status, 'error');
        assert.equal(api.weav3rResults.get(42).traders.length, 0);
        assert.match(status.textContent, error);
    }
});

test('Weav3r lookup prevents duplicate clicks while pending and permits retry after timeout', async () => {
    const { api, context } = createHarness();
    const button = makeElement();
    const status = makeElement();
    let requestCount = 0;
    let pendingRequest;
    context.GM_xmlhttpRequest = (options) => {
        requestCount += 1;
        pendingRequest = options;
    };

    const first = api.loadWeav3rForItem(42, 'Test item', button, status);
    assert.equal(button.disabled, true);
    await api.loadWeav3rForItem(42, 'Test item', button, status);
    assert.equal(requestCount, 1);
    pendingRequest.ontimeout();
    await first;
    assert.equal(button.disabled, false);
    assert.match(status.textContent, /timed out/);
    assert.equal(api.weav3rResults.get(42).status, 'error');

    const retry = api.loadWeav3rForItem(42, 'Test item', button, status);
    await new Promise((resolve) => setImmediate(resolve));
    pendingRequest.onload({
        status: 200,
        responseText: JSON.stringify({ traders: [{ id: 123, name: 'Trader', price: 100 }] })
    });
    await retry;
    assert.equal(requestCount, 2);
    assert.equal(button.disabled, false);
    assert.equal(api.weav3rResults.get(42).status, 'success');
    assert.match(status.textContent, /1 Weav3r offer/);
});

test('Weav3r recommendations apply reputation, price, and activity filters before status checks', async () => {
    const { api, context } = createHarness();
    const now = Math.floor(Date.now() / 1000);
    const trader = (id, price, upvotes, downvotes, lastAction) => ({
        player_id: id,
        player_name: `Trader ${id}`,
        price,
        last_action: lastAction,
        rating: { upvotes, downvotes, total: upvotes + downvotes },
        source: 'weav3r'
    });
    const traders = [
        trader(1, 100, 20, 0, now - 9000),
        trader(2, 95, 10, 0, now - 60),
        trader(3, 94, 20, 0, now - 60),
        trader(4, 500, 9, 0, now - 60),
        trader(5, 600, 10, 10, now - 60),
        trader(6, 100, 20, 0, 0)
    ];
    const requestedIds = [];
    context.GM_xmlhttpRequest = (options) => {
        requestedIds.push(Number(new URL(options.url).pathname.split('/').pop()));
        options.onload({ status: 200, responseText: JSON.stringify({ status: { state: 'Okay' } }) });
    };

    const result = await api.groupTradesAsync(
        [{ id: 42, name: 'Test item', sellQty: 3 }],
        { 42: { traders } },
        {
            activeOnly: true,
            apiKey: '1234567890abcdef',
            lastActionMinutes: 120,
            minProfitPct: 95,
            minUpvotes: 10,
            minRatingPct: 90,
            consolidationBoost: 0
        }
    );

    assert.deepEqual(requestedIds, [2]);
    assert.equal(result.unknownActivityCount, 1);
    assert.equal(result.grouped.length, 1);
    assert.equal(result.grouped[0].trader.player_id, 2);
    assert.equal(result.grouped[0].total, 285);
    assert.equal(result.grouped[0].items[0].diffCashUnit, -5);
    assert.equal(result.grouped[0].items[0].diffCashTotal, -15);
});

test('Weav3r recommendations consolidate eligible items using the configured bonus', async () => {
    const { api } = createHarness();
    const trader = (id, price) => ({
        player_id: id,
        player_name: `Trader ${id}`,
        price,
        rating: { upvotes: 20, downvotes: 0, total: 20 },
        source: 'weav3r'
    });
    const items = [
        { id: 42, name: 'First item', sellQty: 2 },
        { id: 43, name: 'Second item', sellQty: 3 }
    ];
    const traderMap = {
        42: { traders: [trader(1, 100), trader(2, 90)] },
        43: { traders: [trader(1, 99), trader(2, 105)] }
    };
    const config = {
        activeOnly: false,
        lastActionMinutes: 120,
        minProfitPct: 90,
        minUpvotes: 10,
        minRatingPct: 90,
        consolidationBoost: 10
    };

    const result = await api.groupTradesAsync(items, traderMap, config);
    const withoutBonus = await api.groupTradesAsync(items, traderMap, { ...config, consolidationBoost: 0 });

    assert.equal(result.grouped.length, 1);
    assert.equal(result.grouped[0].trader.player_id, 1);
    assert.equal(result.grouped[0].items.length, 2);
    assert.equal(result.grouped[0].total, 497);
    assert.equal(result.grouped[0].items[1].diffCashTotal, -18);
    assert.equal(withoutBonus.grouped.length, 2);
    assert.equal(withoutBonus.grouped[0].trader.player_id, 2);
});

test('a loaded Weav3r offer produces a trade recommendation without another marketplace request', async () => {
    const cardsDeck = makeElement();
    const analysisStatus = makeElement();
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_active_only: 'false'
        },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': analysisStatus,
            'tc-st-cards-deck': cardsDeck
        }
    );
    const lookupButton = makeElement();
    const lookupStatus = makeElement();
    api.selectedItems.set(42, { id: 42, name: 'Test item', sellQty: 3 });
    let requestCount = 0;
    context.GM_xmlhttpRequest = (options) => {
        requestCount += 1;
        options.onload({
            status: 200,
            responseText: JSON.stringify({
                traders: [
                    {
                        player_id: 123,
                        player_name: 'Trader',
                        price: 100,
                        rating: { upvotes: 20, downvotes: 0, total: 20 }
                    }
                ]
            })
        });
    };

    await api.loadWeav3rForItem(42, 'Test item', lookupButton, lookupStatus);
    await api.runBuyerAnalysis();

    assert.equal(requestCount, 1);
    assert.match(lookupStatus.textContent, /1 Weav3r offer/);
    assert.match(analysisStatus.textContent, /1 eligible buyer.*\$300/);
    const card = cardsDeck.children.find((child) => child.className === 'tc-st-trade-card');
    assert.equal(
        card.children[0].children[1].children.find((child) => child.href).href,
        'https://www.torn.com/trade.php#step=start&userID=123&description=3x%20Test%20item%3A%20%24100%20each%20%7C%20%24300'
    );
    assert.equal(card.children[1].children[0].children[1].textContent, '$300');
    assert.equal(card.children.length, 2, 'single-item total is not repeated');
});

test('TornExchange bulk loading is a separate single-request action', async () => {
    const button = makeElement();
    const status = makeElement();
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_te_enabled: 'true',
            tc_smart_trader_tc_te_api_key: JSON.stringify('te-secret')
        },
        {
            'tc-st-btn-te-load': button,
            'tc-st-te-status': status
        }
    );
    let requestCount = 0;
    context.GM_xmlhttpRequest = (options) => {
        requestCount += 1;
        assert.match(options.url, /^https:\/\/tornexchange\.com\/api\/all_best_listings\?/);
        options.onload({
            status: 200,
            responseText: JSON.stringify({ status: 'success', data: {} })
        });
    };

    await api.loadTornExchangeListingsFromButton();

    assert.equal(requestCount, 1);
    assert.equal(button.disabled, false);
    assert.match(status.textContent, /item listing\(s\) loaded/);
});

test('buyer analysis explains missing basket items from fresh cached results without fetching', async () => {
    const runButton = makeElement();
    const resultsBox = makeElement();
    const status = makeElement();
    const cardsDeck = makeElement();
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_preferred_trader_ids: JSON.stringify([123])
        },
        {
            'tc-st-btn-run': runButton,
            'tc-st-results-container': resultsBox,
            'tc-st-results-status': status,
            'tc-st-cards-deck': cardsDeck
        }
    );
    let requestCount = 0;
    context.GM_xmlhttpRequest = () => {
        requestCount += 1;
    };
    api.selectedItems.set(42, { id: 42, name: 'Covered item', sellQty: 1 });
    api.selectedItems.set(43, { id: 43, name: 'Missing item', sellQty: 1 });
    api.weav3rResults.set(42, { status: 'success', timestamp: Date.now(), traders: [] });
    api.weav3rResults.set(43, { status: 'success', timestamp: Date.now(), traders: [] });
    api.preferredPricelists.set(123, {
        status: 'success',
        timestamp: Date.now(),
        prices: new Map([[42, { price: 100 }]])
    });

    await api.runBuyerAnalysis();

    assert.equal(requestCount, 0);
    assert.match(status.textContent, /reused 3 fresh Weav3r result/);
    assert.ok(
        cardsDeck.children.some((child) =>
            child.textContent.includes('No single eligible trader has fresh, filter-matching offers for all 2 selected items.')
        )
    );
    assert.ok(
        cardsDeck.children.some(
            (child) =>
                child.textContent.includes('Trader #123 has prices for 1/2 selected items') &&
                child.textContent.includes("Missing from this trader's loaded data: Missing item.")
        )
    );
});

test('analysis checks preferred trader status even when filters are off and no offers exist', async () => {
    const cardsDeck = makeElement();
    const { api, context } = createHarness(
        { tc_smart_trader_tc_preferred_trader_ids: JSON.stringify([123]) },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': makeElement(),
            'tc-st-cards-deck': cardsDeck
        }
    );
    configureUserscriptStorage(context, { tc_torn_api_key: '1234567890abcdef' });
    api.selectedItems.set(42, { id: 42, name: 'Item', sellQty: 1 });
    api.weav3rResults.set(42, { status: 'success', timestamp: Date.now(), traders: [] });
    api.preferredPricelists.set(123, { status: 'success', timestamp: Date.now(), prices: new Map() });
    const requests = [];
    context.GM_xmlhttpRequest = (options) => {
        requests.push(options.url);
        options.onload({ status: 200, responseText: JSON.stringify({ status: { state: 'Okay' }, last_action: { status: 'Online' } }) });
    };

    await api.runBuyerAnalysis();

    assert.equal(requests.length, 1);
    assert.match(requests[0], /^https:\/\/api\.torn\.com\/user\/123\?/);
    const card = cardsDeck.children.find((child) => child.className === 'tc-st-trade-card');
    const badges = card.children[0].children[0].children[0].children;
    assert.equal(badges[0].textContent, 'Online status: online');
    assert.equal(badges[1].textContent, 'In Torn');
    assert.equal(badges[2].textContent, '0/1 fresh prices');
});

test('Find Best Buyers loads missing item offers, preferred pricelists, and enabled TornExchange data, then reuses cache', async () => {
    const status = makeElement();
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_active_only: 'false',
            tc_smart_trader_tc_preferred_trader_ids: JSON.stringify([123]),
            tc_smart_trader_tc_te_enabled: 'true',
            tc_smart_trader_tc_te_api_key: JSON.stringify('te-secret')
        },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': status,
            'tc-st-cards-deck': makeElement(),
            'tc-st-te-status': makeElement()
        }
    );
    const requests = [];
    context.GM_xmlhttpRequest = (options) => {
        requests.push(options.url);
        let response;
        if (options.url.includes('/api/marketplace/')) {
            const itemId = Number(options.url.match(/marketplace\/(\d+)\/traders/)[1]);
            response = {
                item_id: itemId,
                traders: [
                    {
                        player_id: 123,
                        player_name: 'Trader',
                        price: 100,
                        rating: { upvotes: 20, downvotes: 0, total: 20 }
                    }
                ]
            };
        } else if (options.url.includes('/api/pricelist/')) {
            response = [{ itemId: 42, buyPrice: 95 }];
        } else {
            response = { status: 'success', data: {} };
        }
        options.onload({ status: 200, responseText: JSON.stringify(response) });
    };
    api.selectedItems.set(42, { id: 42, name: 'Item A', sellQty: 1 });
    api.selectedItems.set(43, { id: 43, name: 'Item B', sellQty: 1 });

    await api.runBuyerAnalysis();

    assert.equal(requests.length, 4);
    assert.match(requests[0], /api\/marketplace\/42\/traders/);
    assert.match(requests[1], /api\/marketplace\/43\/traders/);
    assert.match(requests[2], /api\/pricelist\/123/);
    assert.match(requests[3], /tornexchange\.com\/api\/all_best_listings/);
    assert.match(status.textContent, /Analysis complete/);
    assert.match(status.textContent, /Loaded 2 Weav3r item result\(s\)/);
    assert.match(status.textContent, /loaded 1 preferred pricelist/);
    assert.match(status.textContent, /Loaded 0 TornExchange item listing/);

    await api.runBuyerAnalysis();

    assert.equal(requests.length, 4);
    assert.match(status.textContent, /reused 3 fresh Weav3r result/);
    assert.match(status.textContent, /Reused fresh TornExchange listings/);
});

test('a long-idle search bypasses HTTP cache on its single item request and reuses fresh preferred prices', async () => {
    const status = makeElement();
    const deck = makeElement();
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_active_only: 'false',
            tc_smart_trader_tc_preferred_trader_ids: JSON.stringify([123, 456, 789])
        },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': status,
            'tc-st-cards-deck': deck
        }
    );
    const now = 1700000000000;
    context.Date = { now: () => now };
    const quote = { player_id: 123, price: 100, rating: { upvotes: 20, downvotes: 0, total: 20 } };
    api.selectedItems.set(42, { id: 42, name: 'Cough Syrup', sellQty: 1 });
    api.weav3rResults.set(42, { status: 'success', timestamp: now - 900000, traders: [quote] });
    for (const traderId of [123, 456, 789]) {
        api.preferredPricelists.set(traderId, { status: 'success', timestamp: now, prices: new Map() });
    }
    const requests = [];
    context.GM_xmlhttpRequest = (options) => {
        requests.push(options);
        options.onload({
            status: 200,
            responseText: JSON.stringify({
                item_id: 42,
                total_count: 1,
                generated_at: now / 1000,
                traders: [quote]
            })
        });
    };

    await api.runBuyerAnalysis();

    assert.equal(requests.length, 1);
    assert.equal(requests[0].nocache, true);
    assert.equal(JSON.parse(context.localStorage.getItem('tc_smart_trader_weav3r_request_times')).length, 1);
    assert.equal(api.getItemTraders(42, {}).traders.length, 1);
    assert.ok(deck.children.some((child) => child.className === 'tc-st-trade-card'));
    assert.match(status.textContent, /Analysis complete/);
    assert.match(status.textContent, /reused 3 fresh Weav3r/);

    await api.runBuyerAnalysis();
    assert.equal(requests.length, 1, 'fresh offers should be reused');
});

test('a recent provider snapshot remains usable and explains that its age should be confirmed', async () => {
    const status = makeElement();
    const deck = makeElement();
    const { api, context } = createHarness(
        { tc_smart_trader_tc_active_only: 'false' },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': status,
            'tc-st-cards-deck': deck
        }
    );
    const now = 1700000000000;
    context.Date = { now: () => now };
    api.selectedItems.set(42, { id: 42, name: 'Ecstasy', sellQty: 1 });
    context.GM_xmlhttpRequest = (options) => {
        options.onload({
            status: 200,
            responseText: JSON.stringify({
                item_id: 42,
                generated_at: (now - 360000) / 1000,
                total_count: 1,
                traders: [
                    {
                        player_id: 123,
                        player_name: 'Buyer',
                        price: 100,
                        rating: { upvotes: 20, downvotes: 0, total: 20 }
                    }
                ]
            })
        });
    };

    await api.runBuyerAnalysis();

    assert.equal(api.getItemTraders(42, {}).traders.length, 1);
    assert.ok(deck.children.some((child) => child.className === 'tc-st-trade-card'));
    const details = deck.children.find((child) => child.tagName === 'DETAILS');
    assert.ok(details.children.some((child) => /provider snapshot was generated 6m ago; confirm the final price/.test(child.textContent)));
    assert.match(status.textContent, /1 eligible buyer/);
});

test('expired provider offers show a limited unfiltered comparison without a retry', async () => {
    const status = makeElement();
    const deck = makeElement();
    const { api, context } = createHarness(
        { tc_smart_trader_tc_active_only: 'false' },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': status,
            'tc-st-cards-deck': deck
        }
    );
    const now = 1700000000000;
    context.Date = { now: () => now };
    api.selectedItems.set(42, { id: 42, name: 'Cough Syrup', sellQty: 1 });
    let requests = 0;
    context.GM_xmlhttpRequest = (options) => {
        requests += 1;
        options.onload({
            status: 200,
            responseText: JSON.stringify({
                generated_at: (now - 1860000) / 1000,
                total_count: 70,
                traders: Array.from({ length: 70 }, (_, index) => ({
                    player_id: index + 1,
                    player_name: `Trader ${index + 1}`,
                    price: 100 + index
                }))
            })
        });
    };

    await api.runBuyerAnalysis();

    assert.equal(requests, 1);
    assert.equal(api.getItemTraders(42, {}).traders.length, 0);
    assert.equal(
        deck.children.some((child) => child.className === 'tc-st-trade-card'),
        false
    );
    assert.ok(status.textContent.length < 180);
    assert.match(deck.children[0].textContent, /trying again immediately may return the same prices/);
    assert.ok(deck.children.some((child) => /filters have not been checked/.test(child.textContent)));
    const rows = deck.children.filter((child) => child.children.some((entry) => entry.tagName === 'A'));
    assert.equal(rows.length, 3);
    assert.equal(rows[0].children[0].textContent, 'Trader 70 [70]');
    assert.equal(rows[0].children[0].href, 'https://www.torn.com/profiles.php?XID=70');
    assert.match(rows[0].children[1].textContent, /\$169 each \(weav3r, provider generated 31m ago\)/);
    const details = deck.children.find((child) => child.tagName === 'DETAILS');
    assert.ok(details);
    assert.ok(!details.open);
    assert.match(details.children[0].textContent, /Marketplace details/);
    assert.ok(details.children.some((child) => child.textContent.includes('Stale/failed-refresh estimates')));
    assert.ok(details.children.some((child) => child.textContent.includes('67 more omitted')));
    assert.ok(details.children.some((child) => child.textContent.includes('provider generated 31m ago')));
    assert.ok(details.children.some((child) => child.textContent.includes('Weav3r returned expired offers for 1 item(s)')));
    assert.equal(context.timers.size, 0, 'stale responses must not schedule background refreshes');
});

test('multi-item searches limit stale comparisons per item even when another item has fresh offers', async () => {
    const deck = makeElement();
    const { api, context } = createHarness(
        { tc_smart_trader_tc_active_only: 'false', tc_smart_trader_tc_buyers_to_show: '1' },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': makeElement(),
            'tc-st-cards-deck': deck
        }
    );
    const now = 1700000000000;
    context.Date = { now: () => now };
    for (const [id, name] of [
        [42, 'Fresh'],
        [43, 'Stale A'],
        [44, 'Stale B']
    ]) {
        api.selectedItems.set(id, { id, name, sellQty: 1 });
    }
    context.GM_xmlhttpRequest = (options) => {
        const id = Number(options.url.match(/marketplace\/(\d+)\/traders/)[1]);
        options.onload({
            status: 200,
            responseText: JSON.stringify({
                item_id: id,
                generated_at: (now - (id === 42 ? 0 : 1860000)) / 1000,
                traders: [
                    { player_id: 1, player_name: 'Lower', price: 100, rating: { upvotes: 20, downvotes: 0 } },
                    { player_id: 2, player_name: 'Higher', price: 110, rating: { upvotes: 20, downvotes: 0 } }
                ]
            })
        });
    };

    await api.runBuyerAnalysis();

    const headings = deck.children.filter((child) => child.textContent.includes('outdated prices for comparison only'));
    assert.deepEqual(
        headings.map((child) => child.textContent),
        ['Stale A: outdated prices for comparison only', 'Stale B: outdated prices for comparison only']
    );
    const staleRows = deck.children.filter(
        (child) =>
            child.children.some((entry) => entry.textContent === 'Higher [2]') &&
            child.children.some((entry) => /provider generated 31m ago/.test(entry.textContent))
    );
    assert.equal(staleRows.length, 2);
    assert.equal(api.getItemTraders(43, {}).traders.length, 0);
    assert.equal(api.getItemTraders(44, {}).traders.length, 0);
});

test('the queue respects the rolling request cap and Stop Search after an expired response', async () => {
    const status = makeElement();
    const { api, context } = createHarness(
        { tc_smart_trader_tc_active_only: 'false' },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': status,
            'tc-st-cards-deck': makeElement()
        }
    );
    const now = 1700000000000;
    context.Date = { now: () => now };
    context.localStorage.setItem('tc_smart_trader_weav3r_request_times', JSON.stringify(Array(9).fill(now)));
    api.selectedItems.set(42, { id: 42, name: 'A', sellQty: 1 });
    api.selectedItems.set(43, { id: 43, name: 'B', sellQty: 1 });
    let requests = 0;
    context.GM_xmlhttpRequest = (options) => {
        requests += 1;
        options.onload({
            status: 200,
            responseText: JSON.stringify({ generated_at: (now - 1860000) / 1000, traders: [] })
        });
    };

    const analysis = api.runBuyerAnalysis();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests, 1);
    assert.match(status.textContent, /10-request Weav3r cap is reached/);
    api.handleBuyerAnalysisAction();
    await analysis;

    assert.equal(requests, 1);
    assert.match(status.textContent, /Search cancelled/);
    assert.equal(context.timers.size, 0);
});

test('a failed refresh preserves stale evidence and stops on HTTP 429', async () => {
    for (const responseStatus of [503, 429]) {
        const status = makeElement();
        const { api, context } = createHarness(
            { tc_smart_trader_tc_active_only: 'false' },
            {
                'tc-st-btn-run': makeElement(),
                'tc-st-results-container': makeElement(),
                'tc-st-results-status': status,
                'tc-st-cards-deck': makeElement()
            }
        );
        api.selectedItems.set(42, { id: 42, name: 'A', sellQty: 1 });
        api.selectedItems.set(43, { id: 43, name: 'B', sellQty: 1 });
        api.weav3rResults.set(42, {
            status: 'success',
            timestamp: Date.now() - 900000,
            traders: [{ player_id: 123, price: 100, source: 'weav3r' }]
        });
        const requests = [];
        context.GM_xmlhttpRequest = (options) => {
            requests.push(options.url);
            options.onload({
                status: requests.length === 1 ? responseStatus : 200,
                responseText: JSON.stringify({ traders: [] })
            });
        };

        await api.runBuyerAnalysis();

        assert.equal(requests.length, responseStatus === 429 ? 1 : 2);
        const data = api.getItemTraders(42, {});
        assert.equal(data.traders.length, 0);
        assert.equal(data.staleOffers.length, 1);
        assert.match(data.errors.join(' '), new RegExp(`HTTP ${responseStatus}`));
    }
});

test('Stop Search finishes the active lookup but starts no further marketplace requests', async () => {
    const status = makeElement();
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_active_only: 'false',
            tc_smart_trader_tc_te_enabled: 'true',
            tc_smart_trader_tc_te_api_key: JSON.stringify('te-secret')
        },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': status,
            'tc-st-cards-deck': makeElement()
        }
    );
    const requests = [];
    let activeRequest;
    context.GM_xmlhttpRequest = (options) => {
        requests.push(options.url);
        activeRequest = options;
    };
    api.selectedItems.set(42, { id: 42, name: 'Item A', sellQty: 1 });
    api.selectedItems.set(43, { id: 43, name: 'Item B', sellQty: 1 });

    const analysis = api.runBuyerAnalysis();
    await new Promise((resolve) => setImmediate(resolve));
    api.handleBuyerAnalysisAction();
    activeRequest.onload({
        status: 200,
        responseText: JSON.stringify({
            item_id: 42,
            generated_at: Math.floor(Date.now() / 1000) - 900,
            traders: [
                {
                    player_id: 123,
                    player_name: 'Trader',
                    price: 100,
                    rating: { upvotes: 20, downvotes: 0, total: 20 }
                }
            ]
        })
    });
    await analysis;

    assert.equal(requests.length, 1);
    assert.match(requests[0], /api\/marketplace\/42\/traders/);
    assert.match(status.textContent, /Search cancelled; analyzing data already loaded/);
    assert.doesNotMatch(requests.join(' '), /tornexchange\.com/);
});

test('Stop Search cancels while waiting for the Weav3r rate window without making a request', async () => {
    const status = makeElement();
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_active_only: 'false'
        },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': status,
            'tc-st-cards-deck': makeElement()
        }
    );
    let requestCount = 0;
    context.GM_xmlhttpRequest = () => {
        requestCount += 1;
    };
    context.localStorage.setItem('tc_smart_trader_weav3r_request_times', JSON.stringify(Array(10).fill(Date.now())));
    api.selectedItems.set(42, { id: 42, name: 'Item A', sellQty: 1 });

    const analysis = api.runBuyerAnalysis();
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(status.textContent, /10-request Weav3r cap is reached/);
    api.handleBuyerAnalysisAction();
    await analysis;

    assert.equal(requestCount, 0);
    assert.match(status.textContent, /Search cancelled; analyzing data already loaded/);
});

test('manual Weav3r lookups stop at the rolling per-minute request cap', async () => {
    const { api, context } = createHarness();
    const lookupStatus = makeElement();
    let requestCount = 0;
    context.GM_xmlhttpRequest = () => {
        requestCount += 1;
    };
    context.localStorage.setItem('tc_smart_trader_weav3r_request_times', JSON.stringify(Array(10).fill(Date.now())));

    await api.loadWeav3rForItem(42, 'Test item', makeElement(), lookupStatus);

    assert.equal(requestCount, 0);
    assert.match(lookupStatus.textContent, /request cap reached/);
});

test('HTTP 429 stops the queue before the enabled TornExchange request', async () => {
    const status = makeElement();
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_te_enabled: 'true',
            tc_smart_trader_tc_te_api_key: JSON.stringify('te-secret')
        },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': status,
            'tc-st-cards-deck': makeElement()
        }
    );
    api.selectedItems.set(42, { id: 42, name: 'A', sellQty: 1 });
    api.selectedItems.set(43, { id: 43, name: 'B', sellQty: 1 });
    const requests = [];
    context.GM_xmlhttpRequest = (options) => {
        requests.push(options.url);
        options.onload({ status: 429, responseText: '{}' });
    };
    await api.runBuyerAnalysis();
    assert.equal(requests.length, 1);
    assert.match(requests[0], /weav3r\.dev/);
});

test('manual Weav3r requests share a rolling cap across simultaneous tabs and reloads', async () => {
    const shared = { storage: new Map(), locks: createLocks() };
    const first = createHarness({}, {}, shared);
    const second = createHarness({}, {}, shared);
    let now = 1700000000000;
    let requests = 0;
    for (const { context } of [first, second]) {
        context.Date = { now: () => now };
        context.GM_xmlhttpRequest = (options) => {
            requests += 1;
            options.onload({ status: 200, responseText: JSON.stringify({ traders: [] }) });
        };
    }
    await Promise.all(
        Array.from({ length: 12 }, (_, index) => {
            const { api } = index % 2 === 0 ? first : second;
            return api.loadWeav3rForItem(index + 1, 'Item', makeElement(), makeElement());
        })
    );
    assert.equal(requests, 10);
    const reloaded = createHarness({}, {}, shared);
    reloaded.context.Date = { now: () => now };
    reloaded.context.GM_xmlhttpRequest = first.context.GM_xmlhttpRequest;
    await reloaded.api.loadWeav3rForItem(42, 'Item', makeElement(), makeElement());
    assert.equal(requests, 10);
    now += 60000;
    await reloaded.api.loadWeav3rForItem(42, 'Item', makeElement(), makeElement());
    assert.equal(requests, 11);
});

test('preferred pricelist requests share the same cap as item requests', async () => {
    const shared = { storage: new Map(), locks: createLocks() };
    const first = createHarness({}, {}, shared);
    const second = createHarness({}, {}, shared);
    shared.storage.set('tc_smart_trader_weav3r_request_times', JSON.stringify(Array(9).fill(Date.now())));
    let requests = 0;
    first.context.GM_xmlhttpRequest = (options) => {
        requests += 1;
        options.onload({ status: 200, responseText: '[]' });
    };
    second.context.GM_xmlhttpRequest = () => {
        requests += 1;
    };
    await first.api.loadPreferredPricelist(123, makeElement());
    const status = makeElement();
    await second.api.loadWeav3rForItem(42, 'Item', makeElement(), status);
    assert.equal(requests, 1);
    assert.match(status.textContent, /request cap reached/);
});

test('Weav3r requests fail visibly when shared coordination or storage is unavailable', async () => {
    for (const [breakCoordination, expectedMessage] of [
        [
            (context) => {
                delete context.navigator.locks;
            },
            /rate-limit coordination/i
        ],
        [
            (context) => {
                context.localStorage.setItem = () => {
                    throw new Error('denied');
                };
            },
            /rate-limit storage/i
        ]
    ]) {
        const { api, context } = createHarness();
        const status = makeElement();
        let requests = 0;
        context.GM_xmlhttpRequest = () => {
            requests += 1;
        };
        breakCoordination(context);
        await api.loadWeav3rForItem(42, 'Item', makeElement(), status);
        assert.equal(requests, 0);
        assert.match(status.textContent, expectedMessage);
    }
});

test('cancelling while awaiting the shared lock starts no request', async () => {
    let release;
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const shared = {
        locks: {
            request: async (name, callback) => {
                await gate;
                return callback();
            }
        }
    };
    const status = makeElement();
    const { api, context } = createHarness(
        {},
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': status,
            'tc-st-cards-deck': makeElement()
        },
        shared
    );
    api.selectedItems.set(42, { id: 42, name: 'Item', sellQty: 1 });
    let requests = 0;
    context.GM_xmlhttpRequest = () => {
        requests += 1;
    };
    const analysis = api.runBuyerAnalysis();
    await new Promise((resolve) => setImmediate(resolve));
    api.handleBuyerAnalysisAction();
    release();
    await analysis;
    assert.equal(requests, 0);
});

test('buyer analysis names the missing items from the eligible trader with the widest coverage', async () => {
    const cardsDeck = makeElement();
    const { api } = createHarness(
        {
            tc_smart_trader_tc_active_only: 'false'
        },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': makeElement(),
            'tc-st-cards-deck': cardsDeck
        }
    );
    const quote = (id) => ({
        player_id: id,
        player_name: `Trader ${id}`,
        price: 100,
        rating: { upvotes: 20, downvotes: 0, total: 20 },
        source: 'weav3r'
    });
    api.selectedItems.set(42, { id: 42, name: 'A', sellQty: 1 });
    api.selectedItems.set(43, { id: 43, name: 'B', sellQty: 1 });
    api.selectedItems.set(44, { id: 44, name: 'C', sellQty: 1 });
    api.weav3rResults.set(42, { status: 'success', timestamp: Date.now(), traders: [quote(123), quote(456)] });
    api.weav3rResults.set(43, { status: 'success', timestamp: Date.now(), traders: [quote(123)] });
    api.weav3rResults.set(44, { status: 'success', timestamp: Date.now(), traders: [quote(456)] });

    await api.runBuyerAnalysis();

    assert.ok(
        cardsDeck.children.some((child) =>
            child.textContent.includes('No single eligible trader has fresh, filter-matching offers for all 3 selected items.')
        )
    );
    assert.ok(
        cardsDeck.children.some(
            (child) =>
                child.textContent.includes('Trader 123 [123] has prices for 2/3 selected items') &&
                child.textContent.includes("Missing from this trader's loaded data: C.")
        )
    );
});

test('preferred trader IDs persist and reject invalid or duplicate values', () => {
    const { api } = createHarness();
    const config = api.getConfig();
    config.preferredTraderIds = ['123', '', '456'];
    api.saveConfig(config);

    assert.deepEqual(Array.from(api.getConfig().preferredTraderIds), [123, 456]);
    assert.throws(() => api.validatePreferredTraderIds(['0']), /positive whole/);
    assert.throws(() => api.validatePreferredTraderIds(['1e3']), /positive whole/);
    assert.throws(() => api.validatePreferredTraderIds(['123', '123']), /unique/);
    assert.throws(() => api.validatePreferredTraderIds(['1', '2', '3', '4']), /up to three/);
});

test('buyer display setting defaults to three, persists valid limits, and rejects invalid values', () => {
    const { api } = createHarness();
    const config = api.getConfig();
    assert.equal(config.buyersToShow, 3);
    api.saveConfig({ ...config, buyersToShow: 1 });
    assert.equal(api.getConfig().buyersToShow, 1);
    api.saveConfig({ ...config, buyersToShow: 10 });
    assert.equal(api.getConfig().buyersToShow, 10);
    api.saveConfig({ ...config, buyersToShow: '' });
    assert.equal(api.getConfig().buyersToShow, 3);
    for (const value of [0, 11, 1.5, 'not a number']) {
        assert.throws(() => api.saveConfig({ ...config, buyersToShow: value }), /whole number from 1 to 10/);
    }
});

test('single-item results limit displayed buyers and expose preferred comparisons without a new request', async () => {
    const cardsDeck = makeElement();
    const status = makeElement();
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_active_only: 'false',
            tc_smart_trader_tc_preferred_trader_ids: JSON.stringify([1, 5])
        },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': status,
            'tc-st-cards-deck': cardsDeck
        }
    );
    api.selectedItems.set(42, { id: 42, name: 'Test item', sellQty: 2 });
    const traders = [1, 2, 3, 4, 5].map((id) => ({
        player_id: id,
        player_name: `Trader ${id}`,
        price: 110 - id,
        rating: { upvotes: 20, downvotes: 0, total: 20 }
    }));
    api.weav3rResults.set(42, { status: 'success', timestamp: Date.now() - 10, traders });
    for (const id of [1, 5]) {
        api.preferredPricelists.set(id, {
            status: 'success',
            timestamp: Date.now(),
            prices: new Map([[42, { price: id === 1 ? 109 : 80 }]])
        });
    }
    let requestCount = 0;
    context.GM_xmlhttpRequest = (options) => {
        requestCount += 1;
        options.onerror();
    };

    await api.runBuyerAnalysis();

    const cards = cardsDeck.children.filter((child) => child.className === 'tc-st-trade-card');
    assert.equal(cards.length, 4, 'three ranked buyers plus the outside preferred comparison are visible');
    assert.match(cardsDeck.children[0].textContent, /Top buyers/);
    assert.match(cardsDeck.children[1].textContent, /Showing 3 of 5/);
    assert.match(cards[0].children[0].children[0].children[0].textContent, /Best eligible buyer/);
    assert.ok(cards[0].children[0].children[0].children.some((child) => child.textContent === 'Preferred trader'));
    assert.ok(
        cardsDeck.children.some((child) => child.tagName === 'DETAILS' && child.children[0].textContent.includes('buyers shown above'))
    );
    assert.ok(cardsDeck.children.some((child) => child.textContent.includes('before filters')));
    assert.ok(!cardsDeck.children.some((child) => /Per-item alternatives|Optional consolidation comparison/.test(child.textContent)));
    assert.doesNotMatch(status.textContent, /consolidation|full-basket/i);
    const showMore = cardsDeck.children.find((child) => child.textContent === 'Show more (2)');
    const moreCards = cardsDeck.children[cardsDeck.children.indexOf(showMore) + 1];
    showMore.listeners.click();
    assert.equal(moreCards.children.length, 2);
    assert.match(moreCards.children[0].children[0].children[0].children[0].textContent, /Buyer 4/);
    assert.equal(showMore.hidden, true);
    assert.match(cardsDeck.children[1].textContent, /Showing 5 of 5/);
    assert.equal(requestCount, 0);
});

test('preferred comparisons remain visible when their price differs or their pricelist fails', () => {
    const { api } = createHarness();
    const item = { id: 42, name: 'Item', sellQty: 1 };
    const trader = { player_id: 1, player_name: 'Preferred', price: 100 };
    const trade = { trader, items: [{ item, unitPrice: 100 }] };
    const traderMap = { 42: { bestObservedPrice: 100 } };
    api.weav3rResults.set(42, { status: 'success', timestamp: Date.now() - 10, traders: [trader] });
    api.preferredPricelists.set(1, { status: 'success', timestamp: Date.now(), prices: new Map([[42, { price: 90 }]]) });
    const differentPriceDeck = makeElement();
    api.renderPreferredTraders([item], traderMap, [1], differentPriceDeck, [trade]);
    assert.match(differentPriceDeck.children[2].children[1].textContent, /\$90 each/);

    api.preferredPricelists.set(1, { status: 'error', error: 'HTTP 503' });
    const failedDeck = makeElement();
    api.renderPreferredTraders([item], traderMap, [1], failedDeck, [trade]);
    assert.match(failedDeck.children[2].children[1].textContent, /lookup failed: HTTP 503/);
});

test('preferred comparisons use Weav3r prices and highest loaded offer without fetching', () => {
    const { api, context } = createHarness();
    const deck = makeElement();
    const items = [
        { id: 42, name: 'Item A', sellQty: 3 },
        { id: 43, name: 'Item B', sellQty: 1 },
        { id: 44, name: 'Item C', sellQty: 1 },
        { id: 45, name: 'Item D', sellQty: 1 }
    ];
    let requestCount = 0;
    context.GM_xmlhttpRequest = () => {
        requestCount += 1;
    };
    api.weav3rResults.set(42, {
        status: 'success',
        timestamp: Date.now(),
        traders: [
            { player_id: 123, player_name: '<Trader>', price: 90 },
            { player_id: 999, player_name: 'Other', price: 100 }
        ]
    });
    api.weav3rResults.set(43, { status: 'success', traders: [], timestamp: Date.now() });
    api.weav3rResults.set(44, { status: 'error', error: 'Network error' });
    const traderMap = { 42: { bestObservedPrice: 100 } };

    api.renderPreferredTraders(items, traderMap, [123, 456], deck);

    assert.equal(requestCount, 0);
    assert.equal(deck.children.length, 4);
    const card = deck.children[2];
    assert.equal(card.children[0].children[0].textContent, '<Trader> [123]');
    assert.equal(
        card.children[0].children[1].children.find((child) => child.href).href,
        'https://www.torn.com/trade.php#step=start&userID=123&description=3x%20Item%20A%3A%20%2490%20each%20%7C%20%24270'
    );
    assert.match(card.children[1].textContent, /\$90 each; -\$10 each \(-\$30 total, -10\.0%\)/);
    assert.match(card.children[2].textContent, /No Weav3r offer found/);
    assert.match(card.children[3].textContent, /lookup failed: Network error/);
    assert.match(card.children[4].textContent, /offers not loaded/);
    assert.equal(deck.children[3].children[0].children[1].children[0].href, 'https://www.torn.com/trade.php#step=start&userID=456');
});

test('Weav3r pricelist keeps the highest positive buy price per item and skips sets', async () => {
    const { api, context } = createHarness();
    const urls = [];
    context.GM_xmlhttpRequest = (options) => {
        urls.push(options.url);
        options.onload({
            status: 200,
            responseText: JSON.stringify([
                { itemId: 200, name: 'Opium', buyPrice: 23332 },
                { itemId: 200, name: 'Opium', buyPrice: 23000 },
                { itemId: -5, name: 'Plushie set', buyPrice: 500000 },
                { itemId: 206, name: 'Xanax', buyPrice: 0 },
                { itemId: 'abc', buyPrice: 10 }
            ])
        });
    };

    const prices = await api.fetchWeav3rPricelist(2438756);

    assert.deepEqual(urls, ['https://weav3r.dev/api/pricelist/2438756']);
    assert.equal(prices.size, 1);
    assert.equal(prices.get(200).price, 23332);
});

test('Weav3r pricelist rejects invalid trader IDs and non-list responses', async () => {
    const { api, context } = createHarness();
    let requestCount = 0;
    context.GM_xmlhttpRequest = (options) => {
        requestCount += 1;
        options.onload({ status: 200, responseText: JSON.stringify({ traders: [] }) });
    };

    await assert.rejects(api.fetchWeav3rPricelist(0), /Invalid trader ID/);
    assert.equal(requestCount, 0);
    await assert.rejects(api.fetchWeav3rPricelist(123), /not a list/);
    assert.equal(requestCount, 1);
});

test('loading a preferred pricelist sends one request and stores success or error', async () => {
    const { api, context } = createHarness();
    let requestCount = 0;
    let respond = (options) => options.onload({ status: 200, responseText: JSON.stringify([{ itemId: 200, buyPrice: 100 }]) });
    context.GM_xmlhttpRequest = (options) => {
        requestCount += 1;
        respond(options);
    };
    const button = makeElement();

    await api.loadPreferredPricelist(123, button);

    assert.equal(requestCount, 1);
    assert.equal(button.disabled, false);
    assert.equal(api.preferredPricelists.get(123).status, 'success');
    assert.equal(api.preferredPricelists.get(123).prices.get(200).price, 100);

    respond = (options) => options.onload({ status: 500, responseText: '' });
    await api.loadPreferredPricelist(123, button);
    assert.equal(requestCount, 2);
    assert.equal(api.preferredPricelists.get(123).status, 'error');

    button.disabled = true;
    await api.loadPreferredPricelist(123, button);
    assert.equal(requestCount, 2);
});

test('preferred card falls back to the loaded pricelist when the item lookup omits the trader', () => {
    const { api } = createHarness();
    const items = [
        { id: 200, name: 'Opium', sellQty: 2 },
        { id: 201, name: 'Other', sellQty: 1 }
    ];
    api.weav3rResults.set(200, {
        status: 'success',
        traders: [{ player_id: 999, player_name: 'Best', price: 24000 }],
        timestamp: Date.now()
    });
    api.weav3rResults.set(201, { status: 'success', traders: [], timestamp: Date.now() });
    api.preferredPricelists.set(2438756, { status: 'success', prices: new Map([[200, { price: 23332 }]]), timestamp: Date.now() });
    const card = makeElement();

    api.fillPreferredTraderCard(card, 2438756, items, { 200: { bestObservedPrice: 24000 } });

    const actions = card.children[0].children[1].children;
    assert.equal(actions[0].textContent, 'Copy Note');
    assert.match(actions.find((child) => child.href).href, /userID=2438756/);
    assert.equal(actions[actions.length - 1].textContent, 'Reload pricelist');
    assert.match(card.children[1].textContent, /\$23,332 each \(Weav3r pricelist\); -\$668 each/);
    assert.match(card.children[2].textContent, /including the trader's pricelist/);
});

test('preferred card shows a pricelist price without a delta when no other offer is loaded', () => {
    const { api } = createHarness();
    api.preferredPricelists.set(123, { status: 'success', prices: new Map([[200, { price: 500 }]]), timestamp: Date.now() });
    const card = makeElement();

    api.fillPreferredTraderCard(card, 123, [{ id: 200, name: 'Opium', sellQty: 1 }], {});

    assert.match(card.children[1].textContent, /\$500 each \(Weav3r pricelist\); no other loaded offer to compare\./);
    assert.doesNotMatch(card.children[1].textContent, /NaN|Infinity/);
});

test('preferred comparison benchmark includes offers from the same trader on both providers', async () => {
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_te_enabled: 'true',
            tc_smart_trader_tc_te_api_key: JSON.stringify('te-key')
        },
        {
            'tc-st-btn-te-load': makeElement(),
            'tc-st-te-status': makeElement()
        }
    );
    api.weav3rResults.set(42, {
        status: 'success',
        timestamp: Date.now(),
        traders: [{ player_id: 123, player_name: 'Trader', price: 90 }]
    });
    context.GM_xmlhttpRequest = (options) =>
        options.onload({
            status: 200,
            responseText: JSON.stringify({
                status: 'success',
                data: { 42: { traders: [{ trader_id: 123, trader: 'Trader', price: 110, vote_score: 10 }] } }
            })
        });
    await api.loadTornExchangeListingsFromButton();
    const itemData = api.getItemTraders(42, { teEnabled: true, teApiKey: 'te-key' });
    assert.equal(itemData.traders.length, 2);
    assert.equal(itemData.bestObservedPrice, 110);
});

test('analysis shows preferred offers even when no traders pass the filters', async () => {
    const cardsDeck = makeElement();
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_preferred_trader_ids: JSON.stringify([123]),
            tc_smart_trader_tc_active_only: 'false'
        },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': makeElement(),
            'tc-st-cards-deck': cardsDeck
        }
    );
    api.selectedItems.set(42, { id: 42, name: 'Test item', sellQty: 2 });
    api.weav3rResults.set(42, {
        status: 'success',
        timestamp: Date.now(),
        traders: [
            {
                player_id: 123,
                player_name: 'Preferred',
                price: 90,
                rating: { upvotes: 0, downvotes: 0, total: 0 }
            }
        ]
    });
    api.preferredPricelists.set(123, { status: 'success', timestamp: Date.now(), prices: new Map() });
    let requestCount = 0;
    context.GM_xmlhttpRequest = () => {
        requestCount += 1;
    };

    await api.runBuyerAnalysis();

    assert.equal(requestCount, 0);
    const card = cardsDeck.children.find((child) => child.className === 'tc-st-trade-card');
    assert.match(card.children[1].textContent, /\$90 each; \+\$0 each/);
    assert.match(cardsDeck.children[0].textContent, /No recommendations from the loaded sources/);
});

test('analysis shows preferred links and marketplace failures when lookups are unavailable', async () => {
    const cardsDeck = makeElement();
    const { api } = createHarness(
        {
            tc_smart_trader_tc_preferred_trader_ids: JSON.stringify([123])
        },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': makeElement(),
            'tc-st-cards-deck': cardsDeck
        }
    );
    api.selectedItems.set(42, { id: 42, name: 'Test item', sellQty: 1 });

    await api.runBuyerAnalysis();

    const card = cardsDeck.children.find((child) => child.className === 'tc-st-trade-card');
    assert.match(card.children[1].textContent, /Weav3r .*lookup failed/);
    assert.match(card.children[0].children[1].children[0].href, /userID=123/);
});

test('trade note matches the Torn trade description format', () => {
    const { api } = createHarness();
    assert.equal(
        api.buildTradeNote([{ quantity: 16, name: 'Ceibo Flower', unitPrice: 30688 }]),
        '16x Ceibo Flower: $30,688 each | $491,008'
    );
    assert.equal(
        api.buildTradeNote([
            { quantity: 2, name: 'Xanax', unitPrice: 830000 },
            { quantity: 0, name: 'Skipped', unitPrice: 1 },
            { quantity: 3, name: 'Bad Price', unitPrice: NaN },
            { quantity: 1, name: 'Feathery Hotel Coupon', unitPrice: 12500000 }
        ]),
        '2x Xanax x $830,000 | 1x Feathery Hotel Coupon x $12,500,000 || $14,160,000'
    );
    assert.equal(
        api.buildTradeNote([
            { quantity: 5, name: 'Stingray Plushie', unitPrice: 5832 },
            { quantity: 18, name: 'Wolverine Plushie', unitPrice: 5441 }
        ]),
        '5x Stingray Plushie x $5,832 | 18x Wolverine Plushie x $5,441 || $127,098'
    );
});

test('multi-item trade notes fit the 155-character field and preserve the grand total', () => {
    const { api } = createHarness();
    const note = api.buildTradeNote([
        { quantity: 1, name: 'A'.repeat(200), unitPrice: 1 },
        { quantity: 1, name: 'B'.repeat(200), unitPrice: 1 }
    ]);

    assert.ok(note.length <= 155);
    assert.ok(note.endsWith(' || $2'));
    assert.ok(note.includes('... || $2'));
});

test('full baskets lead by real payout while per-item and consolidation results stay distinct and deterministic', async () => {
    const { api } = createHarness();
    const offer = (id, price, name = 'Shared name') => ({
        player_id: id,
        player_name: name,
        price,
        rating: { upvotes: 20, downvotes: 0, total: 20 },
        source: 'weav3r'
    });
    const items = [
        { id: 42, name: 'A', sellQty: 2 },
        { id: 43, name: 'B', sellQty: 3 }
    ];
    const map = {
        42: { traders: [offer(1, 100), offer(2, 90), offer(3, 90)] },
        43: { traders: [offer(1, 99), offer(2, 105), offer(3, 105)] }
    };
    const config = { activeOnly: false, minProfitPct: 90, minRatingPct: 90, minUpvotes: 10, consolidationBoost: 10 };
    const result = await api.groupTradesAsync(items, map, config);
    const reversed = await api.groupTradesAsync([...items].reverse(), map, config);
    assert.equal(result.baskets[0].trader.player_id, 1);
    assert.equal(result.baskets[0].total, 497);
    assert.equal(result.baskets[1].trader.player_id, 2, 'equal totals break ties by player ID');
    assert.equal(result.perItemTotal, 515);
    assert.equal(result.grouped[0].total, 497);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), JSON.parse(JSON.stringify(reversed)));

    const filtered = await api.groupTradesAsync(items, map, { ...config, minProfitPct: 99 });
    assert.equal(filtered.baskets.length, 0, 'full basket ranking must not bypass the item price filter');
    assert.equal(filtered.partialBaskets.length, 3);
    assert.equal(filtered.perItemTotal, 515);
});

test('source observations remain distinct and only independently eligible quotes can win', async () => {
    const { api } = createHarness();
    const good = api.normalizeTrader({ player_id: 1, player_name: 'Same', price: 90, rating: { upvotes: 20, total: 20 } }, 'weav3r');
    const higher = api.getTornExchangeTraders({ 42: { traders: [{ trader_id: 1, trader: 'Same', price: 110, vote_score: 20 }] } }, 42)[0];
    const other = { ...good, player_id: 2 };
    const missingId = { ...good, player_id: null, price: 120 };
    const traders = api.mergeTraderSources([good, other, missingId], [higher]);
    assert.equal(traders.length, 4);
    assert.equal(higher.rating.upvotes, 0, 'net score is not an upvote count');
    assert.equal(higher.reputationKnown, false);
    const config = { activeOnly: false, minProfitPct: 0, minRatingPct: 90, minUpvotes: 10, consolidationBoost: 0 };
    const result = await api.groupTradesAsync([{ id: 42, name: 'A', sellQty: 1 }], { 42: { traders } }, config);
    assert.equal(result.baskets.length, 2, 'same display name must not collapse distinct player IDs');
    assert.equal(result.perItemTotal, 90, 'higher quote cannot borrow the other source reputation');
    const unfiltered = await api.groupTradesAsync(
        [{ id: 42, name: 'A', sellQty: 1 }],
        { 42: { traders } },
        { ...config, minUpvotes: 0, minRatingPct: 0 }
    );
    assert.equal(unfiltered.perItemTotal, 110);
    assert.equal(unfiltered.baskets[0].items[0].trader.source, 'tornexchange');
    assert.match(result.statusErrors.join(' '), /vote counts/);
    assert.match(result.statusErrors.join(' '), /no valid Torn player ID/);
});

test('stored filter settings allow explicit TornExchange eligibility without weakening active filters', async () => {
    const { api } = createHarness();
    const defaults = api.getConfig();
    const trader = api.getTornExchangeTraders({ 42: { traders: [{ trader_id: 1, price: 110, vote_score: 20 }] } }, 42)[0];
    const items = [{ id: 42, name: 'A', sellQty: 1 }];
    const map = { 42: { traders: [trader] } };
    const settings = { ...defaults, minRatingPct: '0', minUpvotes: '0', activeOnly: false };

    assert.ok(defaults.minRatingPct > 0);
    assert.ok(defaults.minUpvotes > 0);
    assert.equal(defaults.activeOnly, true);
    assert.match(source, /id="rng-min-rating" min="0" max="100"/);
    api.saveConfig(settings);
    const stored = api.getConfig();
    assert.equal(stored.minRatingPct, 0);
    assert.equal((await api.groupTradesAsync(items, map, stored)).perItemTotal, 110);

    for (const filter of [{ minRatingPct: '1' }, { minUpvotes: '1' }, { activeOnly: true }]) {
        api.saveConfig({ ...settings, ...filter });
        const result = await api.groupTradesAsync(items, map, api.getConfig());
        assert.equal(result.baskets.length, 0);
    }
});

test('incomplete reputation cannot fabricate an eligible rating', async () => {
    const { api } = createHarness();
    const incomplete = api.normalizeTrader({ player_id: 1, price: 110, rating: { upvotes: 20 } }, 'weav3r');
    const invalidTotal = api.normalizeTrader({ player_id: 2, price: 105, rating: { upvotes: 20, total: 0 } }, 'weav3r');
    const complete = api.normalizeTrader({ player_id: 3, price: 100, rating: { upvotes: 20, total: 20 } }, 'weav3r');
    const config = { activeOnly: false, minProfitPct: 0, minRatingPct: 90, minUpvotes: 10, consolidationBoost: 0 };
    const result = await api.groupTradesAsync(
        [{ id: 42, name: 'A', sellQty: 1 }],
        { 42: { traders: [incomplete, invalidTotal, complete] } },
        config
    );

    assert.equal(incomplete.reputationKnown, false);
    assert.equal(invalidTotal.reputationKnown, false);
    assert.equal(result.baskets.length, 1);
    assert.equal(result.baskets[0].trader.player_id, 3);
    assert.match(result.statusErrors.join(' '), /vote counts/);
});

test('item results preserve provider metadata and distinguish truncation from an empty success', async () => {
    const { api, context } = createHarness();
    context.GM_xmlhttpRequest = (options) =>
        options.onload({
            status: 200,
            responseText: JSON.stringify({
                item_id: 42,
                total_count: 7,
                generated_at: Math.floor(Date.now() / 1000),
                traders: [{ player_id: 123, price: 100, sponsored: 1, pricelist_updated: 1700000000 }]
            })
        });
    await api.loadWeav3rForItem(42, 'A', makeElement(), makeElement());
    const data = api.getItemTraders(42, {});
    assert.equal(data.traders[0].sponsored, true);
    assert.equal(data.traders[0].pricelist_updated, 1700000000);
    assert.equal(api.weav3rResults.get(42).totalCount, 7);
    assert.match(data.errors.join(' '), /truncated/);
    api.weav3rResults.set(43, { status: 'success', timestamp: Date.now(), traders: [], totalCount: 0 });
    assert.equal(api.getItemTraders(43, {}).errors.length, 0);
    assert.match(api.getItemTraders(43, {}).notes.join(' '), /returned no offers/);
    context.GM_xmlhttpRequest = (options) => options.onload({ status: 200, responseText: '{"item_id":99,"traders":[]}' });
    await assert.rejects(api.fetchWeav3rTraders(42), /different item/);
});

test('five-minute freshness excludes expired and failed-refresh data but retains visible estimates', async () => {
    const { api, context } = createHarness();
    const now = 1700000000000;
    context.Date = { now: () => now };
    const success = {
        status: 'success',
        traders: [{ player_id: 1, player_name: 'A', price: 100 }],
        timestamp: now - 299999,
        totalCount: 1
    };
    api.weav3rResults.set(42, success);
    assert.equal(api.getItemTraders(42, {}).traders.length, 1);
    api.weav3rResults.set(42, { ...success, timestamp: now - 300000 });
    assert.equal(api.getItemTraders(42, {}).traders.length, 0);
    assert.equal(api.getItemTraders(42, {}).staleOffers.length, 1);
    assert.equal(api.isFreshMarketplaceResult({ ...success, timestamp: now + 1 }), false);
    assert.equal(api.isFreshMarketplaceResult({ ...success, generatedAt: (now - 360000) / 1000 }), true);
    assert.equal(api.isUsableMarketplaceResult({ ...success, generatedAt: (now - 360000) / 1000 }), true);
    assert.equal(api.isUsableMarketplaceResult({ ...success, generatedAt: (now - 1860000) / 1000 }), false);
    api.weav3rResults.set(42, success);
    context.GM_xmlhttpRequest = (options) => options.onload({ status: 503, responseText: '' });
    await api.loadWeav3rForItem(42, 'A', makeElement(), makeElement());
    const data = api.getItemTraders(42, {});
    assert.equal(data.traders.length, 0);
    assert.equal(data.staleOffers[0].price, 100);
    assert.equal(api.weav3rResults.get(42).status, 'error');
    assert.match(data.errors.join(' '), /HTTP 503/);
});

test('pricelists retain bulk fields without calculating bulk payouts or trading stale estimates', async () => {
    const { api, context } = createHarness();
    context.GM_xmlhttpRequest = (options) =>
        options.onload({
            status: 200,
            responseText: JSON.stringify([{ itemId: 42, buyPrice: 100, bulkThreshold: 5, bulkBuyPrice: 125 }])
        });
    await api.loadPreferredPricelist(1, makeElement());
    assert.equal(api.preferredPricelists.get(1).prices.get(42).bulkBuyPrice, 125);
    const items = [{ id: 42, name: 'A', sellQty: 5 }];
    const card = makeElement();
    api.fillPreferredTraderCard(card, 1, items, {});
    assert.match(card.children[1].textContent, /\$100 each/);
    assert.match(card.children[1].textContent, /Bulk pricing available/);
    assert.doesNotMatch(card.children[1].textContent, /\$125 each/);
    const previous = api.preferredPricelists.get(1);
    api.preferredPricelists.set(1, { ...previous, timestamp: Date.now() - 300000 });
    api.fillPreferredTraderCard(card, 1, items, {});
    assert.match(card.children[1].textContent, /Stale estimate/);
    assert.equal(
        card.children[0].children[1].children.some((child) => child.textContent === 'Copy Note'),
        false
    );
});

test('an expired empty preferred pricelist is not presented as a fresh no-offer result', () => {
    const { api } = createHarness();
    api.preferredPricelists.set(1, { status: 'success', timestamp: Date.now() - 300000, prices: new Map() });
    const card = makeElement();
    api.fillPreferredTraderCard(card, 1, [{ id: 42, name: 'A', sellQty: 1 }], {});
    assert.match(card.children[1].textContent, /pricelist has expired/);
    assert.doesNotMatch(card.children[1].textContent, /No Weav3r offer found/);
});

test('full-basket eligibility checks all candidate IDs once, within the existing status concurrency', async () => {
    const { api, context } = createHarness();
    const ids = [];
    context.GM_xmlhttpRequest = (options) => {
        ids.push(Number(new URL(options.url).pathname.split('/').pop()));
        queueMicrotask(() => options.onload({ status: 200, responseText: '{"status":{"state":"Okay"}}' }));
        return { abort() {} };
    };
    const quote = (id, price) => ({
        player_id: id,
        player_name: `Trader ${id}`,
        price,
        last_action: Math.floor(Date.now() / 1000),
        rating: { upvotes: 20, downvotes: 0, total: 20 },
        source: 'weav3r'
    });
    const result = await api.groupTradesAsync(
        [
            { id: 1, name: 'A', sellQty: 1 },
            { id: 2, name: 'B', sellQty: 1 }
        ],
        { 1: { traders: [quote(1, 100), quote(1, 95), quote(2, 90)] }, 2: { traders: [quote(2, 100), quote(1, 90)] } },
        { activeOnly: true, apiKey: '1234567890abcdef', minProfitPct: 0, minRatingPct: 0, minUpvotes: 0, consolidationBoost: 0 }
    );
    assert.deepEqual(ids, [1, 2]);
    assert.equal(result.baskets.length, 2);
});

test('preferred comparisons choose newer fresh pricelists without borrowing stale prices for trade notes', () => {
    const { api, context } = createHarness();
    const now = 1700000000000;
    context.Date = { now: () => now };
    api.weav3rResults.set(42, {
        status: 'success',
        timestamp: now - 1000,
        traders: [{ player_id: 1, player_name: 'Buyer', price: 90 }]
    });
    api.preferredPricelists.set(1, {
        status: 'success',
        timestamp: now,
        prices: new Map([[42, { price: 110 }]])
    });
    const card = makeElement();
    const items = [{ id: 42, name: 'A', sellQty: 2 }];
    api.fillPreferredTraderCard(card, 1, items, {});
    assert.match(card.children[1].textContent, /\$110 each \(Weav3r pricelist\)/);
    api.preferredPricelists.set(1, {
        status: 'error',
        error: 'HTTP 503',
        previous: api.preferredPricelists.get(1)
    });
    api.fillPreferredTraderCard(card, 1, items, {});
    assert.match(card.children[1].textContent, /HTTP 503/);
    assert.match(card.children[2].textContent, /\$90 each/);
    assert.doesNotMatch(card.children[2].textContent, /Stale estimate/);
});

test('TornExchange refresh failures retain only stale observations and do not masquerade as an empty success', async () => {
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_te_enabled: 'true',
            tc_smart_trader_tc_te_api_key: JSON.stringify('te-key')
        },
        {
            'tc-st-btn-te-load': makeElement(),
            'tc-st-te-status': makeElement()
        }
    );
    context.GM_xmlhttpRequest = (options) =>
        options.onload({
            status: 200,
            responseText: JSON.stringify({
                status: 'success',
                data: { 42: { traders: [{ trader_id: 1, trader: 'Buyer', price: 100, vote_score: 10 }] } }
            })
        });
    await api.loadTornExchangeListingsFromButton();
    context.GM_xmlhttpRequest = (options) => options.onload({ status: 429, responseText: '' });
    await api.loadTornExchangeListingsFromButton();
    const data = api.getItemTraders(42, api.getConfig());
    assert.equal(data.traders.length, 0);
    assert.equal(data.staleOffers.length, 1);
    assert.match(data.errors.join(' '), /HTTP 429/);
});

test('analysis renders basket rankings and stale evidence after a failed automatic refresh', async () => {
    const deck = makeElement();
    const { api, context } = createHarness(
        {
            tc_smart_trader_tc_active_only: 'false'
        },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': makeElement(),
            'tc-st-cards-deck': deck
        }
    );
    const now = Date.now();
    const quote = { player_id: 1, player_name: 'Buyer', price: 100, rating: { upvotes: 20, downvotes: 0, total: 20 }, source: 'weav3r' };
    api.selectedItems.set(42, { id: 42, name: 'A', sellQty: 1 });
    api.weav3rResults.set(42, { status: 'success', timestamp: now, traders: [quote], totalCount: 1 });
    let requestCount = 0;
    context.GM_xmlhttpRequest = (options) => {
        requestCount += 1;
        options.onload({ status: 503, responseText: '' });
    };
    await api.runBuyerAnalysis();
    assert.equal(deck.children[0].textContent, 'Top buyers');
    assert.equal(deck.children.filter((child) => child.className === 'tc-st-trade-card').length, 1);
    api.weav3rResults.set(42, { status: 'success', timestamp: now - 300000, traders: [quote], totalCount: 1 });
    await api.runBuyerAnalysis();
    const details = deck.children.find((child) => child.tagName === 'DETAILS');
    assert.ok(details.children.some((child) => child.textContent.includes('Stale/failed-refresh estimates')));
    assert.equal(
        deck.children.some((child) => child.className === 'tc-st-trade-card'),
        false
    );
    assert.equal(requestCount, 1);
});

test('multi-item results retain basket, per-item and consolidation comparisons with a limited initial list', async () => {
    const deck = makeElement();
    const { api } = createHarness(
        { tc_smart_trader_tc_active_only: 'false', tc_smart_trader_tc_buyers_to_show: '1' },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': makeElement(),
            'tc-st-cards-deck': deck
        }
    );
    const traders = [1, 2].map((id) => ({
        player_id: id,
        player_name: `Trader ${id}`,
        price: 100 - id,
        rating: { upvotes: 20, downvotes: 0, total: 20 }
    }));
    for (const id of [42, 43]) {
        api.selectedItems.set(id, { id, name: `Item ${id}`, sellQty: 1 });
        api.weav3rResults.set(id, { status: 'success', timestamp: Date.now(), traders });
    }

    await api.runBuyerAnalysis();

    assert.equal(deck.children[0].textContent, 'Full-basket buyers');
    assert.match(deck.children[1].textContent, /Showing 1 of 2/);
    const otherOptions = getOtherOptions(deck);
    assert.ok(otherOptions.children.some((child) => child.textContent.startsWith('Per-item alternatives')));
    assert.ok(otherOptions.children.some((child) => child.textContent === 'Optional consolidation comparison'));
    assert.ok([...deck.children, ...otherOptions.children].some((child) => child.textContent === 'Show more (1)'));
});

test('displayed recommendations expire without making marketplace requests', async () => {
    const deck = makeElement();
    const status = makeElement();
    const { api, context } = createHarness(
        { tc_smart_trader_tc_active_only: 'false' },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': status,
            'tc-st-cards-deck': deck
        }
    );
    let now = 1700000000000;
    context.Date = { now: () => now };
    api.selectedItems.set(42, { id: 42, name: 'A', sellQty: 1 });
    api.weav3rResults.set(42, {
        status: 'success',
        timestamp: now - 299000,
        totalCount: 1,
        traders: [{ player_id: 1, price: 100, rating: { upvotes: 20, downvotes: 0, total: 20 }, source: 'weav3r' }]
    });
    let requests = 0;
    context.GM_xmlhttpRequest = () => {
        requests += 1;
    };
    await api.runBuyerAnalysis();
    const timer = [...context.timers.values()][0];
    assert.equal(timer.delay, 1000);
    now += 1000;
    timer.callback();
    assert.match(deck.children[0].textContent, /Loaded data expired/);
    assert.match(status.textContent, /No request was made; Find Best Buyers refreshes stale data after you click/);
    assert.equal(requests, 0);
});

test('failed marketplace refresh removes displayed trade cards and leaves only stale estimates', async () => {
    for (const provider of ['weav3r', 'tornexchange']) {
        const deck = makeElement();
        const { api, context } = createHarness(
            {
                tc_smart_trader_tc_active_only: 'false',
                tc_smart_trader_tc_min_r_pct: '0',
                tc_smart_trader_tc_min_up: '0',
                tc_smart_trader_tc_te_enabled: provider === 'tornexchange' ? 'true' : 'false',
                tc_smart_trader_tc_te_api_key: JSON.stringify('te-key')
            },
            {
                'tc-st-btn-run': makeElement(),
                'tc-st-results-container': makeElement(),
                'tc-st-results-status': makeElement(),
                'tc-st-cards-deck': deck,
                'tc-st-btn-te-load': makeElement(),
                'tc-st-te-status': makeElement()
            }
        );
        api.selectedItems.set(42, { id: 42, name: 'A', sellQty: 1 });
        const button = makeElement();
        const status = makeElement();
        const load = () =>
            provider === 'weav3r' ? api.loadWeav3rForItem(42, 'A', button, status) : api.loadTornExchangeListingsFromButton();
        context.GM_xmlhttpRequest = (options) =>
            options.onload({
                status: 200,
                responseText: JSON.stringify(
                    provider === 'weav3r'
                        ? { traders: [{ player_id: 1, price: 100 }] }
                        : { status: 'success', data: { 42: { traders: [{ trader_id: 1, price: 100, vote_score: 10 }] } } }
                )
            });
        await load();
        await api.runBuyerAnalysis();
        assert.ok(
            deck.children.some((child) => child.className === 'tc-st-trade-card'),
            provider
        );

        context.GM_xmlhttpRequest = (options) => options.onload({ status: 503, responseText: '' });
        await load();
        assert.equal(
            deck.children.some((child) => child.className === 'tc-st-trade-card'),
            false,
            provider
        );
        await api.runBuyerAnalysis();
        assert.ok(
            deck.children
                .find((child) => child.tagName === 'DETAILS')
                .children.some((child) => child.textContent.includes('Stale/failed-refresh estimates')),
            provider
        );
        assert.equal(
            deck.children.some((child) => child.className === 'tc-st-trade-card'),
            false,
            provider
        );
    }
});

test('a pending refresh clears old cards and blocks analysis until it finishes', async () => {
    const deck = makeElement();
    const { api, context } = createHarness(
        { tc_smart_trader_tc_active_only: 'false' },
        {
            'tc-st-btn-run': makeElement(),
            'tc-st-results-container': makeElement(),
            'tc-st-results-status': makeElement(),
            'tc-st-cards-deck': deck
        }
    );
    api.selectedItems.set(42, { id: 42, name: 'A', sellQty: 1 });
    api.weav3rResults.set(42, {
        status: 'success',
        timestamp: Date.now(),
        traders: [{ player_id: 1, price: 100, rating: { upvotes: 20, downvotes: 0, total: 20 }, source: 'weav3r' }]
    });
    let request;
    context.GM_xmlhttpRequest = (options) => {
        request = options;
    };
    await api.runBuyerAnalysis();
    assert.ok(deck.children.some((child) => child.className === 'tc-st-trade-card'));

    const refresh = api.loadWeav3rForItem(42, 'A', makeElement(), makeElement());
    assert.equal(
        deck.children.some((child) => child.className === 'tc-st-trade-card'),
        false
    );
    await api.runBuyerAnalysis();
    assert.equal(
        deck.children.some((child) => child.className === 'tc-st-trade-card'),
        false
    );
    request.onload({ status: 503, responseText: '' });
    await refresh;
    assert.equal(
        deck.children.some((child) => child.className === 'tc-st-trade-card'),
        false
    );
});

test('pending trade note is single-use and limited to the matching trader and lifetime', () => {
    const key = 'tc_smart_trader_pendingTradeNote';
    const createdAt = 1_000_000;
    const pending = JSON.stringify({ traderId: '123', note: '1x Xanax: $1 each | $1', createdAt });

    const mismatch = createHarness({ [key]: pending });
    assert.equal(mismatch.api.takePendingTradeNote(456, createdAt + 1000), '');

    const expired = createHarness({ [key]: pending });
    assert.equal(expired.api.takePendingTradeNote(123, createdAt + 11 * 60 * 1000), '');

    const valid = createHarness({ [key]: pending });
    assert.equal(valid.api.takePendingTradeNote(123, createdAt + 1000), '1x Xanax: $1 each | $1');
    assert.equal(valid.api.takePendingTradeNote(123, createdAt + 2000), '', 'note is cleared after use');
});

test('trade start target reads the trader only from the start step', () => {
    const { api } = createHarness();
    assert.equal(api.getTradeStartTarget({ hash: '#step=start&userID=2087524', search: '' }), 2087524);
    assert.equal(api.getTradeStartTarget({ hash: '', search: '?step=start&userID=12' }), 12);
    assert.equal(api.getTradeStartTarget({ hash: '#step=view&ID=99', search: '' }), null);
    assert.equal(api.getTradeStartTarget({ hash: '#step=start&userID=abc', search: '' }), null);
});

test('start trade links carry independent notes into new tabs without shared storage', () => {
    const sourceTab = createHarness();
    const firstNote = '2x A & B #1: $10 each | $20';
    const firstLink = sourceTab.api.createTradeLink(123, firstNote);
    const secondLink = sourceTab.api.createTradeLink(456, '1x Other: $5 each | $5');
    const firstLocation = new URL(firstLink.href);
    const secondLocation = new URL(secondLink.href);
    assert.equal(firstLocation.search, '');
    assert.equal(new URLSearchParams(firstLocation.hash.slice(1)).get('description'), firstNote);
    assert.equal(new URLSearchParams(secondLocation.hash.slice(1)).get('description'), '1x Other: $5 each | $5');
    assert.equal(firstLink.target, '_blank');

    const destinationTab = createHarness();
    const input = new destinationTab.context.HTMLTextAreaElement();
    destinationTab.context.location = firstLocation;
    destinationTab.context.document.querySelector = (selector) => (selector === '.init-trade .inputs textarea' ? input : null);
    destinationTab.api.initTradePagePrefill();

    assert.equal(input.value, firstNote);
    assert.deepEqual(
        input.events.map((event) => event.type),
        ['input', 'change', 'keyup']
    );
});

test('trade prefill waits for the description field and leaves user-entered text intact', () => {
    for (const existingText of ['', 'My note']) {
        const { api, context } = createHarness();
        const input = new context.HTMLTextAreaElement();
        let available = false;
        let observer;
        context.location = new URL('https://www.torn.com/trade.php#step=start&userID=123&description=Prepared+note');
        context.document.body = {};
        context.document.querySelector = () => (available ? input : null);
        context.MutationObserver = class {
            constructor(callback) {
                this.callback = callback;
                observer = this;
            }
            observe() {}
            disconnect() {
                this.disconnected = true;
            }
        };

        api.initTradePagePrefill();
        assert.equal(input.value, '');
        input.value = existingText;
        available = true;
        observer.callback();
        assert.equal(input.value, existingText || 'Prepared note');
        assert.equal(input.events.length, existingText ? 0 : 3);
        assert.equal(observer.disconnected, true);
        assert.equal(context.timers.size, 0);
    }
});

test('trade prefill supports a pending note saved by an earlier version', () => {
    const key = 'tc_smart_trader_pendingTradeNote';
    const pending = JSON.stringify({ traderId: '123', note: 'Previously saved note', createdAt: Date.now() });
    const { api, context } = createHarness({ [key]: pending });
    const input = new context.HTMLTextAreaElement();
    context.location = new URL('https://www.torn.com/trade.php#step=start&userID=123');
    context.document.querySelector = () => input;

    api.initTradePagePrefill();

    assert.equal(input.value, 'Previously saved note');
    assert.equal(api.takePendingTradeNote(123), '');
});

test('trade description fill sets an empty field and raises the events Torn listens for', () => {
    const { api, context } = createHarness();
    const input = new context.HTMLTextAreaElement();

    assert.equal(api.fillTradeDescription(input, '1x Xanax: $1 each | $1'), true);
    assert.equal(input.value, '1x Xanax: $1 each | $1');
    assert.deepEqual(
        input.events.map((event) => [event.type, event.bubbles]),
        [
            ['input', true],
            ['change', true],
            ['keyup', true]
        ]
    );
});

test('trade description fill keeps user text and respects the field length limit', () => {
    const { api, context } = createHarness();
    const typed = new context.HTMLTextAreaElement();
    typed.value = 'my own note';
    assert.equal(api.fillTradeDescription(typed, 'replacement'), false);
    assert.equal(typed.value, 'my own note');
    assert.equal(typed.events.length, 0);

    const limited = new context.HTMLTextAreaElement('TEXTAREA', 5);
    assert.equal(api.fillTradeDescription(limited, '16x Ceibo Flower'), true);
    assert.equal(limited.value, '16x C');
});

test('trade description fill replaces a previous script note but preserves later user edits', () => {
    const { api, context } = createHarness();
    const input = new context.HTMLTextAreaElement();

    assert.equal(api.fillTradeDescription(input, '2x First Item || $20'), true);
    assert.equal(api.fillTradeDescription(input, '1x Second Item || $10'), true);
    assert.equal(input.value, '1x Second Item || $10');

    input.value = 'My manually entered note';
    assert.equal(api.fillTradeDescription(input, '3x Third Item || $30'), false);
    assert.equal(input.value, 'My manually entered note');
});

test('trade prefill updates a script-filled field across successive trades in the same page', () => {
    const { api, context } = createHarness();
    const input = new context.HTMLTextAreaElement();
    context.document.querySelector = () => input;

    context.location = new URL(
        'https://www.torn.com/trade.php#step=start&userID=123&description=2x%20First%20Item%20x%20%2410%20%7C%7C%20%2420'
    );
    api.initTradePagePrefill();
    assert.equal(input.value, '2x First Item x $10 || $20');

    context.location = new URL(
        'https://www.torn.com/trade.php#step=start&userID=123&description=1x%20Second%20Item%20x%20%245%20%7C%7C%20%245'
    );
    api.initTradePagePrefill();
    assert.equal(input.value, '1x Second Item x $5 || $5');
});

test('trade description input lookup uses only the start-trade form selectors', () => {
    const { api } = createHarness();
    const textarea = { id: 'description' };
    const queried = [];
    const root = {
        querySelector(selector) {
            queried.push(selector);
            return selector === '.init-trade textarea' ? textarea : null;
        }
    };

    assert.equal(api.findTradeDescriptionInput(root), textarea);
    assert.deepEqual(queried, ['.init-trade .inputs textarea', '.init-trade textarea']);
});

test('copy note button writes the trade description to the clipboard', async () => {
    const { api, context } = createHarness();
    const button = api.createCopyNoteButton('2x Xanax: $1 each | $2');

    assert.equal(button.textContent, 'Copy Note');
    await button.listeners.click();
    assert.deepEqual(context.clipboardWrites, ['2x Xanax: $1 each | $2']);
    assert.equal(button.textContent, 'Copied');
});
