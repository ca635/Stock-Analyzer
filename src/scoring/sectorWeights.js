// Category weights by sector. The user's sector table (8 columns) is kept as the source of
// truth; the model folds it into five scored categories plus Data Quality:
//
//   Fundamentals  = Profitability + Growth + Balance Sheet + Income   (their weights added up)
//   Valuation, Price Momentum, Analyst & Sentiment  = the matching columns
//   Risk          = a new category with its own weight (default 10%)
//
// Every default row totals 100%. The user can still re-weight any sector by hand.

// The scored categories, in display order.
export const CATEGORY_ORDER = [
  "Fundamentals",
  "Valuation",
  "Price Momentum",
  "Analyst & Sentiment",
  "Risk",
  "Data Quality Adjustment",
];

// One line each, shown under every category everywhere in the app.
export const CATEGORY_INFO = {
  Fundamentals: {
    short: "Fundamentals",
    measures: "How profitable, fast-growing, financially sturdy and income-generating the business is.",
  },
  Valuation: {
    short: "Valuation",
    measures: "Whether the share price looks cheap or expensive compared with similar companies.",
  },
  "Price Momentum": {
    short: "Price momentum",
    measures: "Whether the stock's recent price trend is healthy (moving averages, RSI, distance from its high).",
  },
  "Analyst & Sentiment": {
    short: "Analysts & sentiment",
    measures: "What Wall Street expects: analyst ratings, price targets, estimate changes, earnings surprises and news.",
  },
  Risk: {
    short: "Risk",
    measures: "How bumpy or fragile the stock looks (price swings, market sensitivity, short selling, debt). Shown as a safety score: the safer the stock, the higher the score.",
  },
  "Data Quality Adjustment": {
    short: "Data quality",
    measures: "How complete and trustworthy the data behind the score is. Off (0%) unless you turn it on.",
  },
};

// The detailed sub-scores that make up Fundamentals.
export const FUNDAMENTAL_PARTS = [
  "Profitability / Quality",
  "Growth",
  "Balance Sheet / Fundamentals",
  "Income / Dividends",
];

// What each category is made of. Every sub-component has its own weight, expressed as a
// percentage OF ITS CATEGORY (they are normalised, so they don't have to total 100).
export const SUB_COMPONENTS = {
  Fundamentals: [
    { key: "Profitability / Quality", label: "Profitability", hint: "margins and returns" },
    { key: "Growth", label: "Growth", hint: "sales and earnings growth" },
    { key: "Balance Sheet / Fundamentals", label: "Balance sheet", hint: "debt, interest cover, cash, equity" },
    { key: "Cash Flow", label: "Cash flow", hint: "free cash flow, cash conversion, capex" },
    { key: "Income / Dividends", label: "Income", hint: "dividend yield, growth and safety" },
  ],
  Valuation: [
    { key: "pe", label: "P/E", hint: "price vs earnings" },
    { key: "forwardPe", label: "Forward P/E", hint: "price vs expected earnings" },
    { key: "ps", label: "Price / sales", hint: "price vs revenue" },
    { key: "pb", label: "Price / book", hint: "price vs net assets" },
    { key: "peg", label: "PEG", hint: "P/E relative to growth" },
    { key: "evEbitda", label: "EV / EBITDA", hint: "whole-company price vs operating profit" },
    { key: "fcfYield", label: "Free cash flow yield", hint: "cash generated vs market value" },
    { key: "ptbv", label: "Price / tangible book", hint: "banks: price vs tangible net worth" },
  ],
  "Price Momentum": [
    { key: "ytd", label: "Year-to-date return", hint: "performance this year" },
    { key: "oneYear", label: "1-year return", hint: "performance over 12 months" },
    { key: "trend", label: "Technical trend", hint: "moving averages, RSI, distance from high" },
  ],
  "Analyst & Sentiment": [
    { key: "ratings", label: "Analyst ratings", hint: "Buy = 100, Hold = 40, Sell = 0" },
    { key: "targets", label: "Price targets", hint: "average target vs price" },
    { key: "revisions", label: "Estimate revisions", hint: "analysts raising or cutting forecasts" },
    { key: "surprises", label: "Earnings surprises", hint: "beats vs misses" },
    { key: "news", label: "News flow", hint: "recent headline volume" },
  ],
  Risk: [
    { key: "volatility", label: "Price swings", hint: "yearly volatility" },
    { key: "beta", label: "Market sensitivity", hint: "beta" },
    { key: "short", label: "Short interest", hint: "investors betting against it" },
    { key: "balance", label: "Balance sheet", hint: "debt and liquidity" },
    { key: "liquidity", label: "Trading volume", hint: "how easily shares trade" },
    { key: "coverage", label: "Interest cover", hint: "profit vs interest owed" },
  ],
};

// Flat key used in the weight map: "Fundamentals::Growth".
export const subKey = (category, key) => `${category}::${key}`;
export const SUB_KEYS = Object.entries(SUB_COMPONENTS).flatMap(([category, list]) => list.map((s) => subKey(category, s.key)));
export const ALL_WEIGHT_KEYS = [...CATEGORY_ORDER, ...SUB_KEYS];

// Default split inside each category (percent of the category).
function defaultSubWeights(key) {
  const sector = sectorOf(key);
  const kind = kindOf(key);
  const out = {};
  // Fundamentals follows the sector's own emphasis (the user's table), with 15% carved out for
  // cash flow because cash generation is something almost every investor wants checked.
  const mix = fundamentalMix(key);
  const base = FUNDAMENTAL_PARTS.map((name) => Math.round(mix[name] * 85));
  const parts = [base[0], base[1], base[2], 15, base[3]];
  parts[parts.indexOf(Math.max(...parts))] += 100 - parts.reduce((s, v) => s + v, 0);
  SUB_COMPONENTS.Fundamentals.forEach((c, i) => { out[subKey("Fundamentals", c.key)] = parts[i]; });

  // Valuation: yardsticks that suit the kind of company.
  //                       P/E  fwd  P/S  P/B  PEG  EV/EBITDA  FCF yield  P/TBV (banks)
  const valuation =
    sector === "Financials"
      ? ({
          bank: [25, 15, 5, 10, 10, 0, 0, 35],
          capitalMarkets: [30, 20, 5, 10, 5, 0, 0, 30],
          insurance: [30, 20, 10, 30, 10, 0, 0, 0],
          assetManager: [25, 20, 10, 5, 10, 15, 15, 0],
          payments: [20, 20, 15, 5, 15, 15, 10, 0],
          exchange: [25, 20, 10, 5, 10, 15, 15, 0],
        }[kind] || [25, 15, 5, 10, 10, 0, 0, 35])
    : ["Information Technology", "Communication Services", "Health Care", "Consumer Discretionary"].includes(sector) ? [20, 20, 15, 5, 15, 15, 10, 0]
    : ["Energy", "Materials", "Industrials"].includes(sector) ? [15, 10, 5, 10, 5, 30, 25, 0]
    : [20, 15, 10, 10, 10, 20, 15, 0];
  SUB_COMPONENTS.Valuation.forEach((c, i) => { out[subKey("Valuation", c.key)] = valuation[i]; });

  const fixed = {
    "Price Momentum": [33, 33, 34],
    "Analyst & Sentiment": [30, 30, 13, 13, 14],
    Risk: [30, 14, 14, 14, 14, 14], // roughly the worst-case risk points each factor can add: 4 / 2 / 2 / 2 / 2 / 2
  };
  for (const [category, weights] of Object.entries(fixed)) {
    SUB_COMPONENTS[category].forEach((s, i) => { out[subKey(category, s.key)] = weights[i]; });
  }
  return out;
}

export const DEFAULT_RISK_WEIGHT = 10;
import { KIND_LABEL } from "./financialKind.js";

// Risk tolerance: how much say Risk gets in the main score. Every other category is scaled
// up or down in proportion, so each sector keeps its own emphasis and the row still totals 100.
export const RISK_TOLERANCE = {
  low: { label: "Low", hint: "cautious: risk counts a lot", riskWeight: 25 },
  medium: { label: "Medium", hint: "balanced (default)", riskWeight: DEFAULT_RISK_WEIGHT },
  high: { label: "High", hint: "comfortable with swings: risk counts little", riskWeight: 5 },
};

// Source table. Column order: Valuation, Profitability, Growth, Balance Sheet, Momentum,
// Sentiment, Income, Data Quality.
const SECTOR_ROWS = {
  "Information Technology":  [20, 25, 30, 10, 10, 5, 0, 0],
  "Communication Services":  [20, 25, 25, 15, 10, 5, 0, 0],
  "Consumer Discretionary":  [25, 20, 25, 15, 10, 5, 0, 0],
  "Consumer Staples":        [25, 25, 10, 20, 5, 5, 10, 0],
  Energy:                    [25, 20, 10, 25, 10, 5, 5, 0],
  Financials:                [25, 25, 10, 25, 5, 5, 5, 0],
  "Health Care":             [20, 25, 25, 20, 5, 5, 0, 0],
  Industrials:               [25, 25, 15, 20, 10, 5, 0, 0],
  Materials:                 [25, 20, 10, 25, 10, 5, 5, 0],
  "Real Estate":             [25, 20, 10, 25, 5, 5, 10, 0],
  Utilities:                 [25, 20, 10, 25, 5, 5, 10, 0],
};

// Used when the sector can't be identified.
const BROAD_MARKET_ROW = [25, 20, 15, 15, 10, 5, 5, 5];

// A weight key is a sector, or "Financials:<kind>" for a kind of financial company with its own defaults.
const sectorOf = (key) => String(key || "").split(":")[0];
const kindOf = (key) => String(key || "").split(":")[1] || null;

function rowFor(key) {
  return SECTOR_ROWS[sectorOf(key)] || BROAD_MARKET_ROW;
}

export function hasSectorWeights(key) {
  return Boolean(SECTOR_ROWS[sectorOf(key)]);
}

// How Fundamentals blends its four sub-scores (shares sum to 1). This follows the sector's
// own emphasis, e.g. growth matters most for tech, balance sheet and income for utilities.
export function fundamentalMix(sector) {
  const [, prof, growth, bal, , , inc] = rowFor(sector);
  const parts = [prof, growth, bal, inc];
  const total = parts.reduce((s, v) => s + v, 0);
  const shares = total > 0 ? parts.map((v) => v / total) : parts.map(() => 0.25);
  return Object.fromEntries(FUNDAMENTAL_PARTS.map((name, i) => [name, shares[i]]));
}

export function weightsForSector(sector, tolerance = "medium") {
  const [val, prof, growth, bal, mom, sent, inc, dq] = rowFor(sector);
  const riskWeight = (RISK_TOLERANCE[tolerance] || RISK_TOLERANCE.medium).riskWeight;
  // Risk takes (or gives back) its share proportionally from everything else, so each row still totals 100.
  const scale = (100 - riskWeight - dq) / (100 - dq);
  const fundamentals = Math.round((prof + growth + bal + inc) * scale);
  const valuation = Math.round(val * scale);
  const momentum = Math.round(mom * scale);
  const sentiment = Math.round(sent * scale);
  const weights = {
    Fundamentals: fundamentals,
    Valuation: valuation,
    "Price Momentum": momentum,
    "Analyst & Sentiment": sentiment,
    Risk: riskWeight,
    "Data Quality Adjustment": dq,
  };
  // Rounding can leave the row a point or two off 100; settle it on Fundamentals.
  const off = 100 - Object.values(weights).reduce((s, v) => s + v, 0);
  weights.Fundamentals += off;
  return { ...weights, ...defaultSubWeights(sector) };
}

export function weightPresetLabel(key, tolerance = "medium") {
  const sector = sectorOf(key);
  const kind = kindOf(key);
  const base = hasSectorWeights(key)
    ? `${sector}${kind && KIND_LABEL[kind] ? ` (${KIND_LABEL[kind]})` : ""} default weights`
    : "Standard default weights";
  return tolerance === "medium" ? base : `${base}, ${(RISK_TOLERANCE[tolerance] || RISK_TOLERANCE.medium).label.toLowerCase()} risk tolerance`;
}
