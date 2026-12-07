'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const sourcePath = path.join(__dirname, '..', 'src', 'script.js');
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
        runBuyerAnalysis,
        selectedItems,
        weav3rResults
    };
`;

assert.ok(source.includes(hookMarker), 'userscript initialization marker should exist');

function createHarness(storageEntries = {}, elements = {}) {
    const storage = new Map(Object.entries(storageEntries));
    const document = {
        readyState: 'loading',
        addEventListener() {},
        createElement() {
            return {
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

    await assert.rejects(
        api.httpGet(`https://example.test/data?key=${secret}`, 'Provider'),
        (error) => {
            assert.match(error.message, /HTTP 500/);
            assert.equal(error.message.includes(secret), false);
            return true;
        }
    );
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

test('TornExchange bulk loading is a separate single-request action', async () => {
    const button = makeElement();
    const status = makeElement();
    const { api, context } = createHarness({
        tc_smart_trader_tc_te_enabled: 'true',
        tc_smart_trader_tc_te_api_key: JSON.stringify('te-secret')
    }, {
        'tc-st-btn-te-load': button,
        'tc-st-te-status': status
    });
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
    const { api, context } = createHarness({}, {
        'tc-st-btn-run': runButton,
        'tc-st-results-container': resultsBox,
        'tc-st-results-status': status,
        'tc-st-cards-deck': cardsDeck
    });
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
