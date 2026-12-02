// Server-side loader for the latest two 13F-HR filings of a curated list of
// well-known fund managers, straight from SEC EDGAR (free, no key). Positions are
// compacted by issuer name and cached on disk (they only change quarterly), then
// matched against a company's name to show who holds it and what changed.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

const UA = "StockAnalyzer/1.0 contact@example.com";
const TTL_MS = 3 * 24 * 60 * 60 * 1000;

// [display name, CIK]
export const MANAGERS = [
  ["Berkshire Hathaway", 1067983],
  ["Bridgewater Associates", 1350694],
  ["Pershing Square (Ackman)", 1336528],
  ["Scion Asset Management (Burry)", 1649339],
  ["Appaloosa (Tepper)", 1656456],
  ["Tiger Global", 1167483],
  ["Third Point (Loeb)", 1040273],
  ["Soros Fund Management", 1029160],
  ["Duquesne Family Office (Druckenmiller)", 1536411],
  ["Lone Pine Capital", 1061165],
  ["Greenlight Capital (Einhorn)", 1079114],
  ["Baupost Group (Klarman)", 1061768],
  ["Coatue Management", 1135730],
  ["ValueAct Capital", 1105500],
  ["Elliott Investment Management", 1791786],
  ["Viking Global", 1103804],
  ["Point72 (Cohen)", 1603466],
  ["Pabrai Investment Funds", 1173334],
  ["Himalaya Capital (Li Lu)", 1709323],
  ["Icahn Enterprises", 921669],
];

const STOP = new Set([
  "INC", "CORP", "CORPORATION", "CO", "COMPANY", "LTD", "LIMITED", "PLC", "HOLDINGS", "HLDGS", "THE", "NEW",
  "DEL", "CL", "CLASS", "A", "B", "C", "COM", "ORD", "SHS", "ADR", "SPON", "SPONSORED", "LP", "NV", "SA", "AG",
]);

export function normalizeName(value) {
  return String(value || "")
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/[^A-Z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t))
    .join(" ");
}

async function secFetch(url, as = "text") {
  const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" } });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${url}`);
  return as === "json" ? response.json() : response.text();
}

function pad(cik) {
  return String(cik).padStart(10, "0");
}

async function loadManager([name, cik]) {
  const sub = await secFetch(`https://data.sec.gov/submissions/CIK${pad(cik)}.json`, "json");
  const recent = sub.filings?.recent;
  if (!recent) throw new Error("no filings");
  const filings = [];
  for (let i = 0; i < recent.form.length && filings.length < 2; i += 1) {
    if (recent.form[i] === "13F-HR") {
      filings.push({ accession: recent.accessionNumber[i], filed: recent.filingDate[i], period: recent.reportDate[i] });
    }
  }
  if (!filings.length) throw new Error("no 13F-HR");

  const snapshots = [];
  for (const filing of filings) {
    snapshots.push({ period: filing.period, filed: filing.filed, positions: await loadInfoTable(cik, filing.accession) });
  }
  return { name, secName: sub.name, latest: snapshots[0], prior: snapshots[1] || null };
}

async function loadInfoTable(cik, accession) {
  const folder = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, "")}`;
  const index = await secFetch(`${folder}/index.json`, "json");
  const files = (index.directory?.item || []).filter((f) => /\.xml$/i.test(f.name) && !/primary_doc/i.test(f.name));
  if (!files.length) throw new Error("no info table");
  files.sort((a, b) => Number(b.size || 0) - Number(a.size || 0));
  const xml = await secFetch(`${folder}/${files[0].name}`);

  const positions = {};
  for (const match of xml.matchAll(/<(?:\w+:)?infoTable>([\s\S]*?)<\/(?:\w+:)?infoTable>/gi)) {
    const block = match[1];
    if (/<(?:\w+:)?putCall>/i.test(block)) continue; // ignore options
    const issuer = tag(block, "nameOfIssuer");
    const value = Number(tag(block, "value"));
    const shares = Number(tag(block, "sshPrnamt"));
    if (!issuer || !Number.isFinite(value) || !Number.isFinite(shares)) continue;
    const key = normalizeName(issuer);
    const entry = (positions[key] = positions[key] || { shares: 0, value: 0 });
    entry.shares += shares;
    entry.value += value;
  }
  return positions;
}

function tag(block, name) {
  const m = block.match(new RegExp(`<(?:\\w+:)?${name}>([^<]*)<`, "i"));
  return m ? m[1].trim() : "";
}

let state = { data: null, loading: null };

async function cachePath(dir) {
  await mkdir(dir, { recursive: true });
  return path.join(dir, "13f-cache.json");
}

async function loadFromDisk(dir) {
  try {
    const cached = JSON.parse(await readFile(await cachePath(dir), "utf8"));
    if (cached?.fetchedAt && Date.now() - cached.fetchedAt < TTL_MS && cached.managers?.length) return cached;
  } catch {
    /* no cache */
  }
  return null;
}

async function refresh(dir) {
  const managers = [];
  const queue = [...MANAGERS];
  const workers = Array.from({ length: 3 }, async () => {
    while (queue.length) {
      const item = queue.shift();
      try {
        managers.push(await loadManager(item));
      } catch (error) {
        console.error(`13F: ${item[0]} skipped (${error.message})`);
      }
    }
  });
  await Promise.all(workers);
  const data = { fetchedAt: Date.now(), tracked: MANAGERS.length, managers };
  try {
    await writeFile(await cachePath(dir), JSON.stringify(data));
  } catch {
    /* cache is best-effort */
  }
  return data;
}

// Start loading (once) without blocking the caller.
export function warmThirteenF(cacheDir) {
  if (state.data || state.loading) return state.loading || Promise.resolve(state.data);
  state.loading = (async () => {
    const cached = await loadFromDisk(cacheDir);
    state.data = cached || (await refresh(cacheDir));
    state.loading = null;
    return state.data;
  })().catch((error) => {
    console.error(`13F load failed: ${error.message}`);
    state.loading = null;
    return null;
  });
  return state.loading;
}

// Resolve holdings for a company, waiting at most `waitMs` for data to be ready.
export async function findFundHoldings(cacheDir, names, waitMs = 20000) {
  const loading = warmThirteenF(cacheDir);
  if (!state.data) {
    await Promise.race([loading, new Promise((resolve) => setTimeout(resolve, waitMs))]);
  }
  if (!state.data) return { status: "loading" };

  const wanted = names.map(normalizeName).filter(Boolean);
  const matches = (key) => wanted.some((w) => key === w || (key.startsWith(`${w} `) && w.split(" ").length >= 2) || (w.startsWith(`${key} `) && key.split(" ").length >= 2));

  // Ignore managers whose newest 13F is well behind the rest (stopped filing).
  const newest = state.data.managers.reduce((max, m) => (m.latest.period > max ? m.latest.period : max), "");
  const cutoff = new Date(Date.parse(newest) - 200 * 86_400_000).toISOString().slice(0, 10);
  const current = state.data.managers.filter((m) => m.latest.period >= cutoff);

  const positions = [];
  const exits = [];
  for (const manager of current) {
    const latestKey = Object.keys(manager.latest.positions).find(matches);
    const priorKey = manager.prior ? Object.keys(manager.prior.positions).find(matches) : undefined;
    if (latestKey) {
      const now = manager.latest.positions[latestKey];
      const before = priorKey ? manager.prior.positions[priorKey] : null;
      let change = { type: before ? "unchanged" : "new", pct: 0 };
      if (before && before.shares > 0) {
        const pct = Math.round(((now.shares - before.shares) / before.shares) * 100);
        if (pct >= 5) change = { type: "added", pct };
        else if (pct <= -5) change = { type: "trimmed", pct };
      }
      positions.push({ manager: manager.name, shares: now.shares, value: now.value, change, period: manager.latest.period });
    } else if (priorKey) {
      exits.push({ manager: manager.name, period: manager.latest.period });
    }
  }
  positions.sort((a, b) => b.value - a.value);
  return { status: "ok", tracked: current.length, positions, exits, asOf: newest };
}
