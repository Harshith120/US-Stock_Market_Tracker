const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

test("uses same-origin API requests and keeps the quote panel retryable after errors", async () => {
    const elements = new Map();
    const getElement = (id) => {
        if (!elements.has(id)) {
            elements.set(id, { innerText: "", textContent: "", style: {}, hidden: false });
        }
        return elements.get(id);
    };

    getElement("stockSymbol").value = "Apple";
    getElement("stockDetails").innerHTML = "quote panel";
    getElement("stockError").hidden = true;

    const requests = [];
    let firstRequest = true;
    const fetch = async (url) => {
        requests.push(url);
        if (firstRequest) {
            firstRequest = false;
            return {
                ok: false,
                status: 502,
                json: async () => ({ error: "Yahoo Finance is unavailable" }),
            };
        }

        const data = url.endsWith("/getStockSymbol/Apple")
            ? { symbol: "AAPL" }
            : {
                name: "Apple Inc.",
                currency: "USD",
                price: 185,
                change: 5,
                percentChange: 2.78,
                marketState: "REGULAR",
                open: 181,
                high: 187,
                low: 180,
                volume: 1234,
            };
        return { ok: true, json: async () => data };
    };

    const context = {
        window: {
            location: {
                protocol: "http:",
                hostname: "localhost",
                port: "5000",
            },
        },
        document: { getElementById: getElement },
        fetch,
        console: { error() {} },
        alert() {},
    };
    vm.runInNewContext(readFileSync(path.join(__dirname, "..", "public", "js", "config.js"), "utf8"), context);
    vm.runInNewContext(readFileSync(path.join(__dirname, "..", "public", "js", "app.js"), "utf8"), context);

    await context.window.fetchStock();
    assert.equal(getElement("stockError").textContent, "Yahoo Finance is unavailable");
    assert.equal(getElement("stockError").hidden, false);
    assert.equal(getElement("stockDetails").innerHTML, "quote panel");

    await context.window.fetchStock();
    assert.deepEqual(requests, [
        "/api/getStockSymbol/Apple",
        "/api/getStockSymbol/Apple",
        "/api/getStockData/AAPL",
    ]);
    assert.equal(getElement("stockName").innerText, "Apple Inc.");
    assert.equal(getElement("stockError").hidden, true);
});

test("routes local preview pages to the Express API port", () => {
    const config = readFileSync(path.join(__dirname, "..", "public", "js", "config.js"), "utf8");
    const window = {
        location: {
            protocol: "http:",
            hostname: "localhost",
            port: "5500",
        },
    };

    vm.runInNewContext(config, { window });

    assert.equal(window.APP_CONFIG.API_BASE_URL, "http://localhost:5000");
});
