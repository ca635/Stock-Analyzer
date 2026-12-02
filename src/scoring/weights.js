// Client-side, user-adjustable category weights for the Stock Rating Score.
//
// The server computes each category's 0-100 score from live data. Here we only decide
// how those category scores are blended into the headline rating, so re-weighting is a
// pure front-end recompute (no re-fetch).
//
// Defaults come from the company's sector (see sectorWeights.js). Manual edits are
// saved PER SECTOR in this browser, so re-weighting banks never changes how tech is
// scored, and "Reset" returns that sector to its default preset.

import { CATEGORY_ORDER, ALL_WEIGHT_KEYS, weightsForSector, RISK_TOLERANCE, subKey } from "./sectorWeights.js";
import { modelScores } from "./model.js";

const STORAGE_KEY = "isa.scoreWeights.v7"; // { [sector]: { category: weight } }
const CATEGORIES = ALL_WEIGHT_KEYS; // category weights + the weights inside each category

const sectorKey = (sector) => sector || "Broad market";

// Risk tolerance is a personal setting (not per sector), remembered in this browser.
const TOLERANCE_KEY = "isa.riskTolerance";

export function getRiskTolerance() {
  try {
    const value = localStorage.getItem(TOLERANCE_KEY);
    return RISK_TOLERANCE[value] ? value : "medium";
  } catch {
    return "medium";
  }
}

export function setRiskTolerance(value) {
  try {
    localStorage.setItem(TOLERANCE_KEY, RISK_TOLERANCE[value] ? value : "medium");
  } catch {
    /* storage unavailable - the choice just won't persist */
  }
}

export function defaultWeightMap(sector) {
  return weightsForSector(sector, getRiskTolerance());
}

function readStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

export function loadWeightMap(sector) {
  const map = defaultWeightMap(sector);
  const saved = readStore()[sectorKey(sector)];
  if (saved && typeof saved === "object") {
    for (const category of CATEGORIES) {
      const value = Number(saved[category]);
      if (Number.isFinite(value) && value >= 0) map[category] = value;
    }
  }
  return map;
}

export function saveWeightMap(map, sector) {
  try {
    const store = readStore();
    store[sectorKey(sector)] = map;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    /* storage unavailable - weights just won't persist */
  }
}

export function clearWeightMap(sector) {
  try {
    const store = readStore();
    delete store[sectorKey(sector)];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    /* ignore */
  }
}

export function isCustomised(map, sector) {
  const base = defaultWeightMap(sector);
  return CATEGORIES.some((category) => Number(map[category] ?? base[category]) !== base[category]);
}

// Blend category scores with the given weights. Weights are normalised by their
// sum, so any non-negative set works and the rating stays on a 0-100 scale.
export function computeRating(scoringBreakdown, weightMap, subScores) {
  const stored = Object.fromEntries(
    (scoringBreakdown || []).map((row) => [row.category, row.score])
  );
  // Category scores follow the weights inside each category (falls back to the stored score).
  const live = subScores ? modelScores(subScores, weightMap) : {};

  const rows = CATEGORY_ORDER.map((category) => {
    const score = Number.isFinite(live[category]) ? live[category] : Number.isFinite(stored[category]) ? stored[category] : 60;
    return { category, weight: Number(weightMap[category]) || 0, score };
  });

  const weightSum = rows.reduce((total, row) => total + row.weight, 0);
  const withContribution = rows.map((row) => ({
    ...row,
    share: weightSum > 0 ? (row.weight / weightSum) * 100 : 0,
    contribution: weightSum > 0 ? (row.weight / weightSum) * row.score : 0,
    score10: Math.max(1, Math.min(10, Math.round(row.score / 10))),
  }));

  const raw = withContribution.reduce((total, row) => total + row.contribution, 0);
  const ratingScore = Math.max(0, Math.min(100, Math.round(raw)));

  return { ratingScore, rows: withContribution, weightSum };
}

// ---- Custom weighting templates (named weight sets the user can reuse on any stock) ----
const TEMPLATE_KEY = "isa.weightTemplates.v1"; // { [name]: { category: weight } }

export function listTemplates() {
  try {
    const raw = JSON.parse(localStorage.getItem(TEMPLATE_KEY) || "null");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function writeTemplates(all) {
  try {
    localStorage.setItem(TEMPLATE_KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

export function saveTemplate(name, map) {
  const clean = String(name || "").trim().slice(0, 40);
  if (!clean) return null;
  const weights = {};
  for (const category of CATEGORIES) weights[category] = Math.max(0, Number(map[category]) || 0);
  const all = listTemplates();
  all[clean] = weights;
  return writeTemplates(all) ? clean : null;
}

export function deleteTemplate(name) {
  const all = listTemplates();
  delete all[name];
  writeTemplates(all);
}

export function sameWeights(a, b) {
  return CATEGORIES.every((category) => Number(a?.[category] ?? 0) === Number(b?.[category] ?? 0));
}
