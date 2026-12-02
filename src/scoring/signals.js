// Signals that feed two of the eight scoring categories, so the numbers shown on the
// Overview tab and the weighted Stock Rating Score are built from the same inputs.
//
//   trendScore      -> part of "Price Momentum / Technicals"
//   sentimentScore  -> "Headlines / Market Sentiment" (news + analyst view)

import { parseMetricNumber } from "./flags.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const finite = Number.isFinite;
const linear = (value, lo, hi) => clamp(Math.round(((value - lo) / (hi - lo)) * 100), 0, 100);

// 0-100 read of the price trend: above the long/short averages is good, RSI in a
// healthy zone is good, and sitting right at the 52-week high (extended) is a mild
// negative for someone choosing an entry. Returns null when no technicals exist.
export function trendScore({ price, ma50, ma200, rsi, high52 }) {
  if (!finite(price) || ![ma50, ma200, rsi].some(finite)) return null;
  let score = 50;
  if (finite(ma200)) score += price > ma200 ? 15 : -15;
  if (finite(ma50)) score += price > ma50 ? 10 : -10;
  if (finite(rsi)) score += rsi >= 70 ? -15 : rsi <= 30 ? 5 : rsi >= 40 && rsi <= 60 ? 10 : 0;
  if (finite(high52) && price >= high52 * 0.97) score -= 10;
  return clamp(score, 0, 100);
}

// Convenience wrapper for the formatted strings held on the stock object.
export function trendScoreFromStock(stock, price) {
  return trendScore({
    price,
    ma50: parseMetricNumber(stock.ma50),
    ma200: parseMetricNumber(stock.ma200),
    rsi: parseMetricNumber(stock.rsi),
    high52: parseMetricNumber(stock.high52),
  });
}

// 0-100 "what the market is saying": news flow, analyst price targets vs price,
// buy/hold/sell mix, estimate revisions and the earnings-beat record. Components
// that aren't available are simply left out; null means nothing was available.
// The five ingredients of the Analyst & Sentiment category (each 0-100 or null).
export function sentimentParts({ newsCount, price, yahoo, nasdaq, firms }) {
  const analyst = analystGrade({ price, yahoo, nasdaq, firms });
  const f = nasdaq?.forecast?.[0];
  const s = nasdaq?.surprises;
  return {
    ratings: analyst && finite(analyst.ratingPart) ? Math.round(analyst.ratingPart) : null,
    targets: analyst && finite(analyst.targetPart) ? Math.round(analyst.targetPart) : null,
    revisions: f && finite(f.up) && finite(f.down) && f.up + f.down > 0 && (f.count || 0) >= 5
      ? Math.round(linear(((f.up - f.down) / (f.up + f.down)) * 100, -60, 60))
      : null,
    surprises: s && s.quarters >= 3 && finite(s.avgSurprisePct) ? Math.round(linear(s.avgSurprisePct, -5, 10)) : null,
    news: newsCount ? Math.min(85, 50 + newsCount * 4) : null,
  };
}

const SENTIMENT_DEFAULTS = { ratings: 30, targets: 30, revisions: 13, surprises: 13, news: 14 };

export function sentimentScore(input) {
  const parts = sentimentParts(input);
  const keys = Object.keys(SENTIMENT_DEFAULTS).filter((k) => finite(parts[k]));
  if (!keys.length) return null;
  const total = keys.reduce((t, k) => t + SENTIMENT_DEFAULTS[k], 0);
  return Math.round(keys.reduce((t, k) => t + parts[k] * SENTIMENT_DEFAULTS[k], 0) / total);
}

// Value each analyst rating: Buy = 100, Hold = 40, Sell = 0, averaged across all analysts.
export const RATING_VALUES = { buy: 100, hold: 40, sell: 0 };

// 0-100 grade for the analyst community: half from the rating split, half from how far the
// average price target sits above today's price (-15% -> 0, +25% -> 100).
export function analystGrade({ price, yahoo, nasdaq, firms }) {
  const c = nasdaq?.consensus;
  let ratingPart = null;
  if (c && [c.buy, c.hold, c.sell].every(finite) && c.buy + c.hold + c.sell >= 5) {
    const total = c.buy + c.hold + c.sell;
    ratingPart = (c.buy * RATING_VALUES.buy + c.hold * RATING_VALUES.hold + c.sell * RATING_VALUES.sell) / total;
  }
  const targets = (firms && finite(firms.mean) ? [firms.mean] : [yahoo?.mean, nasdaq?.consensus?.mean]).filter((v) => finite(v) && v > 0);
  let targetPart = null;
  if (targets.length && finite(price) && price > 0) {
    const avg = targets.reduce((s, v) => s + v, 0) / targets.length;
    targetPart = linear((avg / price - 1) * 100, -15, 25);
  }
  const bits = [ratingPart, targetPart].filter(finite);
  if (!bits.length) return null;
  return { grade: bits.reduce((s, v) => s + v, 0) / bits.length, ratingPart, targetPart };
}
