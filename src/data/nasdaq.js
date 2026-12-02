// Nasdaq's public (unofficial, key-less) data endpoints, used as a second source for
// ownership, insider activity, analyst consensus, forward estimates and earnings
// surprises. Header-gated and subject to change, so every call is cached, time-boxed
// and fails soft: a missing piece is simply omitted from the result.

const CACHE_MS = 30 * 60 * 1000;
const cache = new Map();

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  Origin: "https://www.nasdaq.com",
  Referer: "https://www.nasdaq.com/",
};

async function nasdaqData(path) {
  const response = await fetch(`https://api.nasdaq.com${path}`, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = await response.json();
  return payload?.data || null;
}

const toNumber = (value) => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text || /^n\/?a$/i.test(text)) return null;
  const negative = /^\(.*\)$/.test(text) || text.startsWith("-");
  const n = Number(text.replace(/[()$,%\s-]/g, ""));
  return Number.isFinite(n) ? (negative ? -n : n) : null;
};

const rowOf = (table, label) => (table?.rows || []).find((r) => String(r.insiderTrade || r.positions || "").toLowerCase().includes(label));

function parseInstitutions(data) {
  if (!data) return null;
  const top = (data.holdingsTransactions?.table?.rows || []).slice(0, 5).map((r) => ({
    name: r.ownerName,
    date: r.date,
    shares: toNumber(r.sharesHeld),
    changePct: toNumber(r.sharesChangePCT),
    // Nasdaq reports market value in thousands of dollars.
    value: toNumber(r.marketValue) !== null ? toNumber(r.marketValue) * 1000 : null,
  }));
  const active = data.activePositions;
  const moves = data.newSoldOutPositions;
  return {
    ownershipPct: toNumber(data.ownershipSummary?.SharesOutstandingPCT?.value),
    totalHolders: toNumber(rowOf(active, "total institutional")?.holders),
    increased: toNumber(rowOf(active, "increased")?.holders),
    decreased: toNumber(rowOf(active, "decreased")?.holders),
    newPositions: toNumber(rowOf(moves, "new positions")?.holders),
    soldOut: toNumber(rowOf(moves, "sold out")?.holders),
    top: top.filter((t) => t.name && Number.isFinite(t.shares)),
  };
}

function parseInsiders(data) {
  if (!data) return null;
  const trades = data.numberOfTrades;
  const shares = data.numberOfSharesTraded;
  const pick = (table, label, col) => toNumber(rowOf(table, label)?.[col]);
  const recent = (data.transactionTable?.table?.rows || []).slice(0, 3).map((r) => ({
    insider: r.insider,
    relation: r.relation,
    date: r.lastDate,
    type: r.transactionType,
    shares: toNumber(r.sharesTraded),
    price: r.lastPrice,
  }));
  return {
    buys3: pick(trades, "open market buys", "months3"),
    buys12: pick(trades, "open market buys", "months12"),
    sells3: pick(trades, "sells", "months3"),
    sells12: pick(trades, "sells", "months12"),
    netShares12: pick(shares, "net activity", "months12"),
    recent,
  };
}

function parseConsensus(data) {
  const c = data?.consensusOverview;
  if (!c || !Number.isFinite(Number(c.priceTarget))) return null;
  const history = (data.historicalConsensus || [])
    .map((p) => ({ t: Number(p.x) * 1000, mean: Number(p.y), buy: toNumber(p.z?.buy), hold: toNumber(p.z?.hold), sell: toNumber(p.z?.sell) }))
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.mean) && p.mean > 0)
    .sort((a, b) => a.t - b.t);
  return {
    mean: Number(c.priceTarget),
    low: toNumber(c.lowPriceTarget),
    high: toNumber(c.highPriceTarget),
    buy: toNumber(c.buy),
    hold: toNumber(c.hold),
    sell: toNumber(c.sell),
    history,
  };
}

function parseForecast(data) {
  const rows = (data?.yearlyForecast?.rows || [])
    .map((r) => ({ fiscalEnd: r.fiscalEnd, eps: Number(r.consensusEPSForecast), count: toNumber(r.noOfEstimates), up: toNumber(r.up), down: toNumber(r.down) }))
    .filter((r) => Number.isFinite(r.eps));
  return rows.length ? rows.slice(0, 3) : null;
}

function parseSurprises(data) {
  const rows = (data?.earningsSurpriseTable?.rows || [])
    .slice(0, 4)
    .map((r) => ({ quarter: r.fiscalQtrEnd, eps: toNumber(r.eps), consensus: toNumber(r.consensusForecast), surprisePct: toNumber(r.percentageSurprise) }))
    .filter((r) => r.eps !== null && r.consensus !== null);
  if (!rows.length) return null;
  const beats = rows.filter((r) => r.eps > r.consensus).length;
  const avg = rows.reduce((s, r) => s + (r.surprisePct ?? 0), 0) / rows.length;
  return { quarters: rows.length, beats, avgSurprisePct: avg };
}

function parseShortInterest(data) {
  const rows = (data?.shortInterestTable?.rows || [])
    .map((r) => ({ date: r.settlementDate, shares: toNumber(r.interest), daysToCover: Number(r.daysToCover) }))
    .filter((r) => r.shares !== null && r.shares > 0);
  if (!rows.length) return null;
  const [latest, prior] = rows;
  return {
    date: latest.date,
    shares: latest.shares,
    daysToCover: Number.isFinite(latest.daysToCover) ? latest.daysToCover : null,
    changePct: prior ? (latest.shares / prior.shares - 1) * 100 : null,
  };
}

export async function fetchNasdaqInsights(ticker) {
  const symbol = String(ticker || "").toUpperCase();
  const hit = cache.get(symbol);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const jobs = {
    institutions: nasdaqData(`/api/company/${symbol}/institutional-holdings?limit=5&type=TOTAL&sortColumn=marketValue&sortOrder=DESC`).then(parseInstitutions),
    insiders: nasdaqData(`/api/company/${symbol}/insider-trades?limit=5&type=ALL&sortColumn=lastDate&sortOrder=DESC`).then(parseInsiders),
    consensus: nasdaqData(`/api/analyst/${symbol}/targetprice`).then(parseConsensus),
    forecast: nasdaqData(`/api/analyst/${symbol}/earnings-forecast`).then(parseForecast),
    surprises: nasdaqData(`/api/company/${symbol}/earnings-surprise`).then(parseSurprises),
    // Nasdaq only publishes short interest for Nasdaq-listed symbols; others return null.
    shortInterest: nasdaqData(`/api/quote/${symbol}/short-interest?assetClass=stocks`).then(parseShortInterest),
  };
  const settled = await Promise.allSettled(Object.values(jobs));
  const value = {};
  Object.keys(jobs).forEach((key, i) => {
    value[key] = settled[i].status === "fulfilled" ? settled[i].value : null;
  });
  value.ok = Object.keys(jobs).some((key) => value[key]);
  if (value.ok) cache.set(symbol, { at: Date.now(), value });
  return value;
}
