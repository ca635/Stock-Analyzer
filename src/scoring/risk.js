// Risk lens (1-10, 10 = highest), which feeds the weighted "Risk" category.
//
// It covers how bumpy or fragile the stock is: price volatility, market beta, short interest
// and balance-sheet strength. Balance sheet is the one deliberate overlap with Fundamentals
// (debt is both a health and a fragility question). Valuation is NOT counted here because
// it already has its own category.

import { parseMetricNumber } from "./flags.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const finite = Number.isFinite;

// Pure calculation from already-parsed inputs.
export function computeRisk({ vol, beta, balanceSheetScore, shortPct, avgVolume, interestCoverage }) {
  const factors = [];
  let points = 0;

  if (finite(vol)) {
    const p = clamp((vol - 20) / 6, 0, 4);
    points += p;
    factors.push({ key: "volatility", points: p, max: 4, rank: p, value: vol });
  }
  if (finite(beta)) {
    const p = clamp((beta - 0.8) * 2, 0, 2);
    points += p;
    factors.push({ key: "beta", points: p, max: 2, rank: p, value: beta });
  }
  if (finite(balanceSheetScore)) {
    const p = balanceSheetScore < 40 ? 2 : balanceSheetScore < 60 ? 1 : 0;
    points += p;
    factors.push({ key: "balance", points: p, max: 2, rank: p + 0.1, value: balanceSheetScore });
  }
  if (finite(shortPct)) {
    const p = shortPct >= 15 ? 2 : shortPct >= 8 ? 1.5 : shortPct >= 4 ? 0.7 : 0;
    points += p;
    factors.push({ key: "short", points: p, max: 2, rank: p, value: shortPct });
  }
  // Thinly traded shares are harder to sell and move on small orders.
  if (finite(avgVolume)) {
    const p = avgVolume < 2e5 ? 2 : avgVolume < 1e6 ? 0.7 : 0;
    points += p;
    factors.push({ key: "liquidity", points: p, max: 2, rank: p, value: avgVolume });
  }
  // Profit that barely covers interest leaves no room for a bad year.
  if (finite(interestCoverage)) {
    const p = interestCoverage < 1.5 ? 2 : interestCoverage < 3 ? 1.2 : interestCoverage < 5 ? 0.5 : 0;
    points += p;
    factors.push({ key: "coverage", points: p, max: 2, rank: p + 0.15, value: interestCoverage });
  }

  const haveInputs = [vol, beta, balanceSheetScore].some(finite);
  // Risk level 1-10 = how much of the worst case the stock hits, so it matches the safety score exactly.
  const worstCase = factors.reduce((t, f) => t + f.max, 0);
  return { score: haveInputs && worstCase > 0 ? clamp(Math.round(1 + 9 * (points / worstCase)), 1, 10) : null, factors };
}

// Convenience: build the inputs from an analysis/stock object (formatted strings) plus
// the Nasdaq short-interest reading, if any.
export function riskFromAnalysis(a, shortInterest) {
  const cats = a.categoryScores || {};
  const shortPct =
    shortInterest && finite(a.sharesOutstanding) && a.sharesOutstanding > 0
      ? (shortInterest.shares / a.sharesOutstanding) * 100
      : null;
  // Balance-sheet strength: the row-based score when the tables exist, else the older estimate.
  const balanceSub = a.subScores?.Fundamentals?.find((s) => s.key === "Balance Sheet / Fundamentals")?.score;
  return computeRisk({
    vol: parseMetricNumber(a.volatility),
    beta: parseMetricNumber(a.beta),
    balanceSheetScore: finite(balanceSub) ? balanceSub : cats["Balance Sheet / Fundamentals"],
    shortPct,
    avgVolume: parseMetricNumber(a.avgVolume),
    interestCoverage: parseMetricNumber(a.interestCoverage),
  });
}

// Grade adjustment in 0-100 points. Moderate risk (5) is neutral; riskier names are
// penalised twice as hard as safer ones are rewarded, so risk can pull a grade down
// meaningfully without inflating already-strong ones.
//   risk 10 -> -10   9 -> -8   7 -> -4   5 -> 0   3 -> +2   1 -> +4
export function riskAdjustmentPoints(score10) {
  if (!finite(score10)) return 0;
  const raw = score10 > 5 ? -(score10 - 5) * 2 : (5 - score10) * 1;
  return clamp(raw, -10, 4);
}
