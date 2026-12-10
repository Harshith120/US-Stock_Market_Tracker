# US Stock Market Tracker

A simple full-stack stock tracker built with Node.js, Express, and vanilla JavaScript. Search for a company name or ticker symbol to view the latest available quote and market information through Yahoo Finance.

## Features

- Search by company name or ticker symbol
- View current price, change, percentage change, and market state
- Display opening price, daily high/low, and trading volume
- Responsive interface
- Interactive price chart (1D–5Y) with hover tooltip
- Autocomplete search and `/` keyboard shortcut
- Market overview: indices, sector heatmap, mood gauge, top movers
- Watchlist, imaginary portfolio simulator, and side-by-side stock comparison
- Dark mode, compact density, and abbreviated numbers
- Watchlist, portfolio, and preferences are stored only in your browser (`localStorage`)
- Node.js proxy endpoints for Yahoo Finance requests

## Tech Stack

- HTML, CSS, and JavaScript
- Node.js
- Express
- Axios
- dotenv
- Node.js test runner

## Prerequisites

- Node.js 18 or newer
- npm

## Setup

1. Clone the repository:

   ```bash
   git clone https://github.com/Harshith120/US-Stock_Market_Tracker.git
   cd US-Stock_Market_Tracker
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Create the local environment file:

   ```bash
   cp .env.example .env
   ```

   Update `.env` if needed. The default server port is `5000`.

4. Start the application:

   ```bash
   npm start
   ```

5. Open <http://localhost:5000> in a browser.

For automatic server restarts during development:

```bash
npm run dev
```

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `PORT` | No | `5000` | Port used by the Express server |

## Configuration

The frontend uses `public/js/config.js` to configure the backend URL:

```js
window.APP_CONFIG = {
    API_BASE_URL: ""
};
```

The config uses the same origin when Express serves both the frontend and API, and automatically targets `http://localhost:5000` when the frontend is opened from a local preview such as VS Code Live Server. When deploying the frontend and backend separately, set `API_BASE_URL` to the backend URL. Do not commit secrets in `config.js`.

## Testing

Run the test suite with:

```bash
npm test
```

## API Endpoints

- `GET /api/getStockSymbol/:company` — resolves a company name to a ticker symbol
- `GET /api/getStockData/:symbol` — returns quote data for a ticker symbol
- `GET /api/search?q=` — autocomplete suggestions (stocks, ETFs, indices; max 8)
- `GET /api/getChart/:symbol?range=1d|5d|1mo|6mo|1y|5y` — price history points
- `GET /api/quotes?symbols=A,B` — lightweight batch quotes (max 25 symbols)

Responses from the new endpoints are cached briefly in memory, `/api` is limited to 300 requests per minute per client, and only the frontend files are served statically.

## Project Structure

```text
.
├── public/                  # Frontend (served by Express)
│   ├── index.html           # Application interface
│   ├── css/
│   │   └── features.css     # Feature styles, dark mode
│   └── js/
│       ├── config.js        # Frontend backend URL configuration
│       ├── app.js           # Core search and quote flow
│       ├── calc.js          # Portfolio, return and market-mood calculations
│       ├── chart.js         # Dependency-free canvas chart
│       └── features.js      # Tabs, watchlist, portfolio, compare, preferences
├── src/
│   └── server.js            # Express server and Yahoo Finance proxy
├── tests/
│   ├── app.test.js          # Frontend config/fetch tests
│   ├── calc.test.js         # Calculation tests
│   └── server.test.js       # API tests
├── package.json             # Scripts and dependencies
└── .env.example             # Example environment variables
```

## Data Source

Stock data is retrieved from Yahoo Finance public endpoints. Quotes may be delayed or temporarily unavailable, and Yahoo Finance may rate-limit requests.

## License

No license is currently specified for this repository.
