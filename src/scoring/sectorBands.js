// Sector-aware scoring bands.
//
// Each band is [good, poor] for the metric's scoring direction. `null` means the
// metric does not meaningfully apply to that sector and is skipped (e.g. gross
// margin or current ratio for a bank). Sector overrides are shallow-merged onto
// BASE_BANDS, so a sector only lists the keys where it differs from the market
// default. These remain judgement-call heuristics, not fitted values — but they
// are now at least sector-appropriate rather than one-size-fits-all.

export const BASE_BANDS = {
  pe: [12, 40],
  forwardPe: [10, 36],
  ps: [2, 12],
  pb: [1, 12],
  peg: [0.8, 3],
  grossMargin: [20, 65],
  operatingMargin: [8, 40],
  netMargin: [5, 30],
  roe: [8, 35],
  roa: [3, 18],
  revenueGrowthYoy: [-5, 25],
  revenueGrowth3Y: [0, 20],
  epsGrowthYoy: [-10, 30],
  epsGrowth3Y: [0, 25],
  currentRatio: [0.8, 2],
  debtEquity: [0.2, 2.5],
  ytdReturn: [-20, 30],
  oneYearReturn: [-30, 60],
  dividendYield: [0, 5],
  dividendGrowth5Y: [-5, 10],
};

const SECTOR_OVERRIDES = {
  "Information Technology": {
    pe: [18, 58], forwardPe: [15, 48], ps: [3, 22], pb: [4, 33], peg: [1, 3.5],
    grossMargin: [40, 80], operatingMargin: [12, 45], netMargin: [8, 35], roe: [12, 40], roa: [5, 22],
    revenueGrowthYoy: [0, 30], revenueGrowth3Y: [3, 25], epsGrowthYoy: [-5, 35], epsGrowth3Y: [3, 30],
    currentRatio: [1, 2.5], debtEquity: [0.1, 1.2],
    ytdReturn: [-25, 40], oneYearReturn: [-35, 70],
    dividendYield: [0, 1.5], dividendGrowth5Y: [-5, 15],
  },
  Financials: {
    pe: [9, 20], forwardPe: [9, 19], ps: [1.5, 7], pb: [0.8, 3], peg: [0.7, 2.6],
    grossMargin: null, operatingMargin: [20, 45], netMargin: [15, 35], roe: [8, 18], roa: [0.6, 2],
    revenueGrowthYoy: [-5, 15], revenueGrowth3Y: [0, 12], epsGrowthYoy: [-10, 20], epsGrowth3Y: [0, 15],
    currentRatio: null, debtEquity: null,
    dividendYield: [1.5, 6], dividendGrowth5Y: [-5, 12],
  },
  "Health Care": {
    pe: [12, 35], forwardPe: [11, 30],
    grossMargin: [50, 85], operatingMargin: [12, 45], netMargin: [8, 32], roe: [10, 32],
    revenueGrowthYoy: [-5, 20], revenueGrowth3Y: [0, 15], epsGrowth3Y: [0, 20],
    currentRatio: [1, 3], debtEquity: [0.2, 2],
    dividendYield: [0, 3.5],
  },
  Energy: {
    pe: [7, 24], forwardPe: [7, 22], ps: [0.5, 3.5], pb: [0.8, 3.2], peg: [0.5, 2.5],
    grossMargin: [15, 50], operatingMargin: [8, 35], netMargin: [5, 25], roe: [6, 25], roa: [3, 15],
    revenueGrowthYoy: [-20, 25], revenueGrowth3Y: [-10, 15], epsGrowthYoy: [-30, 40], epsGrowth3Y: [-15, 20],
    currentRatio: [0.8, 2], debtEquity: [0.2, 1.5],
    dividendYield: [2, 7], dividendGrowth5Y: [-10, 10],
  },
  Utilities: {
    pe: [13, 30], forwardPe: [13, 28], ps: [1.5, 5.5], pb: [1, 2.8], peg: [1.5, 4],
    grossMargin: [25, 60], operatingMargin: [15, 40], netMargin: [8, 22], roe: [7, 14], roa: [2, 6],
    revenueGrowthYoy: [-3, 10], revenueGrowth3Y: [0, 8], epsGrowthYoy: [-5, 12], epsGrowth3Y: [0, 8],
    currentRatio: [0.5, 1.5], debtEquity: [0.8, 2.5],
    dividendYield: [2.5, 6], dividendGrowth5Y: [0, 8],
  },
  "Real Estate": {
    pe: [10, 40], forwardPe: [10, 35], ps: [3, 12], pb: [1, 3], peg: [1, 4],
    grossMargin: [40, 80], operatingMargin: [20, 55], netMargin: [10, 45], roe: [4, 12], roa: [1.5, 6],
    revenueGrowthYoy: [-3, 15], revenueGrowth3Y: [0, 10], epsGrowthYoy: [-10, 20], epsGrowth3Y: [-5, 12],
    currentRatio: null, debtEquity: [0.5, 2.5],
    dividendYield: [3, 8], dividendGrowth5Y: [-5, 8],
  },
  "Consumer Staples": {
    pe: [15, 34], forwardPe: [14, 32], ps: [1, 5.5], pb: [2, 11], peg: [1.5, 4],
    grossMargin: [30, 60], operatingMargin: [12, 30], netMargin: [7, 20], roe: [12, 40], roa: [5, 15],
    revenueGrowthYoy: [-2, 12], revenueGrowth3Y: [0, 9], epsGrowthYoy: [-5, 15], epsGrowth3Y: [0, 12],
    currentRatio: [0.7, 1.8], debtEquity: [0.3, 2],
    dividendYield: [1.5, 4.5], dividendGrowth5Y: [0, 10],
  },
  "Consumer Discretionary": {
    pe: [12, 35], forwardPe: [11, 30], ps: [0.8, 6], pb: [1.5, 12], peg: [0.9, 3],
    grossMargin: [25, 65], operatingMargin: [7, 30], netMargin: [4, 20], roe: [10, 35], roa: [4, 16],
    revenueGrowthYoy: [-5, 20], revenueGrowth3Y: [0, 15], epsGrowthYoy: [-10, 30], epsGrowth3Y: [0, 20],
    currentRatio: [0.9, 2], debtEquity: [0.3, 2.5],
    dividendYield: [0, 3], dividendGrowth5Y: [-5, 12],
  },
  Industrials: {
    pe: [12, 32], forwardPe: [11, 29], ps: [0.8, 4.5], pb: [1.5, 9], peg: [1, 3],
    grossMargin: [20, 45], operatingMargin: [8, 25], netMargin: [5, 18], roe: [10, 30], roa: [4, 14],
    revenueGrowthYoy: [-8, 18], revenueGrowth3Y: [-3, 12], epsGrowthYoy: [-15, 30], epsGrowth3Y: [-5, 18],
    currentRatio: [1, 2.2], debtEquity: [0.3, 2],
    dividendYield: [0.5, 4], dividendGrowth5Y: [-3, 10],
  },
  Materials: {
    pe: [8, 26], forwardPe: [8, 24], ps: [0.6, 3.5], pb: [1, 4.5], peg: [0.7, 2.5],
    grossMargin: [15, 45], operatingMargin: [8, 28], netMargin: [4, 18], roe: [6, 25], roa: [3, 14],
    revenueGrowthYoy: [-15, 20], revenueGrowth3Y: [-8, 12], epsGrowthYoy: [-25, 35], epsGrowth3Y: [-12, 18],
    currentRatio: [1, 2.5], debtEquity: [0.2, 1.5],
    dividendYield: [1, 5], dividendGrowth5Y: [-8, 10],
  },
  "Communication Services": {
    pe: [12, 35], forwardPe: [11, 30], ps: [1.5, 8], pb: [1.5, 10], peg: [0.9, 3],
    grossMargin: [35, 75], operatingMargin: [10, 40], netMargin: [6, 28], roe: [8, 30], roa: [3, 15],
    revenueGrowthYoy: [-5, 20], revenueGrowth3Y: [0, 15], epsGrowthYoy: [-10, 30], epsGrowth3Y: [0, 18],
    currentRatio: [0.7, 2], debtEquity: [0.3, 2],
    dividendYield: [0, 4], dividendGrowth5Y: [-5, 10],
  },
};

// Finnhub `finnhubIndustry` is granular; fold it into the ~11 groups above.
const INDUSTRY_TO_SECTOR = {
  technology: "Information Technology", software: "Information Technology", semiconductors: "Information Technology",
  hardware: "Information Technology", "electronic equipment": "Information Technology", "it services": "Information Technology",

  banking: "Financials", "financial services": "Financials", "financial exchanges & data": "Financials",
  insurance: "Financials", "capital markets": "Financials", "consumer finance": "Financials",

  pharmaceuticals: "Health Care", biotechnology: "Health Care", "health care": "Health Care",
  "life sciences tools & services": "Health Care", "healthcare": "Health Care", "medical devices": "Health Care",

  energy: "Energy", "oil & gas": "Energy",

  utilities: "Utilities",

  "real estate": "Real Estate",

  beverages: "Consumer Staples", "food products": "Consumer Staples", tobacco: "Consumer Staples",
  "household products": "Consumer Staples", "consumer products": "Consumer Staples",
  "food & staples retailing": "Consumer Staples",

  retail: "Consumer Discretionary", "retailing": "Consumer Discretionary", automobiles: "Consumer Discretionary",
  "hotels, restaurants & leisure": "Consumer Discretionary",
  "textiles apparel & luxury goods": "Consumer Discretionary", "leisure products": "Consumer Discretionary",

  media: "Communication Services", telecommunication: "Communication Services",
  communications: "Communication Services", "interactive media & services": "Communication Services",
  entertainment: "Communication Services",

  machinery: "Industrials", "aerospace & defense": "Industrials", airlines: "Industrials",
  "industrial conglomerates": "Industrials", "logistics & transportation": "Industrials",
  "building": "Industrials", construction: "Industrials", "commercial services & supplies": "Industrials",
  "road & rail": "Industrials", "trading companies & distributors": "Industrials",

  chemicals: "Materials", "metals & mining": "Materials", "construction materials": "Materials",
  "containers & packaging": "Materials", "paper & forest products": "Materials",
};

// The 11 standard GICS sectors. Only these names are ever shown as a "sector".
export const GICS_SECTORS = [
  "Information Technology",
  "Communication Services",
  "Consumer Discretionary",
  "Consumer Staples",
  "Energy",
  "Financials",
  "Health Care",
  "Industrials",
  "Materials",
  "Real Estate",
  "Utilities",
];

// Yahoo Finance's sector labels -> GICS sector names.
const YAHOO_SECTOR_TO_GICS = {
  technology: "Information Technology",
  "communication services": "Communication Services",
  "consumer cyclical": "Consumer Discretionary",
  "consumer defensive": "Consumer Staples",
  energy: "Energy",
  "financial services": "Financials",
  financial: "Financials",
  healthcare: "Health Care",
  industrials: "Industrials",
  "basic materials": "Materials",
  "real estate": "Real Estate",
  utilities: "Utilities",
};

// Prefer Yahoo's sector (it separates e.g. Walmart/Costco = Staples from Amazon =
// Discretionary, which Finnhub's single "Retail" label cannot); fall back to mapping
// Finnhub's industry label.
export function resolveSectorProfile(rawSector, yahooSector) {
  const key = String(rawSector || "").trim().toLowerCase();
  const fromYahoo = YAHOO_SECTOR_TO_GICS[String(yahooSector || "").trim().toLowerCase()];
  const sectorName = fromYahoo || INDUSTRY_TO_SECTOR[key] || matchSectorLoosely(key);
  const override = sectorName ? SECTOR_OVERRIDES[sectorName] : null;

  return {
    sector: sectorName || "Broad market",
    matched: Boolean(override),
    rawSector: (fromYahoo ? yahooSector : rawSector) || null,
    bands: { ...BASE_BANDS, ...(override || {}) },
  };
}

function matchSectorLoosely(key) {
  if (!key) return null;
  for (const [industry, sector] of Object.entries(INDUSTRY_TO_SECTOR)) {
    if (key.includes(industry) || industry.includes(key)) return sector;
  }
  return null;
}

// ---- Peer-relative bands -------------------------------------------------------
// Replaces the fixed sector anchors with the 20th / 80th percentile of the company's
// actual peers (Finnhub peer group, size-matched). With few peers the result is
// blended toward the static sector band so thin data can't swing a score; with
// fewer than 4 usable peers the sector bands are used unchanged.

const LOWER_IS_BETTER = new Set(["pe", "forwardPe", "ps", "pb", "peg", "debtEquity"]);
const PEER_KEYS = [
  "pe", "forwardPe", "ps", "pb", "peg",
  "grossMargin", "operatingMargin", "netMargin", "roe", "roa",
  "revenueGrowthYoy", "revenueGrowth3Y", "epsGrowthYoy", "epsGrowth3Y",
  "currentRatio", "debtEquity", "dividendYield",
];

export function applyPeerBands(profile, peers) {
  const none = { ...profile, peerBased: false, peerCount: peers?.n || 0, peerWeight: 0, peers: peers?.peers || [], peerMedians: {} };
  if (!peers || !peers.n || peers.n < 4) return none;

  const weight = Math.max(0, Math.min(1, (peers.n - 3) / 7)); // 4 peers -> 0.14, 10 peers -> 1
  const bands = { ...profile.bands };
  const medians = {};
  let used = 0;

  for (const key of PEER_KEYS) {
    const stat = peers.stats?.[key];
    const base = profile.bands[key];
    if (!stat || stat.count < 4 || base === null || base === undefined) continue; // null base = not meaningful here
    if (!(stat.p80 - stat.p20 > 1e-9)) continue;
    // Both directions store [a, b] with a < b: lower-is-better -> [good, poor], higher -> [poor, good].
    // Anchors sit beyond the 20th/80th percentiles so tightly clustered peers (e.g. banks'
    // P/E) don't turn a small premium into a 0/100 score; the median still maps to ~50.
    const spread = stat.p80 - stat.p20;
    const ext = 0.75 * spread;
    const peerBand = LOWER_IS_BETTER.has(key)
      ? [Math.max(stat.p20 - ext, stat.p20 * 0.4), stat.p80 + ext]
      : [stat.p20 - ext, stat.p80 + ext];
    bands[key] = [peerBand[0] * weight + base[0] * (1 - weight), peerBand[1] * weight + base[1] * (1 - weight)];
    medians[key] = stat.p50;
    used += 1;
  }
  if (!used) return none;

  return { ...profile, bands, peerBased: true, peerCount: peers.n, peerWeight: weight, peers: peers.peers, peerMedians: medians };
}

// Profile for a sector chosen manually. Peer-relative bands are deliberately not applied
// (the company's real peers belong to its own sector), so scores use that sector's norms.
export function forcedSectorProfile(sectorName) {
  const override = SECTOR_OVERRIDES[sectorName] || null;
  return {
    sector: sectorName,
    matched: Boolean(override),
    rawSector: null,
    bands: { ...BASE_BANDS, ...(override || {}) },
  };
}
