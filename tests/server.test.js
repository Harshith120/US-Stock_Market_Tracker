const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const axios = require("axios");
const app = require("../src/server");

let server;
let baseUrl;
const originalAxiosGet = axios.get;

before(async () => {
    await new Promise((resolve, reject) => {
        server = app.listen(0, resolve);
        server.once("error", reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
    });
    axios.get = originalAxiosGet;
});

async function withAxiosGet(mock, run) {
    axios.get = mock;
    try {
        await run();
    } finally {
        axios.get = originalAxiosGet;
    }
}

test("resolves a company and returns its stock quote", async () => {
    await withAxiosGet(async (url, options) => {
        if (url.endsWith("/finance/search")) {
            assert.equal(options.params.q, "Apple");
            return { data: { quotes: [{ symbol: "AAPL" }] } };
        }

        assert.match(url, /\/chart\/AAPL$/);
        return {
            data: {
                chart: {
                    result: [{
                        meta: {
                            symbol: "AAPL",
                            longName: "Apple Inc.",
                            currency: "USD",
                            regularMarketPrice: 185,
                            chartPreviousClose: 180,
                            fulldayChange: 5,
                            fulldayChangePercent: 2.78,
                            regularMarketDayHigh: 187,
                            regularMarketDayLow: 180,
                            regularMarketVolume: 1234,
                            currentTradingPeriod: {
                                regular: { start: 0, end: 4102444800 },
                            },
                        },
                        indicators: {
                            quote: [{ open: [181] }],
                        },
                    }],
                },
            },
        };
    }, async () => {
        const symbolResponse = await fetch(`${baseUrl}/api/getStockSymbol/Apple`);
        assert.equal(symbolResponse.status, 200);
        assert.deepEqual(await symbolResponse.json(), { symbol: "AAPL" });

        const stockResponse = await fetch(`${baseUrl}/api/getStockData/AAPL`);
        assert.equal(stockResponse.status, 200);
        assert.deepEqual(await stockResponse.json(), {
            symbol: "AAPL",
            name: "Apple Inc.",
            price: 185,
            currency: "USD",
            change: 5,
            percentChange: 2.78,
            high: 187,
            low: 180,
            open: 181,
            volume: 1234,
            marketState: "REGULAR",
        });
    });
});

test("returns 404 when no stock quote is found", async () => {
    await withAxiosGet(async () => ({
        data: { chart: { result: null, error: { code: "Not Found" } } },
    }), async () => {
        const response = await fetch(`${baseUrl}/api/getStockData/INVALID`);
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), { error: "Stock symbol not found" });
    });
});

function chartResult(symbol, price, extra = {}) {
    return {
        meta: {
            symbol,
            shortName: `${symbol} Inc.`,
            currency: "USD",
            regularMarketPrice: price,
            chartPreviousClose: 100,
            ...extra.meta,
        },
        timestamp: extra.timestamp,
        indicators: { quote: [extra.quote || {}] },
    };
}

test("returns chart history and skips points without a close", async () => {
    app.clearCache();
    await withAxiosGet(async (url, options) => {
        assert.match(url, /\/chart\/MSFT$/);
        assert.deepEqual(options.params, { range: "1mo", interval: "1d" });
        return {
            data: {
                chart: {
                    result: [chartResult("MSFT", 110, {
                        timestamp: [1, 2, 3],
                        quote: { close: [100, null, 110], volume: [5, 6, 7] },
                    })],
                },
            },
        };
    }, async () => {
        const response = await fetch(`${baseUrl}/api/getChart/msft?range=1mo`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            symbol: "MSFT",
            range: "1mo",
            currency: "USD",
            previousClose: 100,
            points: [{ t: 1, c: 100, v: 5 }, { t: 3, c: 110, v: 7 }],
        });
    });
});

test("rejects unsupported chart ranges and malformed symbols", async () => {
    const badRange = await fetch(`${baseUrl}/api/getChart/AAPL?range=10y`);
    assert.equal(badRange.status, 400);

    const prototypeRange = await fetch(`${baseUrl}/api/getChart/AAPL?range=constructor`);
    assert.equal(prototypeRange.status, 400);

    const badSymbol = await fetch(`${baseUrl}/api/getChart/${encodeURIComponent("BAD SYMBOL")}`);
    assert.equal(badSymbol.status, 400);
});

test("returns lightweight batch quotes and reports symbols that failed", async () => {
    app.clearCache();
    await withAxiosGet(async (url) => {
        if (url.endsWith("/chart/NVDA")) return { data: { chart: { result: [chartResult("NVDA", 110)] } } };
        if (url.endsWith("/chart/NOPE")) return { data: { chart: { result: null } } };
        throw new Error("network down");
    }, async () => {
        const response = await fetch(`${baseUrl}/api/quotes?symbols=nvda,NOPE,BROKEN,NVDA`);
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.deepEqual(body.failed, ["NOPE", "BROKEN"]);
        assert.deepEqual(body.quotes, [{
            symbol: "NVDA",
            name: "NVDA Inc.",
            price: 110,
            currency: "USD",
            change: 10,
            percentChange: 10,
            marketState: "CLOSED",
        }]);
    });
});

test("validates batch quote symbols", async () => {
    assert.equal((await fetch(`${baseUrl}/api/quotes`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/quotes?symbols=${encodeURIComponent("A B")}`)).status, 400);
    const tooMany = Array.from({ length: 26 }, (_, index) => `S${index}`).join(",");
    assert.equal((await fetch(`${baseUrl}/api/quotes?symbols=${tooMany}`)).status, 400);
});

test("returns autocomplete suggestions for tradable securities only", async () => {
    app.clearCache();
    await withAxiosGet(async (url, options) => {
        assert.equal(options.params.q, "tesla");
        return {
            data: {
                quotes: [
                    { symbol: "TSLA", shortname: "Tesla, Inc.", exchDisp: "NASDAQ", quoteType: "EQUITY" },
                    { symbol: "TSLA-OPT", shortname: "Option", quoteType: "OPTION" },
                    { shortname: "No symbol", quoteType: "EQUITY" },
                ],
            },
        };
    }, async () => {
        const response = await fetch(`${baseUrl}/api/search?q=tesla`);
        assert.deepEqual(await response.json(), {
            results: [{ symbol: "TSLA", name: "Tesla, Inc.", exchange: "NASDAQ", type: "EQUITY" }],
        });
    });
});

test("serves only the frontend files", async () => {
    assert.equal((await fetch(`${baseUrl}/`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/js/features.js`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/css/features.css`)).status, 200);
    assert.equal((await fetch(`${baseUrl}/src/server.js`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/server.js`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/package.json`)).status, 404);
});

test("returns 503 when Yahoo Finance rate-limits a quote request", async () => {
    await withAxiosGet(async () => {
        const error = new Error("Too Many Requests");
        error.response = { status: 429 };
        throw error;
    }, async () => {
        const response = await fetch(`${baseUrl}/api/getStockData/AAPL`);
        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), {
            error: "Yahoo Finance is temporarily rate-limiting requests. Please try again later.",
        });
    });
});
