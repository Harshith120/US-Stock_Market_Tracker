(function (root) {
    "use strict";

    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

    // Adds a purchase to the holdings, merging with an existing position using a weighted average cost.
    function mergeHolding(holdings, purchase) {
        const existing = holdings.find((holding) => holding.symbol === purchase.symbol);
        if (!existing) return [...holdings, { ...purchase }];

        const shares = existing.shares + purchase.shares;
        const cost = (existing.shares * existing.cost + purchase.shares * purchase.cost) / shares;
        return holdings.map((holding) =>
            holding === existing ? { symbol: holding.symbol, shares, cost } : holding
        );
    }

    function computePortfolio(holdings, quotes) {
        const rows = holdings.map((holding) => {
            const quote = quotes[holding.symbol];
            const costBasis = holding.shares * holding.cost;
            if (!quote || !Number.isFinite(quote.price)) {
                return { ...holding, costBasis, missing: true };
            }

            const change = Number.isFinite(quote.change) ? quote.change : 0;
            const value = holding.shares * quote.price;
            const previousValue = holding.shares * (quote.price - change);
            const dayChange = holding.shares * change;
            const totalReturn = value - costBasis;

            return {
                ...holding,
                costBasis,
                price: quote.price,
                currency: quote.currency,
                name: quote.name,
                value,
                dayChange,
                dayChangePercent: previousValue ? (dayChange / previousValue) * 100 : 0,
                totalReturn,
                totalReturnPercent: costBasis ? (totalReturn / costBasis) * 100 : 0,
                previousValue,
            };
        });

        const priced = rows.filter((row) => !row.missing);
        const value = priced.reduce((sum, row) => sum + row.value, 0);
        const costBasis = priced.reduce((sum, row) => sum + row.costBasis, 0);
        const previousValue = priced.reduce((sum, row) => sum + row.previousValue, 0);
        const dayChange = priced.reduce((sum, row) => sum + row.dayChange, 0);

        rows.forEach((row) => {
            row.weight = !row.missing && value ? (row.value / value) * 100 : 0;
        });

        return {
            rows,
            totals: {
                value,
                costBasis,
                dayChange,
                dayChangePercent: previousValue ? (dayChange / previousValue) * 100 : 0,
                totalReturn: value - costBasis,
                totalReturnPercent: costBasis ? ((value - costBasis) / costBasis) * 100 : 0,
                missingCount: rows.length - priced.length,
            },
        };
    }

    function periodReturn(points) {
        if (!points || points.length < 2) return null;
        const first = points[0].c;
        const last = points[points.length - 1].c;
        return { first, last, change: last - first, percent: first ? ((last - first) / first) * 100 : 0 };
    }

    // Blends market breadth and average move into a 0-100 sentiment score.
    function marketMood(quotes) {
        const valid = quotes.filter((quote) => Number.isFinite(quote.percentChange));
        if (valid.length === 0) return null;

        const advancers = valid.filter((quote) => quote.percentChange > 0).length;
        const decliners = valid.filter((quote) => quote.percentChange < 0).length;
        const average = valid.reduce((sum, quote) => sum + quote.percentChange, 0) / valid.length;
        const score = Math.round(0.5 * (advancers / valid.length) * 100 + 0.5 * clamp(50 + average * 25, 0, 100));
        const labels = [
            [20, "Bearish"],
            [40, "Cautious"],
            [60, "Neutral"],
            [80, "Optimistic"],
            [Infinity, "Bullish"],
        ];

        return {
            score,
            label: labels.find(([limit]) => score < limit)[1],
            advancers,
            decliners,
            unchanged: valid.length - advancers - decliners,
            average,
        };
    }

    const api = { mergeHolding, computePortfolio, periodReturn, marketMood };
    root.MarketlineCalc = api;
    if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
