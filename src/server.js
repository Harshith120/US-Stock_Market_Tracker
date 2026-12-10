require("dotenv").config();
const express = require("express");
const cors = require("cors");
const axios = require("axios");
const path = require("node:path");

const app = express();
app.disable("x-powered-by");
app.use(cors());
app.use(express.json());

const YAHOO_HEADERS = { "User-Agent": "Mozilla/5.0" };
const SYMBOL_PATTERN = /^[A-Za-z0-9.^=-]{1,15}$/;
const MAX_BATCH_SYMBOLS = 25;
const BATCH_CONCURRENCY = 5;
const CACHE_MAX_ENTRIES = 500;
const CHART_RANGES = {
    "1d": { range: "1d", interval: "5m", ttl: 60_000 },
    "5d": { range: "5d", interval: "15m", ttl: 300_000 },
    "1mo": { range: "1mo", interval: "1d", ttl: 300_000 },
    "6mo": { range: "6mo", interval: "1d", ttl: 300_000 },
    "1y": { range: "1y", interval: "1d", ttl: 300_000 },
    "5y": { range: "5y", interval: "1wk", ttl: 300_000 },
};
// Only the frontend files are public; server code and config files stay private.
const PUBLIC_DIR = path.join(__dirname, "..", "public");
const PUBLIC_FILES = [
    "index.html",
    "js/app.js",
    "js/config.js",
    "js/calc.js",
    "js/chart.js",
    "js/features.js",
    "css/features.css",
];

const cache = new Map();

function cached(key, ttlMs, load) {
    const entry = cache.get(key);
    if (entry?.pending) return entry.pending;
    if (entry && entry.expires > Date.now()) return Promise.resolve(entry.value);

    const pending = load().then(
        (value) => {
            cache.delete(key);
            cache.set(key, { value, expires: Date.now() + ttlMs });
            while (cache.size > CACHE_MAX_ENTRIES) {
                cache.delete(cache.keys().next().value);
            }
            return value;
        },
        (error) => {
            cache.delete(key);
            throw error;
        }
    );
    cache.set(key, { pending });
    return pending;
}

function rateLimit({ windowMs, max }) {
    const clients = new Map();
    setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of clients) {
            if (entry.resetAt <= now) clients.delete(key);
        }
    }, windowMs).unref();

    return (req, res, next) => {
        const now = Date.now();
        let entry = clients.get(req.ip);
        if (!entry || entry.resetAt <= now) {
            entry = { count: 0, resetAt: now + windowMs };
            clients.set(req.ip, entry);
        }

        entry.count += 1;
        if (entry.count > max) {
            res.set("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
            return res.status(429).json({ error: "Too many requests. Please slow down." });
        }
        next();
    };
}

async function mapWithConcurrency(items, limit, task) {
    const results = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const index = next++;
            results[index] = await task(items[index]);
        }
    });
    await Promise.all(workers);
    return results;
}

async function fetchChart(symbol, params) {
    const response = await axios.get(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`,
        { params, headers: YAHOO_HEADERS, timeout: 10000 }
    );
    return response.data?.chart?.result?.[0] || null;
}

function buildQuote(stockData) {
    const { meta, indicators } = stockData;
    const quote = indicators?.quote?.[0] || {};
    const currentPrice = meta.regularMarketPrice;
    const previousClose = meta.chartPreviousClose;
    const change = meta.fulldayChange ?? currentPrice - previousClose;
    const percentChange = meta.fulldayChangePercent
        ?? (previousClose ? (change / previousClose) * 100 : 0);
    const now = Math.floor(Date.now() / 1000);
    const marketState = ["pre", "regular", "post"].find((state) => {
        const period = meta.currentTradingPeriod?.[state];
        return period && now >= period.start && now < period.end;
    })?.toUpperCase() || "CLOSED";

    return {
        symbol: meta.symbol,
        name: meta.longName || meta.shortName || meta.symbol,
        price: currentPrice,
        currency: meta.currency,
        change,
        percentChange,
        high: meta.regularMarketDayHigh ?? quote.high?.[0],
        low: meta.regularMarketDayLow ?? quote.low?.[0],
        open: quote.open?.[0],
        volume: meta.regularMarketVolume ?? quote.volume?.[0],
        marketState,
    };
}

function buildSeries(stockData, range) {
    const quote = stockData.indicators?.quote?.[0] || {};
    const points = [];
    (stockData.timestamp || []).forEach((t, index) => {
        const close = quote.close?.[index];
        if (close === null || close === undefined) return;
        points.push({ t, c: close, v: quote.volume?.[index] ?? 0 });
    });

    return {
        symbol: stockData.meta.symbol,
        range,
        currency: stockData.meta.currency,
        previousClose: stockData.meta.chartPreviousClose ?? null,
        points,
    };
}

function sendUpstreamError(res, error, message) {
    const isRateLimited = error.response?.status === 429;
    res.status(isRateLimited ? 503 : 502).json({
        error: isRateLimited
            ? "Yahoo Finance is temporarily rate-limiting requests. Please try again later."
            : message,
    });
}

app.use("/api", rateLimit({ windowMs: 60_000, max: 300 }));

PUBLIC_FILES.forEach((file) => {
    app.get(`/${file}`, (req, res) => res.sendFile(path.join(PUBLIC_DIR, file)));
});
app.get("/", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "index.html")));

// Fetch Stock Symbol from Yahoo Finance
app.get("/api/getStockSymbol/:company", async (req, res) => {
    const companyName = req.params.company;

    try {
        const response = await axios.get(
            "https://query2.finance.yahoo.com/v1/finance/search",
            {
                params: { q: companyName },
                headers: { "User-Agent": "Mozilla/5.0" },
                timeout: 10000,
            }
        );

        const data = response.data;
        if (data.quotes && data.quotes.length > 0) {
            res.json({ symbol: data.quotes[0].symbol });
        } else {
            res.status(404).json({ error: "Stock not found" });
        }
    } catch (error) {
        console.error("Error fetching stock symbol:", error.message);
        res.status(500).json({ error: "Failed to fetch stock symbol" });
    }
});

// Fetch Stock Data from Yahoo Finance
app.get("/api/getStockData/:symbol", async (req, res) => {
    const stockSymbol = req.params.symbol.toUpperCase();

    try {
        const stockData = await fetchChart(stockSymbol, { interval: "1d", range: "1d" });

        if (!stockData) {
            return res.status(404).json({ error: "Stock symbol not found" });
        }

        res.json(buildQuote(stockData));
    } catch (error) {
        console.error("Error fetching stock data:", error.message);
        const isRateLimited = error.response?.status === 429;
        res.status(isRateLimited ? 503 : 502).json({
            error: isRateLimited
                ? "Yahoo Finance is temporarily rate-limiting requests. Please try again later."
                : "Failed to fetch stock data from Yahoo Finance",
        });
    }
});

// Autocomplete suggestions
app.get("/api/search", async (req, res) => {
    const query = String(req.query.q || "").trim().slice(0, 50);
    if (!query) return res.json({ results: [] });

    try {
        const results = await cached(`search:${query.toLowerCase()}`, 300_000, async () => {
            const response = await axios.get(
                "https://query2.finance.yahoo.com/v1/finance/search",
                {
                    params: { q: query, quotesCount: 8, newsCount: 0 },
                    headers: YAHOO_HEADERS,
                    timeout: 10000,
                }
            );
            return (response.data?.quotes || [])
                .filter((item) => item.symbol && ["EQUITY", "ETF", "INDEX"].includes(item.quoteType))
                .slice(0, 8)
                .map((item) => ({
                    symbol: item.symbol,
                    name: item.shortname || item.longname || item.symbol,
                    exchange: item.exchDisp || item.exchange || "",
                    type: item.quoteType,
                }));
        });
        res.json({ results });
    } catch (error) {
        console.error("Error searching stocks:", error.message);
        sendUpstreamError(res, error, "Failed to search stocks");
    }
});

// Historical prices for charts
app.get("/api/getChart/:symbol", async (req, res) => {
    const symbol = req.params.symbol.toUpperCase();
    const rangeKey = req.query.range || "1mo";
    const config = Object.hasOwn(CHART_RANGES, rangeKey) ? CHART_RANGES[rangeKey] : null;

    if (!SYMBOL_PATTERN.test(symbol)) {
        return res.status(400).json({ error: "Invalid stock symbol" });
    }
    if (!config) {
        return res.status(400).json({ error: `Range must be one of: ${Object.keys(CHART_RANGES).join(", ")}` });
    }

    try {
        const series = await cached(`chart:${symbol}:${rangeKey}`, config.ttl, async () => {
            const stockData = await fetchChart(symbol, { interval: config.interval, range: config.range });
            return stockData ? buildSeries(stockData, rangeKey) : null;
        });

        if (!series || series.points.length === 0) {
            return res.status(404).json({ error: "No chart data found for this symbol" });
        }
        res.json(series);
    } catch (error) {
        console.error("Error fetching chart data:", error.message);
        sendUpstreamError(res, error, "Failed to fetch chart data from Yahoo Finance");
    }
});

// Lightweight quotes for watchlists, portfolios, and market overview
app.get("/api/quotes", async (req, res) => {
    const symbols = [...new Set(
        String(req.query.symbols || "")
            .split(",")
            .map((symbol) => symbol.trim().toUpperCase())
            .filter(Boolean)
    )];

    if (symbols.length === 0 || symbols.length > MAX_BATCH_SYMBOLS
        || symbols.some((symbol) => !SYMBOL_PATTERN.test(symbol))) {
        return res.status(400).json({
            error: `Provide 1-${MAX_BATCH_SYMBOLS} valid, comma-separated symbols`,
        });
    }

    const outcomes = await mapWithConcurrency(symbols, BATCH_CONCURRENCY, async (symbol) => {
        try {
            const quote = await cached(`quote:${symbol}`, 30_000, async () => {
                const stockData = await fetchChart(symbol, { interval: "1d", range: "1d" });
                if (!stockData) return null;
                const { symbol: resolved, name, price, currency, change, percentChange, marketState } =
                    buildQuote(stockData);
                return { symbol: resolved, name, price, currency, change, percentChange, marketState };
            });
            return { symbol, quote };
        } catch (error) {
            console.error(`Error fetching quote for ${symbol}:`, error.message);
            return { symbol, error };
        }
    });

    const quotes = outcomes.filter((outcome) => outcome.quote).map((outcome) => outcome.quote);
    const failed = outcomes.filter((outcome) => !outcome.quote).map((outcome) => outcome.symbol);

    if (quotes.length === 0) {
        const upstreamErrors = outcomes.filter((outcome) => outcome.error);
        if (upstreamErrors.length === 0) {
            return res.status(404).json({ error: "No quotes found", failed });
        }
        const rateLimited = upstreamErrors.some((outcome) => outcome.error.response?.status === 429);
        return res.status(rateLimited ? 503 : 502).json({
            error: rateLimited
                ? "Yahoo Finance is temporarily rate-limiting requests. Please try again later."
                : "Failed to fetch quotes from Yahoo Finance",
            failed,
        });
    }

    res.json({ quotes, failed, updatedAt: new Date().toISOString() });
});

// Start Server
if (require.main === module) {
    const PORT = process.env.PORT || 5000;
    app.listen(PORT, () => {
        console.log(`Server running on port ${PORT}`);
    });
}

module.exports = app;
module.exports.clearCache = () => cache.clear();
