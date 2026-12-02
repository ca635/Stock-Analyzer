// Peer statistics for peer-relative scoring. Peers come from Finnhub's free
// /stock/peers endpoint; each peer's metrics come from /stock/metric. Peers are
// filtered to comparable companies (size-matched), then the 20th / 50th / 80th
// percentile of each metric is computed.
//
// Cost control: peer metrics are compacted and cached on disk for 24 hours, so a
// restart doesn't refetch them, and peer calls have their own small per-minute
// budget so they can never starve the main quote/profile calls. A result built
// while the budget was exhausted (a partial peer set) is returned but NOT cached,
// so it is rebuilt properly on the next request.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

const DAY = 24 * 60 * 60 * 1000;
const MIN_PEER_MCAP_M = 2000; // $2B, in millions (Finnhub's unit)
const MAX_PEERS = 10;
const MAX_SIZE_RATIO = 40;
const PEER_CALLS_PER_MIN = 40;

const peerCache = new Map(); // ticker -> { at, value }
const metricCache = new Map(); // symbol -> { at, mcap, v: {band key -> number|null} }
let diskLoaded = false;
let saveTimer = null;

// band key -> Finnhub metric name(s), validity rule
const METRICS = {
  pe: { from: ["peTTM"], positive: true, max: 120 },
  forwardPe: { from: ["forwardPE"], positive: true, max: 100 },
  ps: { from: ["psTTM"], positive: true, max: 50 },
  pb: { from: ["pbQuarterly", "pbAnnual"], positive: true, max: 50 },
  peg: { from: ["pegTTM", "forwardPEG"], positive: true, max: 12 },
  grossMargin: { from: ["grossMarginTTM"], min: -100, max: 100 },
  operatingMargin: { from: ["operatingMarginTTM"], min: -200, max: 100 },
  netMargin: { from: ["netProfitMarginTTM"], min: -200, max: 150 },
  roe: { from: ["roeTTM"], min: -150, max: 200 },
  roa: { from: ["roaTTM"], min: -100, max: 100 },
  revenueGrowthYoy: { from: ["revenueGrowthTTMYoy"], min: -80, max: 250 },
  revenueGrowth3Y: { from: ["revenueGrowth3Y"], min: -60, max: 200 },
  epsGrowthYoy: { from: ["epsGrowthTTMYoy"], min: -200, max: 300 },
  epsGrowth3Y: { from: ["epsGrowth3Y"], min: -100, max: 200 },
  currentRatio: { from: ["currentRatioQuarterly"], positive: true, max: 15 },
  debtEquity: { from: ["totalDebt/totalEquityQuarterly"], nonNegative: true, max: 15 },
  dividendYield: { from: ["currentDividendYieldTTM"], nonNegative: true, max: 15 },
};

const recentCalls = [];
function budgetLeft() {
  const cutoff = Date.now() - 60_000;
  while (recentCalls.length && recentCalls[0] < cutoff) recentCalls.shift();
  return recentCalls.length < PEER_CALLS_PER_MIN;
}

async function finnhub(env, apiPath, attempt = 0) {
  recentCalls.push(Date.now());
  const response = await fetch(`https://finnhub.io/api/v1/${apiPath}${apiPath.includes("?") ? "&" : "?"}token=${env.FINNHUB_API_KEY}`, {
    signal: AbortSignal.timeout(9000),
  });
  // A brief throttle shouldn't silently drop a peer set: wait and retry once.
  if (response.status === 429 && attempt === 0) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return finnhub(env, apiPath, 1);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function loadDisk(cacheDir) {
  if (diskLoaded) return;
  diskLoaded = true;
  try {
    const saved = JSON.parse(await readFile(path.join(cacheDir, "peer-metrics.json"), "utf8"));
    for (const [symbol, entry] of Object.entries(saved)) {
      if (Date.now() - entry.at < DAY) metricCache.set(symbol, entry);
    }
  } catch {
    /* no cache yet */
  }
}

function scheduleSave(cacheDir) {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(path.join(cacheDir, "peer-metrics.json"), JSON.stringify(Object.fromEntries(metricCache)));
    } catch {
      /* best effort */
    }
  }, 1500);
}

function compact(metric) {
  const v = {};
  for (const [key, rule] of Object.entries(METRICS)) {
    let value = null;
    for (const name of rule.from) {
      const n = Number(metric?.[name]);
      if (Number.isFinite(n) && n !== 0) {
        value = n;
        break;
      }
    }
    v[key] = value;
  }
  return { at: Date.now(), mcap: Number(metric?.marketCapitalization), v };
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export async function fetchPeerStats(env, ticker, targetMarketCapM, cacheDir = "tmp") {
  if (!env.FINNHUB_API_KEY) return null;
  const cached = peerCache.get(ticker);
  if (cached && Date.now() - cached.at < DAY) return cached.value;
  await loadDisk(cacheDir);

  try {
    const [sub, industry] = await Promise.all([
      finnhub(env, `stock/peers?symbol=${ticker}&grouping=subIndustry`).catch(() => []),
      finnhub(env, `stock/peers?symbol=${ticker}&grouping=industry`).catch(() => []),
    ]);
    const candidates = [...new Set([...(sub || []), ...(industry || [])])]
      .filter((s) => s && s !== ticker && !/[^A-Z.\-]/.test(s))
      .slice(0, 12);

    let skipped = false;
    const loaded = [];
    const queue = [...candidates];
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        while (queue.length) {
          const symbol = queue.shift();
          let entry = metricCache.get(symbol);
          if (!entry || Date.now() - entry.at >= DAY) {
            if (!budgetLeft()) {
              skipped = true;
              continue;
            }
            try {
              const data = await finnhub(env, `stock/metric?symbol=${encodeURIComponent(symbol)}&metric=all`);
              if (!data?.metric) continue;
              entry = compact(data.metric);
              metricCache.set(symbol, entry);
              scheduleSave(cacheDir);
            } catch {
              skipped = true; // rate-limited or unavailable
              continue;
            }
          }
          loaded.push({ symbol, mcap: entry.mcap, v: entry.v });
        }
      })
    );

    let peers = loaded.filter((p) => Number.isFinite(p.mcap) && p.mcap >= MIN_PEER_MCAP_M);
    if (Number.isFinite(targetMarketCapM) && targetMarketCapM > 0) {
      // Only genuinely comparable companies: within ~40x of the target's size. A
      // mega-cap whose listed peers are far smaller is better served by sector bands.
      peers = peers.filter((p) => Math.abs(Math.log(p.mcap / targetMarketCapM)) <= Math.log(MAX_SIZE_RATIO));
      peers.sort((a, b) => Math.abs(Math.log(a.mcap / targetMarketCapM)) - Math.abs(Math.log(b.mcap / targetMarketCapM)));
    }
    peers = peers.slice(0, MAX_PEERS);

    const stats = {};
    for (const [key, rule] of Object.entries(METRICS)) {
      const values = peers
        .map((p) => p.v[key])
        .filter((v) => v !== null && (!rule.positive || v > 0) && (!rule.nonNegative || v >= 0) && (rule.max === undefined || v <= rule.max) && (rule.min === undefined || v >= rule.min))
        .sort((a, b) => a - b);
      if (values.length >= 4) {
        stats[key] = { count: values.length, p20: percentile(values, 0.2), p50: percentile(values, 0.5), p80: percentile(values, 0.8) };
      }
    }

    const value = { n: peers.length, peers: peers.map((p) => p.symbol), stats, partial: skipped };
    if (peers.length && !skipped) peerCache.set(ticker, { at: Date.now(), value });
    return value;
  } catch {
    return null;
  }
}
