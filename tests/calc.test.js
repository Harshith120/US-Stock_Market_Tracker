const assert = require("node:assert/strict");
const { test } = require("node:test");
const { computePortfolio, marketMood, mergeHolding, periodReturn } = require("../public/js/calc");

test("merges purchases of the same stock using a weighted average cost", () => {
    const holdings = [{ symbol: "AAPL", shares: 10, cost: 100 }];
    assert.deepEqual(mergeHolding(holdings, { symbol: "AAPL", shares: 30, cost: 200 }), [
        { symbol: "AAPL", shares: 40, cost: 175 },
    ]);
    assert.equal(mergeHolding(holdings, { symbol: "MSFT", shares: 1, cost: 5 }).length, 2);
});

test("computes portfolio totals and excludes positions without prices", () => {
    const holdings = [
        { symbol: "AAPL", shares: 10, cost: 100 },
        { symbol: "MSFT", shares: 5, cost: 200 },
        { symbol: "GONE", shares: 1, cost: 50 },
    ];
    const { rows, totals } = computePortfolio(holdings, {
        AAPL: { price: 120, change: 2, currency: "USD" },
        MSFT: { price: 180, change: -4, currency: "USD" },
    });

    assert.equal(totals.value, 2100);
    assert.equal(totals.costBasis, 2000);
    assert.equal(totals.dayChange, 0);
    assert.equal(totals.totalReturn, 100);
    assert.equal(totals.totalReturnPercent, 5);
    assert.equal(totals.missingCount, 1);
    assert.equal(rows.find((row) => row.symbol === "GONE").missing, true);
    assert.ok(Math.abs(rows[0].weight - (1200 / 2100) * 100) < 1e-9);
});

test("calculates period return and ignores series that are too short", () => {
    assert.equal(periodReturn([{ c: 1 }]), null);
    assert.deepEqual(periodReturn([{ c: 50 }, { c: 60 }, { c: 75 }]), {
        first: 50,
        last: 75,
        change: 25,
        percent: 50,
    });
});

test("scores market mood from breadth and average move", () => {
    assert.equal(marketMood([]), null);
    assert.equal(marketMood([{ percentChange: 3 }, { percentChange: 2 }]).label, "Bullish");
    assert.equal(marketMood([{ percentChange: -3 }, { percentChange: -2 }]).label, "Bearish");

    const mixed = marketMood([{ percentChange: 1 }, { percentChange: -1 }, { percentChange: 0 }]);
    assert.equal(mixed.label, "Neutral");
    assert.deepEqual([mixed.advancers, mixed.decliners, mixed.unchanged], [1, 1, 1]);
});
