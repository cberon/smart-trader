'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const sourcePath = path.join(__dirname, '..', 'src', 'smart-trader.user.js');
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
        getRowItemName,
        renderPreferredTraders,
        runBuyerAnalysis,
        buildTradeNote,
        takePendingTradeNote,
        getTradeStartTarget,
        findTradeDescriptionInput,
        fillTradeDescription,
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

function createHarness(storageEntries = {}, elements = {}) {
    const storage = new Map(Object.entries(storageEntries));
    const clipboardWrites = [];
    const document = {
        readyState: 'loading',
        addEventListener() {},
        createElement() {
            return {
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

    const context = {
        console: {
            error() {},
            warn() {},
            log() {}
        },
        document,
        localStorage: {
            getItem(key) {
                return storage.get(key) ?? null;
            },
            setItem(key, value) {
                storage.set(key, value);
            }
        },
        URL,
        URLSearchParams,
        Event: FakeEvent,
        KeyboardEvent: FakeEvent,
        HTMLInputElement: FakeTextControl,
        HTMLTextAreaElement: FakeTextControl,
        navigator: { clipboard: { writeText: async (text) => clipboardWrites.push(text) } },
        clipboardWrites,
        window
    };
    const instrumentedSource = source.replace(hookMarker, `${testHook}${hookMarker}`);
    vm.runInNewContext(instrumentedSource, context, { filename: sourcePath });

    return { api: context.__smartTraderTestApi, context };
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

    const traders = await api.fetchWeav3rTraders(42);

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
    assert.match(analysisStatus.textContent, /1 trade\(s\) recommended.*\$300/);
    const card = cardsDeck.children[0];
    assert.equal(
        card.children[0].children[1].children.find((child) => child.href).href,
        'https://www.torn.com/trade.php#step=start&userID=123'
    );
    assert.equal(card.children[2].textContent, 'Trade subtotal: $300');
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

test('buyer analysis does not fetch marketplace data when none has been loaded', async () => {
    const runButton = makeElement();
    const resultsBox = makeElement();
    const status = makeElement();
    const cardsDeck = makeElement();
    const { api, context } = createHarness(
        {},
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
    api.selectedItems.set(42, { id: 42, name: 'Test item', sellQty: 1 });

    await api.runBuyerAnalysis();

    assert.equal(requestCount, 0);
    assert.match(status.textContent, /offers have not been loaded/);
    assert.match(cardsDeck.children[0].textContent, /No marketplace listings are loaded/);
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
        traders: [
            { player_id: 123, player_name: '<Trader>', price: 90 },
            { player_id: 999, player_name: 'Other', price: 100 }
        ]
    });
    api.weav3rResults.set(43, { status: 'success', traders: [] });
    api.weav3rResults.set(44, { status: 'error', error: 'Network error' });
    const traderMap = { 42: { bestObservedPrice: 100 } };

    api.renderPreferredTraders(items, traderMap, [123, 456], deck);

    assert.equal(requestCount, 0);
    assert.equal(deck.children.length, 4);
    const card = deck.children[2];
    assert.equal(card.children[0].children[0].textContent, '<Trader> [123]');
    assert.equal(
        card.children[0].children[1].children.find((child) => child.href).href,
        'https://www.torn.com/trade.php#step=start&userID=123'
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
    assert.equal(prices.get(200), 23332);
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
    assert.equal(api.preferredPricelists.get(123).prices.get(200), 100);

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
    api.weav3rResults.set(200, { status: 'success', traders: [{ player_id: 999, player_name: 'Best', price: 24000 }] });
    api.weav3rResults.set(201, { status: 'success', traders: [] });
    api.preferredPricelists.set(2438756, { status: 'success', prices: new Map([[200, 23332]]), timestamp: 1 });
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
    api.preferredPricelists.set(123, { status: 'success', prices: new Map([[200, 500]]), timestamp: 1 });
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
    assert.equal(itemData.traders.length, 1);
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
        traders: [
            {
                player_id: 123,
                player_name: 'Preferred',
                price: 90,
                rating: { upvotes: 0, downvotes: 0, total: 0 }
            }
        ]
    });
    let requestCount = 0;
    context.GM_xmlhttpRequest = () => {
        requestCount += 1;
    };

    await api.runBuyerAnalysis();

    assert.equal(requestCount, 0);
    const card = cardsDeck.children.find((child) => child.className === 'tc-st-trade-card');
    assert.match(card.children[1].textContent, /\$90 each; \+\$0 each/);
    assert.match(cardsDeck.children[0].textContent, /No buyers matched/);
});

test('analysis shows preferred links and missing-data status when no listings are loaded', async () => {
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

    assert.match(cardsDeck.children[3].children[1].textContent, /Weav3r offers not loaded/);
    assert.match(cardsDeck.children[3].children[0].children[1].children[0].href, /userID=123/);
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
        '2x Xanax: $830,000 each | $1,660,000; 1x Feathery Hotel Coupon: $12,500,000 each | $12,500,000'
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
