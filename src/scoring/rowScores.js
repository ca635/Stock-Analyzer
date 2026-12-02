// Turns the rated rows on the data tabs into the model's sub-scores.
//
// The colours on the tabs and the scores behind the headline number come from ONE source: every
// row is scored with the same sector/peer band that decides its colour (see flags.js), and those
// row scores are averaged into the ingredients of each category. A row can't look green on the
// tab and still drag the score down, or the other way round.

import { ratingScore, FLAG_SCORE } from "./flags.js";
import { BALANCE_SHEET_BUSINESS } from "./financialKind.js";

const NO_DATA = new Set(["N/A", "", "Not applicable"]);

// [tab, row] pairs behind each ingredient.
export const ROW_SPEC = {
  Fundamentals: {
    "Profitability / Quality": [
      ["profitability", "Gross Margin"],
      ["profitability", "Operating Margin"],
      ["profitability", "Net Profit Margin"],
      ["profitability", "EBITDA Margin"],
      ["profitability", "Return on Equity"],
      ["profitability", "Return on Assets"],
      ["profitability", "Return on Invested Capital"],
      ["ratios", "Asset Turnover"],
      ["profitability", "Net Interest Margin (est.)"],
      ["profitability", "Efficiency Ratio"],
      ["profitability", "Efficiency Ratio (broker-dealer)"],
    ],
    Growth: [
      ["growth", "Revenue Growth YoY"],
      ["growth", "Revenue Growth 3Y CAGR"],
      ["growth", "EPS Growth YoY"],
      ["growth", "EPS Growth 3Y CAGR"],
      ["growth", "Net Income Growth"],
      ["growth", "EBITDA Growth"],
      ["growth", "Free Cash Flow Growth"],
      ["growth", "Book Value Growth"],
      ["growth", "Margin Expansion / Compression"],
    ],
    "Balance Sheet / Fundamentals": [
      ["ratios", "Current Ratio"],
      ["ratios", "Quick Ratio"],
      ["ratios", "Debt-to-Equity"],
      ["ratios", "Debt-to-Assets"],
      ["ratios", "Net Debt / EBITDA"],
      ["ratios", "Interest Coverage"],
      ["fundamentals", "Cash and Cash Equivalents"],
      ["fundamentals", "Total Liabilities"],
      ["fundamentals", "Shareholders' Equity"],
      ["fundamentals", "Working Capital"],
      ["fundamentals", "Cost of Risk"],
      ["fundamentals", "Allowance Coverage"],
      ["fundamentals", "Nonperforming Loans"],
      ["fundamentals", "Loan-to-Deposit Ratio"],
      ["fundamentals", "Tangible Equity / Assets"],
      ["fundamentals", "Tangible Equity / Assets (broker-dealer)"],
    ],
    "Cash Flow": [
      ["profitability", "Free Cash Flow Margin"],
      ["profitability", "Cash Conversion"],
      ["profitability", "Earnings Quality"],
      ["fundamentals", "Capital Expenditures"],
    ],
    "Income / Dividends": [
      ["income", "Dividend Yield"],
      ["income", "Dividend Growth Rate"],
      ["income", "Payout Ratio"],
      ["income", "Free Cash Flow Payout Ratio"],
      ["income", "Years of Dividend Growth"],
    ],
  },
  Valuation: {
    pe: [["ratios", "P/E Ratio"]],
    forwardPe: [["ratios", "Forward P/E"]],
    ps: [["ratios", "Price-to-Sales"]],
    pb: [["ratios", "Price-to-Book"]],
    peg: [["ratios", "PEG Ratio"]],
    evEbitda: [["ratios", "EV/EBITDA"]],
    fcfYield: [["ratios", "Free Cash Flow Yield"]],
    ptbv: [["ratios", "Price-to-Tangible-Book"]],
  },
  "Price Momentum": {
    ytd: [["priceMetrics", "YTD Return"]],
    oneYear: [["priceMetrics", "1-Year Return"]],
  },
};

// Rows whose colour comes from a rule that is not a plain band; they score from the colour.
const SCORED_BY_COLOUR = new Set([
  "Cash and Cash Equivalents", "Total Liabilities", "Shareholders' Equity", "Working Capital",
  "Capital Expenditures", "Asset Turnover",
]);

// Solvency and cash-flow groups: one very weak reading counts extra, because a company is only
// as safe as its weakest link (negative equity, interest not covered, cash burn).
const WEAKEST_LINK = new Set(["Balance Sheet / Fundamentals", "Cash Flow"]);

// Not meaningful for banks and insurers (their "debt" is their funding, they have no cost of goods or
// capex in the usual sense), so they are left out of the score rather than scored as zero.
const SKIPPED_FOR_FINANCIALS = new Set([
  "Gross Margin", "EBITDA Margin", "Return on Invested Capital", "Asset Turnover", "EBITDA Growth", "Free Cash Flow Growth",
  "Current Ratio", "Quick Ratio", "Debt-to-Equity", "Debt-to-Assets", "Net Debt / EBITDA", "Interest Coverage",
  "Cash and Cash Equivalents", "Working Capital", "Free Cash Flow Margin", "Cash Conversion", "Earnings Quality",
  "Capital Expenditures", "EV/EBITDA", "Free Cash Flow Yield", "Free Cash Flow Payout Ratio",
]);

function rowScore(tabs, bands, tab, metric, skipGeneral) {
  if (skipGeneral && SKIPPED_FOR_FINANCIALS.has(metric)) return null;
  const row = (tabs?.[tab] || []).find((r) => r.metric === metric);
  if (!row || row.value == null || NO_DATA.has(String(row.value).trim())) return null;
  const numeric = ratingScore(metric, row.value, bands);
  if (numeric !== null) return numeric;
  if (SCORED_BY_COLOUR.has(metric) && FLAG_SCORE[row.flag] !== undefined) return FLAG_SCORE[row.flag];
  return null;
}

function combine(key, scores) {
  const usable = scores.filter(Number.isFinite);
  if (!usable.length) return null;
  const average = usable.reduce((t, s) => t + s, 0) / usable.length;
  if (WEAKEST_LINK.has(key) && usable.length >= 3) return Math.round(0.8 * average + 0.2 * Math.min(...usable));
  return Math.round(average);
}

// { Fundamentals: [{key, score}], Valuation: [...], "Price Momentum": [...] } or null without tabs.
export function subScoresFromRows(analysis) {
  const tabs = analysis?.tabs;
  if (!tabs) return null;
  const bands = analysis.scoringProfile?.bands || {};
  const skipGeneral = BALANCE_SHEET_BUSINESS.has(analysis.scoringProfile?.financialKind);
  const out = {};
  for (const [category, groups] of Object.entries(ROW_SPEC)) {
    out[category] = Object.entries(groups).map(([key, rows]) => ({
      key,
      score: combine(key, rows.map(([tab, metric]) => rowScore(tabs, bands, tab, metric, skipGeneral))),
    }));
  }
  // The technical trend is not a table row; keep the one computed from the price history.
  const trend = analysis.subScores?.["Price Momentum"]?.find((s) => s.key === "trend");
  out["Price Momentum"].push({ key: "trend", score: Number.isFinite(trend?.score) ? trend.score : null });
  return out;
}
