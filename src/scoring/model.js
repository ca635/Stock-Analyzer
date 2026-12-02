// The one place that turns sub-scores into the model's categories.
//
//   sub-scores (0-100, e.g. P/E, Income, News flow, Beta ...)
//        |  weighted INSIDE each category (editable, sector defaults)
//        v
//   category scores (0-100)  ->  weighted by sector weights  ->  the Stock Rating Score

import { SUB_COMPONENTS, subKey, FUNDAMENTAL_PARTS } from "./sectorWeights.js";
import { subScoresFromRows } from "./rowScores.js";

const finite = Number.isFinite;
const pick = (v) => (finite(v) ? v : null);

// Risk level 1 (very safe) .. 10 (very risky)  ->  safety score 100 .. 0.
export function riskSafetyScore(riskLevel) {
  if (!finite(riskLevel)) return null;
  return Math.round(((10 - Math.max(1, Math.min(10, riskLevel))) / 9) * 100);
}

// Weighted average of the sub-scores that have data. weightFor(key) gives each one's weight.
export function categoryScoreFromSubs(subs, weightFor) {
  const usable = (subs || []).filter((s) => finite(s.score));
  if (!usable.length) return null;
  const weights = usable.map((s) => Math.max(0, Number(weightFor(s.key)) || 0));
  const total = weights.reduce((t, w) => t + w, 0);
  if (total <= 0) return Math.round(usable.reduce((t, s) => t + s.score, 0) / usable.length);
  return Math.round(usable.reduce((t, s, i) => t + s.score * weights[i], 0) / total);
}

// Every category's sub-scores, in the order the UI shows them. Missing data = null.
export function buildSubScores(stock) {
  const raw = stock.categoryScores || {};
  const sub = stock.subScores || {};
  const lookup = (category) => {
    const byKey = Object.fromEntries((sub[category] || []).map((s) => [s.key, s.score]));
    return SUB_COMPONENTS[category].map((c) => ({ key: c.key, score: pick(byKey[c.key]) }));
  };
  const riskByKey = Object.fromEntries((stock.risk?.factors || []).map((f) => [f.key, f.max ? Math.round(100 * (1 - f.points / f.max)) : null]));
  // With data tables on hand, every ingredient is scored from the rated rows (same bands as the colours).
  const fromRows = stock.tabs ? subScoresFromRows(stock) : null;
  return {
    Fundamentals: fromRows?.Fundamentals ?? [...FUNDAMENTAL_PARTS.map((name) => ({ key: name, score: pick(raw[name]) })), { key: "Cash Flow", score: null }],
    Valuation: fromRows?.Valuation ?? (sub.Valuation ? lookup("Valuation") : []),
    "Price Momentum": fromRows?.["Price Momentum"] ?? (sub["Price Momentum"] ? lookup("Price Momentum") : []),
    "Analyst & Sentiment": sub["Analyst & Sentiment"] ? lookup("Analyst & Sentiment") : [],
    Risk: SUB_COMPONENTS.Risk.map((c) => ({ key: c.key, score: pick(riskByKey[c.key]) })),
  };
}

// Category scores from the sub-scores and a weight map (sector defaults or the user's edits).
// Categories without sub-scores (e.g. before live data loads) fall back to the old single value.
export function modelScores(subScores, weightMap, raw = {}) {
  const fromSubs = (category) => categoryScoreFromSubs(subScores?.[category], (key) => weightMap?.[subKey(category, key)]);
  return {
    Fundamentals: fromSubs("Fundamentals"),
    Valuation: fromSubs("Valuation") ?? pick(raw["Valuation / Ratios"]),
    "Price Momentum": fromSubs("Price Momentum") ?? pick(raw["Price Momentum / Technicals"]),
    "Analyst & Sentiment": fromSubs("Analyst & Sentiment") ?? pick(raw["Headlines / Market Sentiment"]),
    Risk: fromSubs("Risk"),
    "Data Quality Adjustment": pick(raw["Data Quality Adjustment"]),
  };
}
