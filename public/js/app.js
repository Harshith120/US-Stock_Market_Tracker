
// Configure backend URL
const API_BASE_URL = (window.APP_CONFIG?.API_BASE_URL || "").replace(/\/+$/, "");

async function fetchJson(path) {
    const response = await fetch(`${API_BASE_URL}${path}`);
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        throw new Error(data.error || `Request failed with status ${response.status}`);
    }

    return data;
}

const loadListeners = [];

async function fetchStock(symbolOverride) {
    const input = document.getElementById("stockSymbol");
    const knownSymbol = typeof symbolOverride === "string" ? symbolOverride : "";
    const companyName = knownSymbol || input.value.trim();
    if (!companyName) return alert("Please enter a stock name!");

    try {
        let symbol = knownSymbol;
        if (!symbol) {
            const symbolData = await fetchJson(
                `/api/getStockSymbol/${encodeURIComponent(companyName)}`
            );

            if (!symbolData.symbol) {
                alert("Stock not found. Please enter a valid stock name.");
                return;
            }
            symbol = symbolData.symbol;
        }

        const stockData = await fetchJson(
            `/api/getStockData/${encodeURIComponent(symbol)}`
        );
        updateUI(stockData);
        document.getElementById("stockError").hidden = true;
        loadListeners.forEach((listener) => listener(stockData));
    } catch (error) {
        console.error("Error fetching stock data:", error);
        const errorElement = document.getElementById("stockError");
        errorElement.textContent = error.message || "Failed to fetch stock data.";
        errorElement.hidden = false;
    }
}

function updateUI(data) {
    document.getElementById("stockName").innerText = `${data.name}`;
    document.getElementById("stockPrice").innerText =
        `💰 ${data.currency} ${data.price.toFixed(2)}`;

    const changeText =
        `${data.change.toFixed(2)} (${data.percentChange.toFixed(2)}%)`;

    document.getElementById("stockChange").innerText = `Change: ${changeText}`;
    document.getElementById("stockChange").style.color =
        data.change >= 0 ? "green" : "red";

    document.getElementById("marketState").innerText =
        `Market State: ${data.marketState}`;

    document.getElementById("stockOpen").innerText =
        `Open: ${data.currency} ${data.open?.toFixed(2) || "N/A"}`;

    document.getElementById("stockHighLow").innerText =
        `High: ${data.currency} ${data.high?.toFixed(2) || "N/A"} | Low: ${data.currency} ${data.low?.toFixed(2) || "N/A"}`;

    document.getElementById("stockVolume").innerText =
        `Volume: ${data.volume?.toLocaleString() || "N/A"}`;
}

window.fetchStock = fetchStock;
window.StockApp = {
    fetchJson,
    fetchStock,
    onLoad: (listener) => loadListeners.push(listener),
};
