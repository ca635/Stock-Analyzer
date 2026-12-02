// Per-row flag colour for the dashboard tables.
//
//   green   - metric sits at or near the strong end of its range
//   yellow  - middle of the range / mixed
//   red     - at or near the weak end
//   neutral - a descriptive figure (raw balance-sheet value, price, date) or
//             no data: no good/bad judgement applies
//
// Wherever a metric maps to a scoring band, the flag is derived from the SAME
// sector-adjusted band the category score uses, so the flag and the category
// score always tell a consistent story.

import { BASE_BANDS } from "./sectorBands.js";

// metric display name -> { key: sectorBands key, dir }
const BAND_METRICS = {
  "P/E Ratio": { key: "pe", dir: "lower" },
  "Forward P/E": { key: "forwardPe", dir: "lower" },
  "Price-to-Sales": { key: "ps", dir: "lower" },
  "Price-to-Book": { key: "pb", dir: "lower" },
  "PEG Ratio": { key: "peg", dir: "lower" },
  "Gross Margin": { key: "grossMargin", dir: "higher" },
  "Operating Margin": { key: "operatingMargin", dir: "higher" },
  "Net Profit Margin": { key: "netMargin", dir: "higher" },
  "Return on Equity": { key: "roe", dir: "higher" },
  ROE: { key: "roe", dir: "higher" },
  "Return on Assets": { key: "roa", dir: "higher" },
  ROA: { key: "roa", dir: "higher" },
  "Revenue Growth YoY": { key: "revenueGrowthYoy", dir: "higher" },
  "Revenue Growth 3Y CAGR": { key: "revenueGrowth3Y", dir: "higher" },
  "EPS Growth YoY": { key: "epsGrowthYoy", dir: "higher" },
  "EPS Growth 3Y CAGR": { key: "epsGrowth3Y", dir: "higher" },
  "Current Ratio": { key: "currentRatio", dir: "higher" },
  "Working Capital Ratio": { key: "currentRatio", dir: "higher" },
  "Debt-to-Equity": { key: "debtEquity", dir: "lower" },
  "YTD Return": { key: "ytdReturn", dir: "higher" },
  "1-Year Return": { key: "oneYearReturn", dir: "higher" },
  "Dividend Yield": { key: "dividendYield", dir: "higher" },
  "Dividend Growth Rate": { key: "dividendGrowth5Y", dir: "higher" },
  "Dividend Growth": { key: "dividendGrowth5Y", dir: "higher" },
};

// Descriptive rows: a colour judgement does not apply.
const NEUTRAL_METRICS = new Set([
  "Cash and Cash Equivalents", "Total Assets", "Total Liabilities", "Total Debt", "Net Debt",
  "Shareholders' Equity", "Current Assets", "Current Liabilities", "Working Capital",
  "Revenue", "Gross Profit", "Operating Income", "Net Income", "EPS",
  "Operating Cash Flow", "Capital Expenditures", "Free Cash Flow",
  "Current Price", "Previous Close", "52-Week High", "52-Week Low",
  "Trading Volume", "Average Volume", "Relative Volume", "Beta", "Asset Turnover",
  "50-Day Moving Average", "200-Day Moving Average",
  "Annual Dividend Per Share", "Ex-Dividend Date", "Payment Date", "Dividend Frequency",
]);

// Bespoke thresholds (green-at, yellow-at) for metrics without a sector band.
const CUSTOM_RULES = {
  "EV/EBITDA": ["lower", 15, 30],
  "Free Cash Flow Yield": ["higher", 4, 1],
  "Quick Ratio": ["higher", 1, 0.7],
  "Debt-to-Assets": ["lower", 45, 65],
  "Net Debt / EBITDA": ["lower", 2.5, 4],
  "Interest Coverage": ["higher", 5, 2],
  ROIC: ["higher", 12, 5],
  "Return on Invested Capital": ["higher", 12, 5],
  "EBITDA Margin": ["higher", 15, 5],
  "Free Cash Flow Margin": ["higher", 8, 2],
  "Earnings Quality": ["higher", 1, 0.7],
  "Cash Conversion": ["higher", 80, 40],
  "Net Income Growth": ["higher", 5, -5],
  "EBITDA Growth": ["higher", 5, -5],
  "Free Cash Flow Growth": ["higher", 5, -10],
  "Book Value Growth": ["higher", 3, -3],
  "Margin Expansion / Compression": ["higher", 0, -2],
  "3-Year Return": ["higher", 10, -15],
  "5-Year Return": ["higher", 20, -20],
  "Daily Change %": ["higher", 0, -3],
  "Distance from 52-Week High": ["higher", -10, -25],
  "Distance from 52-Week Low": ["higher", 15, 3],
  Volatility: ["lower", 30, 50],
  "Price vs 50-Day Moving Average": ["higher", 0, -8],
  "Price vs 200-Day Moving Average": ["higher", 0, -12],
  "Payout Ratio": ["lower", 65, 90],
  "Free Cash Flow Payout Ratio": ["lower", 70, 100],
  "Years of Dividend Growth": ["higher", 10, 3],
  // bank-specific (see bankMetrics.js)
  "Net Interest Margin (est.)": ["higher", 2.5, 1.8],
  "Efficiency Ratio": ["lower", 58, 68],
  "Cost of Risk": ["lower", 0.6, 1.2],
  "Allowance Coverage": ["higher", 1.5, 1.0],
  "Nonperforming Loans": ["lower", 1, 2.5],
  "Loan-to-Deposit Ratio": ["lower", 90, 100],
  "Tangible Equity / Assets": ["higher", 7, 5],
  "Price-to-Tangible-Book": ["lower", 1.8, 3],
  // investment banks and brokers run with more leverage and pay out more in compensation
  "Efficiency Ratio (broker-dealer)": ["lower", 65, 75],
  "Tangible Equity / Assets (broker-dealer)": ["higher", 4, 2.5],
};

const TONE_LABEL = {
  green: "strong",
  yellow: "mid-range",
  red: "weak",
  neutral: "not rated",
};

export function flagForMetric(metric, value, bands = {}, sector, peerPhrase) {
  return flagDetail(metric, value, bands, sector, peerPhrase).flag;
}

// Returns { flag, reason } — `reason` is a short sentence for the hover tooltip,
// written in terms of this company's sector so the judgement is transparent.
export function flagDetail(metric, value, bands = {}, sector, peerPhrase) {
  const where = peerPhrase || (sector && sector !== "Broad market" ? `the ${sector} range` : "the broad-market range");

  if (value === undefined || value === null || value === "" || value === "N/A") {
    return { flag: "neutral", reason: `${metric}: no data available, so it is not rated.` };
  }
  if (typeof value === "string" && /^no dividend/i.test(value.trim())) {
    return { flag: "neutral", reason: `${metric}: no dividend, so it is not rated.` };
  }
  if (NEUTRAL_METRICS.has(metric)) {
    return { flag: "neutral", reason: `${metric}: a reference figure — shown for context, not scored.` };
  }

  if (metric === "Dividend Safety Signal") {
    const ok = typeof value === "string" && /detected/i.test(value);
    return {
      flag: ok ? "green" : "neutral",
      reason: ok ? "A dividend history was detected from a live source." : "No live dividend signal — not rated.",
    };
  }
  if (metric === "RSI") {
    const rsi = parseMetricNumber(value);
    if (!Number.isFinite(rsi)) return { flag: "neutral", reason: "RSI: unavailable." };
    const extended = rsi >= 70 || rsi <= 30;
    return {
      flag: extended ? "yellow" : "green",
      reason: extended
        ? `RSI ${round(rsi)} is ${rsi >= 70 ? "overbought" : "oversold"} (outside 30–70) — momentum is stretched.`
        : `RSI ${round(rsi)} sits in the healthy 30–70 band.`,
    };
  }

  const number = parseMetricNumber(value);

  const bandMeta = BAND_METRICS[metric];
  if (bandMeta) {
    const isSectorBand = bands[bandMeta.key] !== undefined;
    const pair = isSectorBand ? bands[bandMeta.key] : BASE_BANDS[bandMeta.key];
    if (pair === null) {
      return { flag: "neutral", reason: `${metric}: not a meaningful measure for ${sector || "this"} companies.` };
    }
    if (!pair || !Number.isFinite(number)) {
      return { flag: "neutral", reason: `${metric}: cannot be rated from the current value.` };
    }
    const score = bandScore(number, bandMeta.dir, pair);
    const flag = flagFromScore(score);
    const lo = tidy(Math.min(pair[0], pair[1]));
    const hi = tidy(Math.max(pair[0], pair[1]));
    return {
      flag,
      reason: `${metric} ${value}: ${TONE_LABEL[flag]} for ${where} `
        + `(${bandMeta.dir === "higher" ? "higher is better" : "lower is better"}; typical band ${lo}–${hi}).`,
    };
  }

  const rule = CUSTOM_RULES[metric];
  if (rule) {
    if (!Number.isFinite(number)) return { flag: "neutral", reason: `${metric}: cannot be rated from the current value.` };
    const flag = band(number, rule[0], rule[1], rule[2]);
    return {
      flag,
      reason: `${metric} ${value}: ${TONE_LABEL[flag]} `
        + `(${rule[0] === "higher" ? "higher is better" : "lower is better"}; `
        + `${rule[0] === "higher" ? `green ≥ ${rule[1]}, red < ${rule[2]}` : `green ≤ ${rule[1]}, red > ${rule[2]}`}).`,
    };
  }

  return { flag: "neutral", reason: `${metric}: not scored.` };
}

function tidy(n) {
  const abs = Math.abs(n);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  return Number(n.toFixed(digits));
}

function round(n) {
  return Math.round(n * 10) / 10;
}

// 0-100 sub-score from a [a, b] band, matching scoringEngine semantics:
// higher-is-better -> a is the 0 anchor, b the 100 anchor; lower-is-better -> reversed.
function bandScore(value, dir, [a, b]) {
  const raw = dir === "higher" ? ((value - a) / (b - a)) * 100 : ((b - value) / (b - a)) * 100;
  return Math.max(0, Math.min(100, raw));
}

function flagFromScore(score) {
  if (score >= 60) return "green";
  if (score >= 22) return "yellow";
  return "red";
}

function band(value, dir, green, yellow) {
  if (dir === "higher") {
    if (value >= green) return "green";
    if (value >= yellow) return "yellow";
    return "red";
  }
  if (value <= green) return "green";
  if (value <= yellow) return "yellow";
  return "red";
}

export function parseMetricNumber(value) {
  if (typeof value === "number") return value;
  const text = String(value ?? "").trim().replace(/,/g, "");
  const match = text.match(/\d+(?:\.\d+)?/);
  if (!match) return NaN;
  const negative = /^[-\u2212(]/.test(text) || /^\$\s*-/.test(text);
  let number = Number(match[0]) * (negative ? -1 : 1);
  if (/T\b/i.test(text)) number *= 1e12;
  else if (/B\b/i.test(text)) number *= 1e9;
  else if (/M\b/i.test(text)) number *= 1e6;
  else if (/K\b/i.test(text)) number *= 1e3;
  return number;
}

// ---- Scores: the same bands that colour a row also give it a 0-100 score ----
export const FLAG_SCORE = { green: 85, yellow: 50, red: 15 };

function ruleScore(value, dir, green, yellow) {
  const span = Math.abs(green - yellow) || 1;
  const toGreen = dir === "higher" ? value - green : green - value; // >= 0: in the green zone
  const toYellow = dir === "higher" ? value - yellow : yellow - value; // >= 0: at least yellow
  if (toGreen >= 0) return Math.min(100, 60 + 40 * (toGreen / span));
  if (toYellow >= 0) return 22 + 38 * (toYellow / span);
  return Math.max(0, 22 * (1 + toYellow / span));
}

// 0-100 score for a metric value, or null when the metric has no numeric rule (or no data).
// 60 and 22 line up with the green / yellow / red cut-offs used for the colours.
export function ratingScore(metric, value, bands = {}) {
  if (value === undefined || value === null || value === "" || value === "N/A" || /^not applicable/i.test(String(value))) return null;
  const number = parseMetricNumber(value);
  if (!Number.isFinite(number)) return null;

  const meta = BAND_METRICS[metric];
  if (meta) {
    const pair = bands[meta.key] !== undefined ? bands[meta.key] : BASE_BANDS[meta.key];
    if (!pair) return null;
    return Math.round(bandScore(number, meta.dir, pair));
  }
  const rule = CUSTOM_RULES[metric];
  if (rule) return Math.round(ruleScore(number, rule[0], rule[1], rule[2]));
  return null;
}
