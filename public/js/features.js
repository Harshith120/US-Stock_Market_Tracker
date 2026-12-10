(function () {
    "use strict";

    const app = window.StockApp;
    const calc = window.MarketlineCalc;
    const PriceChart = window.PriceChart;
    if (!app || !calc || !PriceChart) return;

    const KEYS = {
        theme: "marketline.theme",
        density: "marketline.density",
        numbers: "marketline.compactNumbers",
        range: "marketline.chartRange",
        watchlist: "marketline.watchlist",
        portfolio: "marketline.portfolio",
        compare: "marketline.compare",
    };
    const RANGES = [["1d", "1D"], ["5d", "5D"], ["1mo", "1M"], ["6mo", "6M"], ["1y", "1Y"], ["5y", "5Y"]];
    const RANGE_LABELS = { "1d": "1 day", "5d": "5 days", "1mo": "1 month", "6mo": "6 months", "1y": "1 year", "5y": "5 years" };
    const SYMBOL_PATTERN = /^[A-Z0-9.^=-]{1,15}$/;
    const MAX_WATCHLIST = 20;
    const MAX_HOLDINGS = 20;
    const MAX_COMPARE = 3;
    const REFRESH_INTERVAL_MS = 60_000;
    const STALE_AFTER_MS = 30_000;
    const COMPARE_COLORS = ["#07866c", "#3b6fd4", "#e0861a"];
    const ALLOCATION_COLORS = ["#07866c", "#3b6fd4", "#e0861a", "#8e5bd6", "#d64545", "#1aa7c9", "#a3a33a", "#d6559b", "#5c7080", "#2f9e44"];
    const INDEXES = [
        ["^GSPC", "S&P 500"],
        ["^IXIC", "Nasdaq"],
        ["^DJI", "Dow Jones"],
        ["^RUT", "Russell 2000"],
        ["^VIX", "VIX"],
    ];
    const HEATMAP_GROUPS = [
        ["Technology", ["AAPL", "MSFT", "NVDA", "GOOGL", "META"]],
        ["Consumer", ["AMZN", "TSLA", "WMT", "COST"]],
        ["Financials", ["JPM", "V", "BAC"]],
        ["Healthcare", ["UNH", "LLY", "JNJ"]],
        ["Energy", ["XOM", "CVX"]],
    ];
    const HEATMAP_SYMBOLS = HEATMAP_GROUPS.flatMap(([, symbols]) => symbols);

    const $ = (id) => document.getElementById(id);

    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
            if (value === undefined || value === null || value === false) continue;
            if (key === "class") node.className = value;
            else if (key === "text") node.textContent = value;
            else if (key === "dataset") Object.assign(node.dataset, value);
            else node.setAttribute(key, value === true ? "" : value);
        }
        node.append(...children.flat().filter((child) => child !== null && child !== undefined));
        return node;
    }

    const storage = {
        read(key, fallback) {
            try {
                const raw = localStorage.getItem(key);
                return raw === null ? fallback : JSON.parse(raw);
            } catch {
                return fallback;
            }
        },
        write(key, value) {
            try {
                localStorage.setItem(key, JSON.stringify(value));
            } catch {
                // Storage can be unavailable (private mode, quota); the app keeps working in memory.
            }
        },
        getString(key, fallback) {
            try {
                return localStorage.getItem(key) ?? fallback;
            } catch {
                return fallback;
            }
        },
        setString(key, value) {
            try {
                localStorage.setItem(key, value);
            } catch {
                // See above.
            }
        },
    };

    const fmt = {
        compact: false,
        money(value, currency = "USD") {
            if (!Number.isFinite(value)) return "—";
            const options = { style: "currency", currency };
            if (this.compact && Math.abs(value) >= 1e6) {
                Object.assign(options, { notation: "compact", maximumFractionDigits: 2 });
            }
            try {
                return new Intl.NumberFormat("en-US", options).format(value);
            } catch {
                return `${currency} ${value.toFixed(2)}`;
            }
        },
        signedMoney(value, currency) {
            if (!Number.isFinite(value)) return "—";
            return `${value >= 0 ? "+" : "-"}${this.money(Math.abs(value), currency)}`;
        },
        plain(value) {
            if (!Number.isFinite(value)) return "—";
            return new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
        },
        number(value) {
            if (!Number.isFinite(value)) return "—";
            const options = this.compact && Math.abs(value) >= 1e4
                ? { notation: "compact", maximumFractionDigits: 2 }
                : { maximumFractionDigits: 4 };
            return new Intl.NumberFormat("en-US", options).format(value);
        },
        percent(value) {
            if (!Number.isFinite(value)) return "—";
            return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
        },
        direction(value) {
            return value >= 0 ? "up" : "down";
        },
    };

    const state = {
        quote: null,
        quotes: {},
        market: { indexes: [], heat: [] },
        watchlist: [],
        holdings: [],
        compare: [],
        activeTab: "market",
        lastRefresh: { market: 0, watchlist: 0, portfolio: 0 },
    };

    const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

    let toastTimer;
    function toast(message, type = "info") {
        const node = $("toast");
        node.textContent = message;
        node.dataset.type = type;
        node.classList.add("visible");
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => node.classList.remove("visible"), 3500);
    }

    function setStatus(id, message, type) {
        const node = $(id);
        node.textContent = message;
        if (type) node.dataset.type = type;
        else delete node.dataset.type;
    }

    function stampUpdated() {
        $("lastUpdated").textContent =
            `Updated ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
    }

    const api = {
        quotes: (symbols) => app.fetchJson(`/api/quotes?symbols=${encodeURIComponent(symbols.join(","))}`),
        chart: (symbol, range) =>
            app.fetchJson(`/api/getChart/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range)}`),
        search: (query) => app.fetchJson(`/api/search?q=${encodeURIComponent(query)}`),
    };

    function rememberQuotes(quotes) {
        quotes.forEach((quote) => {
            state.quotes[quote.symbol] = quote;
        });
    }

    async function lookupQuote(symbol) {
        const data = await api.quotes([symbol]);
        rememberQuotes(data.quotes);
        return data.quotes[0];
    }

    function openStock(symbol) {
        $("stockSymbol").value = symbol;
        app.fetchStock(symbol);
        $("stockSymbol").closest(".search-card").scrollIntoView({
            behavior: reducedMotion() ? "auto" : "smooth",
            block: "start",
        });
    }

    /* ---------- Preferences ---------- */

    function initPreferences() {
        const root = document.documentElement;
        const themeButton = $("themeToggle");

        root.dataset.theme ||= "light";
        root.dataset.density = "comfortable";
        fmt.compact = false;

        const sync = () => {
            themeButton.setAttribute("aria-pressed", String(root.dataset.theme === "dark"));
        };

        themeButton.addEventListener("click", () => {
            root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
            storage.setString(KEYS.theme, root.dataset.theme);
            sync();
            charts.main.draw();
            charts.compare.draw();
        });

        matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (event) => {
            if (storage.getString(KEYS.theme, null) !== null) return;
            root.dataset.theme = event.matches ? "dark" : "light";
            sync();
            charts.main.draw();
            charts.compare.draw();
        });
        sync();
    }

    /* ---------- Autocomplete ---------- */

    function attachCombobox({ input, list, onSelect }) {
        let items = [];
        let active = -1;
        let timer;
        let requestId = 0;

        input.setAttribute("role", "combobox");
        input.setAttribute("aria-autocomplete", "list");
        input.setAttribute("aria-expanded", "false");
        input.setAttribute("aria-controls", list.id);

        const close = () => {
            list.hidden = true;
            active = -1;
            input.setAttribute("aria-expanded", "false");
            input.removeAttribute("aria-activedescendant");
        };

        const render = () => {
            list.replaceChildren(...items.map((item, index) => el(
                "li",
                {
                    role: "option",
                    id: `${list.id}-${index}`,
                    "aria-selected": String(index === active),
                    dataset: { index: String(index) },
                },
                el("span", { class: "suggestion-symbol", text: item.symbol }),
                el("span", { class: "suggestion-name", text: item.name }),
                el("span", { class: "suggestion-meta", text: item.exchange })
            )));
            list.hidden = items.length === 0;
            input.setAttribute("aria-expanded", String(items.length > 0));
            if (active >= 0) input.setAttribute("aria-activedescendant", `${list.id}-${active}`);
            else input.removeAttribute("aria-activedescendant");
        };

        const cancelPending = () => {
            requestId += 1;
            clearTimeout(timer);
        };

        const choose = (item) => {
            cancelPending();
            items = [];
            close();
            onSelect(item);
        };

        input.addEventListener("input", () => {
            cancelPending();
            const query = input.value.trim();
            if (!query) {
                items = [];
                close();
                return;
            }

            const currentRequest = requestId;
            timer = setTimeout(async () => {
                try {
                    const data = await api.search(query);
                    if (currentRequest !== requestId) return;
                    items = data.results;
                    active = -1;
                    render();
                } catch {
                    if (currentRequest !== requestId) return;
                    items = [];
                    close();
                }
            }, 250);
        });

        input.addEventListener("keydown", (event) => {
            if (list.hidden) return;
            if (event.key === "ArrowDown") {
                event.preventDefault();
                active = (active + 1) % items.length;
                render();
            } else if (event.key === "ArrowUp") {
                event.preventDefault();
                active = active <= 0 ? items.length - 1 : active - 1;
                render();
            } else if (event.key === "Enter" && active >= 0) {
                event.preventDefault();
                choose(items[active]);
            } else if (event.key === "Escape") {
                close();
            }
        });

        list.addEventListener("mousedown", (event) => {
            event.preventDefault();
            const option = event.target.closest("li");
            if (option) choose(items[Number(option.dataset.index)]);
        });

        input.addEventListener("blur", close);
        input.form?.addEventListener("submit", () => {
            cancelPending();
            close();
        });
    }

    /* ---------- Range selector and charts ---------- */

    function createRangeBar(container, initial, onChange) {
        const buttons = RANGES.map(([value, label]) => el("button", {
            type: "button",
            "aria-pressed": String(value === initial),
            dataset: { range: value },
            text: label,
        }));
        container.replaceChildren(...buttons);
        container.addEventListener("click", (event) => {
            const button = event.target.closest("button[data-range]");
            if (!button) return;
            buttons.forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
            onChange(button.dataset.range);
        });
    }

    const charts = {
        main: new PriceChart($("priceChart")),
        compare: new PriceChart($("compareChart")),
    };

    /* ---------- Main quote and price chart ---------- */

    let mainRange = storage.getString(KEYS.range, "1mo");
    if (!RANGES.some(([value]) => value === mainRange)) mainRange = "1mo";
    let mainRequest = 0;

    function applyVolume() {
        if (state.quote && Number.isFinite(state.quote.volume)) {
            $("stockVolume").textContent = `Volume: ${fmt.number(state.quote.volume)}`;
        }
    }

    function updateWatchToggle() {
        const button = $("watchToggle");
        const watching = Boolean(state.quote) && state.watchlist.includes(state.quote.symbol);
        button.setAttribute("aria-pressed", String(watching));
        button.textContent = watching ? "★ Watching" : "☆ Watch";
    }

    async function loadMainChart() {
        if (!state.quote) return;
        const requestId = ++mainRequest;
        const symbol = state.quote.symbol;
        setStatus("chartStatus", "Loading chart…");

        try {
            const series = await api.chart(symbol, mainRange);
            if (requestId !== mainRequest) return;

            charts.main.setData({
                series: [{ label: series.symbol, points: series.points, previousClose: series.previousClose }],
                range: mainRange,
                mode: "price",
                currency: series.currency,
                showVolume: true,
            });
            const result = calc.periodReturn(series.points);
            const summary = result
                ? `${series.symbol} over ${RANGE_LABELS[mainRange]}: ${fmt.percent(result.percent)} `
                    + `(${fmt.money(result.first, series.currency)} to ${fmt.money(result.last, series.currency)})`
                : `${series.symbol}: not enough data for this range`;
            setStatus("chartStatus", summary);
            $("priceChart").setAttribute("aria-label", `Price history chart. ${summary}`);
        } catch (error) {
            if (requestId !== mainRequest) return;
            charts.main.setData({ series: [] });
            setStatus("chartStatus", `Couldn't load chart: ${error.message}`, "error");
        }
    }

    function onQuoteLoaded(quote) {
        state.quote = quote;
        rememberQuotes([{
            symbol: quote.symbol,
            name: quote.name,
            price: quote.price,
            currency: quote.currency,
            change: quote.change,
            percentChange: quote.percentChange,
            marketState: quote.marketState,
        }]);
        $("quoteActions").hidden = false;
        document.title = `${quote.symbol} ${fmt.money(quote.price, quote.currency)} · Marketline`;
        updateWatchToggle();
        applyVolume();
        renderWatchlist();
        loadMainChart();
    }

    function initQuote() {
        createRangeBar($("chartRanges"), mainRange, (range) => {
            mainRange = range;
            storage.setString(KEYS.range, range);
            loadMainChart();
        });
        app.onLoad(onQuoteLoaded);

        $("watchToggle").addEventListener("click", () => {
            if (state.quote) toggleWatch(state.quote.symbol);
        });
        $("portfolioAdd").addEventListener("click", () => {
            if (!state.quote) return;
            showTab("portfolio");
            $("holdingSymbol").value = state.quote.symbol;
            $("holdingCost").value = state.quote.price.toFixed(2);
            $("holdingShares").focus();
        });
        $("compareAdd").addEventListener("click", () => {
            if (!state.quote) return;
            showTab("compare");
            addToCompare(state.quote.symbol);
        });
    }

    /* ---------- Tabs ---------- */

    function showTab(name) {
        const tab = document.querySelector(`[role="tab"][data-tab="${name}"]`);
        if (tab) activateTab(tab, false);
        $("panel-" + name).scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "nearest" });
    }

    function activateTab(tab, focus) {
        document.querySelectorAll('[role="tab"]').forEach((item) => {
            const selected = item === tab;
            item.setAttribute("aria-selected", String(selected));
            item.tabIndex = selected ? 0 : -1;
            $(item.getAttribute("aria-controls")).hidden = !selected;
        });
        if (focus) tab.focus();
        state.activeTab = tab.dataset.tab;
        refreshActive(false);
        if (state.activeTab === "compare") charts.compare.draw();
    }

    function initTabs() {
        const tabs = [...document.querySelectorAll('[role="tab"]')];
        tabs.forEach((tab, index) => {
            tab.addEventListener("click", () => activateTab(tab, false));
            tab.addEventListener("keydown", (event) => {
                const moves = {
                    ArrowRight: (index + 1) % tabs.length,
                    ArrowLeft: (index - 1 + tabs.length) % tabs.length,
                    Home: 0,
                    End: tabs.length - 1,
                };
                if (!(event.key in moves)) return;
                event.preventDefault();
                activateTab(tabs[moves[event.key]], true);
            });
        });
    }

    /* ---------- Market overview ---------- */

    function heatStyle(percent) {
        const alpha = 0.14 + Math.min(Math.abs(percent) / 3, 1) * 0.7;
        return {
            background: `rgba(${percent >= 0 ? "7, 134, 108" : "214, 69, 69"}, ${alpha.toFixed(2)})`,
            color: alpha > 0.5 ? "#fff" : "",
        };
    }

    function renderMarket() {
        const { indexes, heat } = state.market;
        const bySymbol = new Map([...indexes, ...heat].map((quote) => [quote.symbol, quote]));

        $("indexGrid").replaceChildren(...INDEXES.map(([symbol, label]) => {
            const quote = bySymbol.get(symbol);
            return el(
                "div",
                { class: "index-card" },
                el("p", { class: "index-name", text: label }),
                el("p", { class: "index-price", text: quote ? fmt.plain(quote.price) : "—" }),
                el("p", {
                    class: `index-change ${quote ? fmt.direction(quote.change) : ""}`,
                    text: quote ? `${fmt.percent(quote.percentChange)} (${fmt.plain(quote.change)})` : "Unavailable",
                })
            );
        }));

        const tiles = HEATMAP_GROUPS.map(([group, symbols]) => {
            const quotes = symbols.map((symbol) => bySymbol.get(symbol)).filter(Boolean);
            if (quotes.length === 0) return null;
            return el(
                "div",
                {},
                el("p", { class: "heat-group-title", text: group }),
                el("div", { class: "heat-tiles" }, quotes.map((quote) => {
                    const tile = el(
                        "button",
                        {
                            type: "button",
                            class: "heat-tile",
                            dataset: { symbol: quote.symbol },
                            title: `${quote.name} · ${fmt.money(quote.price, quote.currency)}`,
                        },
                        el("span", { class: "heat-symbol", text: quote.symbol }),
                        el("span", { class: "heat-change", text: fmt.percent(quote.percentChange) })
                    );
                    Object.assign(tile.style, heatStyle(quote.percentChange));
                    return tile;
                }))
            );
        });
        $("heatmap").replaceChildren(...tiles.filter(Boolean));

        const ranked = [...heat].sort((a, b) => b.percentChange - a.percentChange);
        const movers = [...ranked.slice(0, 3), ...ranked.slice(-3)]
            .filter((quote, position, all) => all.findIndex((other) => other.symbol === quote.symbol) === position);
        $("moversList").replaceChildren(...movers.map((quote) => el(
            "li",
            {},
            el(
                "button",
                { type: "button", dataset: { symbol: quote.symbol } },
                el("span", { text: quote.symbol }),
                el("span", { class: fmt.direction(quote.percentChange), text: fmt.percent(quote.percentChange) })
            )
        )));

        const mood = calc.marketMood(heat);
        $("moodMarker").style.left = `${mood ? mood.score : 50}%`;
        $("moodLabel").textContent = mood ? `${mood.label} (${mood.score}/100)` : "—";
        $("moodDetail").textContent = mood
            ? `${mood.advancers} up · ${mood.decliners} down · average ${fmt.percent(mood.average)} across large caps`
            : "";
    }

    async function refreshMarket() {
        state.lastRefresh.market = Date.now();
        try {
            const [indexData, heatData] = await Promise.all([
                api.quotes(INDEXES.map(([symbol]) => symbol)),
                api.quotes(HEATMAP_SYMBOLS),
            ]);
            state.market = { indexes: indexData.quotes, heat: heatData.quotes };
            rememberQuotes([...indexData.quotes, ...heatData.quotes]);
            renderMarket();
            setStatus("marketStatus", "Prices refresh automatically every minute. Click a tile to open that stock.");
            stampUpdated();
        } catch (error) {
            state.lastRefresh.market = 0;
            setStatus("marketStatus", `Couldn't load market data: ${error.message}`, "error");
        }
    }

    /* ---------- Watchlist ---------- */

    function loadWatchlist() {
        const raw = storage.read(KEYS.watchlist, []);
        if (!Array.isArray(raw)) return [];
        return [...new Set(raw.filter((symbol) => typeof symbol === "string" && SYMBOL_PATTERN.test(symbol)))]
            .slice(0, MAX_WATCHLIST);
    }

    function saveWatchlist() {
        storage.write(KEYS.watchlist, state.watchlist);
        updateWatchToggle();
        renderWatchlist();
    }

    function toggleWatch(symbol) {
        if (state.watchlist.includes(symbol)) {
            state.watchlist = state.watchlist.filter((item) => item !== symbol);
            saveWatchlist();
            toast(`Removed ${symbol} from your watchlist`);
            return;
        }
        if (state.watchlist.length >= MAX_WATCHLIST) {
            toast(`Your watchlist is full (${MAX_WATCHLIST} stocks)`, "error");
            return;
        }
        state.watchlist = [...state.watchlist, symbol];
        saveWatchlist();
        toast(`Added ${symbol} to your watchlist`);
    }

    function sortedWatchlist() {
        const mode = $("watchSort").value;
        const symbols = [...state.watchlist];
        if (mode === "symbol") return symbols.sort();
        if (mode === "change") {
            const move = (symbol) => Math.abs(state.quotes[symbol]?.percentChange ?? -1);
            return symbols.sort((a, b) => move(b) - move(a));
        }
        return symbols;
    }

    function renderWatchlist() {
        const body = $("watchlistBody");
        if (state.watchlist.length === 0) {
            body.replaceChildren(el("li", {
                class: "empty-state",
                text: "Your watchlist is empty. Add a ticker above, or press ☆ Watch on any quote.",
            }));
            return;
        }

        body.replaceChildren(...sortedWatchlist().map((symbol) => {
            const quote = state.quotes[symbol];
            return el(
                "li",
                { class: "asset-row" },
                el(
                    "div",
                    {},
                    el("button", { type: "button", class: "link-button", dataset: { symbol }, text: symbol }),
                    el("p", { class: "asset-name", text: quote?.name ?? "Loading…" })
                ),
                el("span", { class: "asset-price", text: quote ? fmt.money(quote.price, quote.currency) : "—" }),
                el("span", {
                    class: `pill ${quote ? fmt.direction(quote.percentChange) : ""}`,
                    text: quote ? fmt.percent(quote.percentChange) : "—",
                }),
                el("button", {
                    type: "button",
                    class: "icon-button",
                    dataset: { remove: symbol },
                    "aria-label": `Remove ${symbol} from watchlist`,
                    text: "✕",
                })
            );
        }));
    }

    async function refreshWatchlist() {
        if (state.watchlist.length === 0) {
            setStatus("watchStatus", "");
            return;
        }
        state.lastRefresh.watchlist = Date.now();
        try {
            const data = await api.quotes(state.watchlist);
            rememberQuotes(data.quotes);
            renderWatchlist();
            setStatus(
                "watchStatus",
                data.failed.length ? `Couldn't load: ${data.failed.join(", ")}` : "Prices refresh automatically every minute.",
                data.failed.length ? "error" : undefined
            );
            stampUpdated();
        } catch (error) {
            state.lastRefresh.watchlist = 0;
            setStatus("watchStatus", `Couldn't refresh prices: ${error.message}`, "error");
        }
    }

    function setBusy(form, busy) {
        form.querySelectorAll("button[type='submit']").forEach((button) => {
            button.disabled = busy;
        });
    }

    function initWatchlist() {
        state.watchlist = loadWatchlist();
        renderWatchlist();

        attachCombobox({
            input: $("watchInput"),
            list: $("watchSuggestions"),
            onSelect: (item) => {
                $("watchInput").value = item.symbol;
            },
        });
        $("watchSort").addEventListener("change", renderWatchlist);

        $("watchForm").addEventListener("submit", async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const symbol = $("watchInput").value.trim().toUpperCase();
            if (!SYMBOL_PATTERN.test(symbol)) return toast("Enter a valid ticker symbol", "error");
            if (state.watchlist.includes(symbol)) return toast(`${symbol} is already on your watchlist`);
            if (state.watchlist.length >= MAX_WATCHLIST) {
                return toast(`Your watchlist is full (${MAX_WATCHLIST} stocks)`, "error");
            }

            setBusy(form, true);
            try {
                const quote = await lookupQuote(symbol);
                if (!state.watchlist.includes(quote.symbol)) {
                    state.watchlist = [...state.watchlist, quote.symbol];
                    saveWatchlist();
                }
                $("watchInput").value = "";
                toast(`Added ${quote.symbol} to your watchlist`);
            } catch (error) {
                toast(`Couldn't add ${symbol}: ${error.message}`, "error");
            } finally {
                setBusy(form, false);
            }
        });

        $("watchlistBody").addEventListener("click", (event) => {
            const open = event.target.closest("[data-symbol]");
            const remove = event.target.closest("[data-remove]");
            if (open) openStock(open.dataset.symbol);
            if (remove) {
                state.watchlist = state.watchlist.filter((symbol) => symbol !== remove.dataset.remove);
                saveWatchlist();
            }
        });
    }

    /* ---------- Portfolio simulator ---------- */

    function loadHoldings() {
        const raw = storage.read(KEYS.portfolio, []);
        if (!Array.isArray(raw)) return [];
        return raw
            .filter((holding) => holding
                && SYMBOL_PATTERN.test(String(holding.symbol))
                && Number.isFinite(holding.shares) && holding.shares > 0
                && Number.isFinite(holding.cost) && holding.cost > 0)
            .map(({ symbol, shares, cost }) => ({ symbol, shares, cost }))
            .slice(0, MAX_HOLDINGS);
    }

    function saveHoldings() {
        storage.write(KEYS.portfolio, state.holdings);
        renderPortfolio();
    }

    function summaryCard(label, value, sub, direction) {
        return el(
            "div",
            { class: "summary-card" },
            el("p", { class: "label", text: label }),
            el("p", { class: "value", text: value }),
            sub ? el("p", { class: `sub ${direction || "muted"}`, text: sub }) : null
        );
    }

    function renderPortfolio() {
        const { rows, totals } = calc.computePortfolio(state.holdings, state.quotes);
        const table = $("portfolioTable");
        const hasHoldings = rows.length > 0;
        const priced = rows.filter((row) => !row.missing);

        $("portfolioClear").hidden = !hasHoldings;
        table.hidden = !hasHoldings;

        if (!hasHoldings) {
            $("portfolioSummary").replaceChildren(el("div", {
                class: "empty-state",
                text: "No positions yet. Add a ticker, share count, and buy price to start tracking an imaginary portfolio.",
            }));
            $("portfolioAllocation").hidden = true;
            $("portfolioBody").replaceChildren();
            setStatus("portfolioStatus", "");
            return;
        }

        $("portfolioSummary").replaceChildren(
            summaryCard("Total value", fmt.money(totals.value), `${fmt.money(totals.costBasis)} invested`),
            summaryCard(
                "Today",
                fmt.signedMoney(totals.dayChange),
                fmt.percent(totals.dayChangePercent),
                fmt.direction(totals.dayChange)
            ),
            summaryCard(
                "Total return",
                fmt.signedMoney(totals.totalReturn),
                fmt.percent(totals.totalReturnPercent),
                fmt.direction(totals.totalReturn)
            ),
            summaryCard("Positions", String(rows.length))
        );

        const allocation = $("portfolioAllocation");
        allocation.hidden = priced.length < 2;
        if (priced.length >= 2) {
            const ordered = [...priced].sort((a, b) => b.weight - a.weight);
            allocation.replaceChildren(
                el("div", { class: "allocation-bar", role: "img", "aria-label": "Portfolio allocation by position" },
                    ordered.map((row, index) => el("span", {
                        style: `width:${row.weight}%;background:${ALLOCATION_COLORS[index % ALLOCATION_COLORS.length]}`,
                        title: `${row.symbol} ${row.weight.toFixed(1)}%`,
                    }))),
                el("ul", { class: "allocation-legend" }, ordered.map((row, index) => el(
                    "li",
                    {},
                    el("span", { class: "swatch", style: `background:${ALLOCATION_COLORS[index % ALLOCATION_COLORS.length]}` }),
                    `${row.symbol} ${row.weight.toFixed(1)}%`
                )))
            );
        }

        $("portfolioBody").replaceChildren(...rows.map((row) => {
            const currency = row.currency || "USD";
            const returnCell = row.missing
                ? el("td", { class: "num", text: "—" })
                : el(
                    "td",
                    { class: `num ${fmt.direction(row.totalReturn)}` },
                    fmt.signedMoney(row.totalReturn, currency),
                    el("span", { class: "sub", text: fmt.percent(row.totalReturnPercent) })
                );
            const todayCell = row.missing
                ? el("td", { class: "num", text: "—" })
                : el(
                    "td",
                    { class: `num ${fmt.direction(row.dayChange)}` },
                    fmt.signedMoney(row.dayChange, currency),
                    el("span", { class: "sub", text: fmt.percent(row.dayChangePercent) })
                );

            return el(
                "tr",
                {},
                el(
                    "td",
                    {},
                    el("button", { type: "button", class: "link-button", dataset: { symbol: row.symbol }, text: row.symbol }),
                    el("span", { class: "sub muted", text: row.name || "Price unavailable" })
                ),
                el("td", { class: "num", text: fmt.number(row.shares) }),
                el("td", { class: "num", text: fmt.money(row.cost, currency) }),
                el("td", { class: "num", text: row.missing ? "—" : fmt.money(row.price, currency) }),
                el("td", { class: "num", text: row.missing ? "—" : fmt.money(row.value, currency) }),
                todayCell,
                returnCell,
                el("td", {}, el("button", {
                    type: "button",
                    class: "icon-button",
                    dataset: { remove: row.symbol },
                    "aria-label": `Remove ${row.symbol} from portfolio`,
                    text: "✕",
                }))
            );
        }));

        setStatus(
            "portfolioStatus",
            totals.missingCount
                ? `Couldn't load prices for ${totals.missingCount} position(s); totals exclude them.`
                : "Prices refresh automatically every minute.",
            totals.missingCount ? "error" : undefined
        );
    }

    async function refreshPortfolio() {
        if (state.holdings.length === 0) return;
        state.lastRefresh.portfolio = Date.now();
        try {
            const data = await api.quotes([...new Set(state.holdings.map((holding) => holding.symbol))]);
            rememberQuotes(data.quotes);
            renderPortfolio();
            stampUpdated();
        } catch (error) {
            state.lastRefresh.portfolio = 0;
            setStatus("portfolioStatus", `Couldn't refresh prices: ${error.message}`, "error");
        }
    }

    function initPortfolio() {
        state.holdings = loadHoldings();
        renderPortfolio();

        attachCombobox({
            input: $("holdingSymbol"),
            list: $("holdingSuggestions"),
            onSelect: (item) => {
                $("holdingSymbol").value = item.symbol;
                $("holdingShares").focus();
            },
        });

        $("holdingForm").addEventListener("submit", async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const symbol = $("holdingSymbol").value.trim().toUpperCase();
            const shares = Number($("holdingShares").value);
            const costInput = $("holdingCost").value.trim();

            if (!SYMBOL_PATTERN.test(symbol)) return toast("Enter a valid ticker symbol", "error");
            if (!Number.isFinite(shares) || shares <= 0) return toast("Enter a positive number of shares", "error");
            if (costInput !== "" && !(Number(costInput) > 0)) return toast("Buy price must be greater than zero", "error");

            setBusy(form, true);
            try {
                const quote = await lookupQuote(symbol);
                const exists = state.holdings.some((holding) => holding.symbol === quote.symbol);
                if (!exists && state.holdings.length >= MAX_HOLDINGS) {
                    return toast(`Your portfolio is full (${MAX_HOLDINGS} positions)`, "error");
                }

                const cost = costInput === "" ? quote.price : Number(costInput);
                state.holdings = calc.mergeHolding(state.holdings, { symbol: quote.symbol, shares, cost });
                saveHoldings();
                form.reset();
                toast(`Added ${fmt.number(shares)} ${quote.symbol} to your portfolio`);
            } catch (error) {
                toast(`Couldn't add ${symbol}: ${error.message}`, "error");
            } finally {
                setBusy(form, false);
            }
        });

        $("portfolioBody").addEventListener("click", (event) => {
            const open = event.target.closest("[data-symbol]");
            const remove = event.target.closest("[data-remove]");
            if (open) openStock(open.dataset.symbol);
            if (remove) {
                state.holdings = state.holdings.filter((holding) => holding.symbol !== remove.dataset.remove);
                saveHoldings();
            }
        });

        $("portfolioClear").addEventListener("click", () => {
            if (!confirm("Remove all positions from your portfolio?")) return;
            state.holdings = [];
            saveHoldings();
        });
    }

    /* ---------- Compare ---------- */

    let compareRange = "6mo";
    let compareRequest = 0;

    function saveCompare() {
        storage.write(KEYS.compare, state.compare);
    }

    function renderCompareChips() {
        $("compareChips").replaceChildren(...state.compare.map((symbol, index) => el(
            "span",
            { class: "chip" },
            el("span", { class: "swatch", style: `background:${COMPARE_COLORS[index]}` }),
            symbol,
            el("button", {
                type: "button",
                dataset: { remove: symbol },
                "aria-label": `Remove ${symbol} from comparison`,
                text: "✕",
            })
        )));
    }

    // Resolves with the symbols whose data could not be loaded.
    async function loadCompare() {
        const requestId = ++compareRequest;
        renderCompareChips();
        const table = $("compareTable");

        if (state.compare.length === 0) {
            charts.compare.setData({ series: [] });
            table.hidden = true;
            setStatus("compareStatus", "Add two or more tickers to compare their performance.");
            return [];
        }

        setStatus("compareStatus", "Loading comparison…");
        const results = await Promise.allSettled(state.compare.map((symbol) => api.chart(symbol, compareRange)));
        if (requestId !== compareRequest) return [];

        const series = [];
        const failures = [];
        const rows = [];
        results.forEach((result, index) => {
            if (result.status !== "fulfilled") {
                failures.push(state.compare[index]);
                return;
            }
            const { symbol, points, currency } = result.value;
            series.push({ label: symbol, color: COMPARE_COLORS[index], points });
            const change = calc.periodReturn(points);
            if (change) rows.push({ symbol, currency, color: COMPARE_COLORS[index], ...change });
        });

        charts.compare.setData({ series, range: compareRange, mode: "percent", showVolume: false });
        $("compareChart").setAttribute(
            "aria-label",
            `Comparison chart. ${rows.map((row) => `${row.symbol} ${fmt.percent(row.percent)}`).join(", ")}`
        );

        table.hidden = rows.length === 0;
        $("compareBody").replaceChildren(...rows.map((row) => el(
            "tr",
            {},
            el("td", {}, el("span", { class: "swatch", style: `background:${row.color}` }), row.symbol),
            el("td", { class: "num", text: fmt.money(row.first, row.currency) }),
            el("td", { class: "num", text: fmt.money(row.last, row.currency) }),
            el("td", { class: `num ${fmt.direction(row.percent)}`, text: fmt.percent(row.percent) })
        )));

        if (failures.length) {
            setStatus("compareStatus", `Couldn't load ${failures.join(", ")}. Try again or remove it.`, "error");
        } else if (series.length < 2) {
            setStatus("compareStatus", "Add at least one more ticker to compare performance.");
        } else {
            setStatus("compareStatus", `Percent change over ${RANGE_LABELS[compareRange]}, relative to the start of the period.`);
        }
        return failures;
    }

    async function addToCompare(raw) {
        const symbol = raw.trim().toUpperCase();
        if (!SYMBOL_PATTERN.test(symbol)) return toast("Enter a valid ticker symbol", "error");
        if (state.compare.includes(symbol)) return toast(`${symbol} is already in the comparison`);
        if (state.compare.length >= MAX_COMPARE) {
            return toast(`You can compare up to ${MAX_COMPARE} stocks`, "error");
        }

        state.compare = [...state.compare, symbol];
        saveCompare();
        const failures = await loadCompare();
        if (failures.includes(symbol)) {
            state.compare = state.compare.filter((item) => item !== symbol);
            saveCompare();
            toast(`Couldn't find chart data for ${symbol}`, "error");
            await loadCompare();
        }
    }

    function initCompare() {
        const saved = storage.read(KEYS.compare, []);
        state.compare = Array.isArray(saved)
            ? [...new Set(saved.filter((symbol) => typeof symbol === "string" && SYMBOL_PATTERN.test(symbol)))]
                .slice(0, MAX_COMPARE)
            : [];
        renderCompareChips();

        createRangeBar($("compareRanges"), compareRange, (range) => {
            compareRange = range;
            loadCompare();
        });
        attachCombobox({
            input: $("compareInput"),
            list: $("compareSuggestions"),
            onSelect: (item) => {
                $("compareInput").value = "";
                addToCompare(item.symbol);
            },
        });

        $("compareForm").addEventListener("submit", async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            setBusy(form, true);
            try {
                await addToCompare($("compareInput").value);
                $("compareInput").value = "";
            } finally {
                setBusy(form, false);
            }
        });
        $("compareExample").addEventListener("click", () => {
            state.compare = ["AAPL", "MSFT"];
            saveCompare();
            loadCompare();
        });
        $("compareChips").addEventListener("click", (event) => {
            const remove = event.target.closest("[data-remove]");
            if (!remove) return;
            state.compare = state.compare.filter((symbol) => symbol !== remove.dataset.remove);
            saveCompare();
            loadCompare();
        });

        if (state.compare.length) loadCompare();
    }

    /* ---------- Refresh loop and global behavior ---------- */

    function refreshActive(force) {
        const tab = state.activeTab;
        if (!(tab in state.lastRefresh)) return;
        if (!force && Date.now() - state.lastRefresh[tab] < STALE_AFTER_MS) return;
        if (tab === "market") refreshMarket();
        else if (tab === "watchlist") refreshWatchlist();
        else if (tab === "portfolio") refreshPortfolio();
    }

    function initGlobalBehavior() {
        setInterval(() => {
            if (document.visibilityState === "visible") refreshActive(true);
        }, REFRESH_INTERVAL_MS);
        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible") refreshActive(false);
        });

        document.addEventListener("keydown", (event) => {
            if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
            const target = event.target;
            if (target.closest("input, textarea, select, [contenteditable]")) return;
            event.preventDefault();
            $("stockSymbol").focus();
            $("stockSymbol").select();
        });

        $("heatmap").addEventListener("click", (event) => {
            const tile = event.target.closest("[data-symbol]");
            if (tile) openStock(tile.dataset.symbol);
        });
        $("moversList").addEventListener("click", (event) => {
            const mover = event.target.closest("[data-symbol]");
            if (mover) openStock(mover.dataset.symbol);
        });

        // Keep lists in sync when the app is open in more than one browser tab.
        window.addEventListener("storage", (event) => {
            if (event.key === KEYS.watchlist) {
                state.watchlist = loadWatchlist();
                updateWatchToggle();
                renderWatchlist();
            } else if (event.key === KEYS.portfolio) {
                state.holdings = loadHoldings();
                renderPortfolio();
            }
        });
    }

    attachCombobox({
        input: $("stockSymbol"),
        list: $("searchSuggestions"),
        onSelect: (item) => openStock(item.symbol),
    });
    initPreferences();
    initQuote();
    initTabs();
    initWatchlist();
    initPortfolio();
    initCompare();
    initGlobalBehavior();
    refreshMarket();
})();
