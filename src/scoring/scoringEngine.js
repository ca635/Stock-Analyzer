import { nowLabel } from "../utils/format.js";
import { CATEGORY_ORDER, weightsForSector } from "./sectorWeights.js";
import { modelScores, buildSubScores } from "./model.js";
import { riskFromAnalysis } from "./risk.js";

export function calculateScores(stock) {
  // Default weights follow the company's sector; the dashboard lets the user override them.
  const sector = stock.scoringProfile?.weightKey || stock.scoringProfile?.sector;
  const sectorWeights = weightsForSector(sector);
  const subScores = buildSubScores(stock);
  const scores = modelScores(subScores, sectorWeights, stock.categoryScores || {});
  const scoringBreakdown = CATEGORY_ORDER.map((category) => {
    const weight = sectorWeights[category];
    const score = scores[category] ?? 60; // no data for a category = neutral 60
    return {
      category,
      weight,
      score,
      hasData: scores[category] !== null,
      contribution: (weight / 100) * score,
    };
  });

  const ratingScore = Math.max(0, Math.min(100, Math.round(scoringBreakdown.reduce((total, item) => total + item.contribution, 0))));
  const confidence = stock.dataConfidence;
  const overallConfidence = Math.round(
    confidence.requiredCompleteness * 0.4 +
    confidence.sourceReliability * 0.25 +
    confidence.freshness * 0.2 +
    confidence.crossSourceAgreement * 0.15
  );

  return {
    ...stock,
    ratingScore,
    scoringBreakdown,
    subScores,
    snapshot: {
      ...stock.snapshot,
      lastUpdated: nowLabel(),
    },
    dataConfidence: {
      ...confidence,
      overall: overallConfidence,
    },
  };
}

// Run once the data tables are final (gap fills, balance-sheet colours, filings): every number and
// colour on the tabs then feeds the category scores and the headline rating. Two passes because
// the risk level uses the balance-sheet score, and the Risk category uses the risk level.
export function rescoreAnalysis(analysis, { shortInterest } = {}) {
  let scored = calculateScores(analysis);
  scored = { ...scored, risk: riskFromAnalysis(scored, shortInterest) };
  return calculateScores(scored);
}
