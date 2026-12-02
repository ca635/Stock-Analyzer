// Macro backdrop for the Overview: rates (FRED), inflation and unemployment (BLS),
// and — for Energy names — crude oil and natural gas (EIA). Server-side only; keys
// come from .env. Everything degrades silently: if a call fails, that item is
// simply omitted. Results are cached for an hour.

const CACHE_MS = 60 * 60 * 1000;
const cache = { at: 0, value: null };

const getJson = async (url, options = {}) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(9000), ...options });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
};

async function fredLatest(env, seriesId) {
  const data = await getJson(
    `https://api.stlouisfed.org/fred/series/observations?series_id=${seriesId}&api_key=${env.FRED_API_KEY}&file_type=json&sort_order=desc&limit=10`
  );
  const obs = (data.observations || []).find((o) => o.value !== "." && Number.isFinite(Number(o.value)));
  return obs ? { value: Number(obs.value), date: obs.date } : null;
}

async function blsSeries(env) {
  const year = new Date().getUTCFullYear();
  const data = await getJson("https://api.bls.gov/publicAPI/v2/timeseries/data/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      seriesid: ["CUUR0000SA0", "LNS14000000"],
      startyear: String(year - 1),
      endyear: String(year),
      registrationkey: env.BLS_API_KEY,
    }),
  });
  if (data.status !== "REQUEST_SUCCEEDED") throw new Error("BLS request failed");
  const bySeries = {};
  for (const series of data.Results.series) {
    bySeries[series.seriesID] = series.data
      .filter((d) => /^M(0[1-9]|1[0-2])$/.test(d.period))
      .map((d) => ({ year: Number(d.year), month: Number(d.period.slice(1)), value: Number(d.value) }))
      .filter((d) => Number.isFinite(d.value)) // BLS marks unpublished months with "-"
      .sort((a, b) => b.year - a.year || b.month - a.month);
  }
  return bySeries;
}

async function eiaDaily(env, route, series, length = 75) {
  const data = await getJson(
    `https://api.eia.gov/v2/${route}/data/?api_key=${env.EIA_API_KEY}&frequency=daily&data[0]=value&facets[series][]=${series}&sort[0][column]=period&sort[0][direction]=desc&length=${length}`
  );
  const rows = (data.response?.data || []).filter((r) => Number.isFinite(Number(r.value)));
  if (!rows.length) return null;
  const latest = Number(rows[0].value);
  const older = rows[Math.min(rows.length - 1, 63)]; // ~3 months of trading days
  return { value: latest, date: rows[0].period, change3m: older ? ((latest / Number(older.value)) - 1) * 100 : null };
}

export async function fetchMacro(env, { includeEnergy = false } = {}) {
  const fresh = cache.value && Date.now() - cache.at < CACHE_MS;
  let base = fresh ? cache.value : null;

  if (!base) {
    base = { items: {}, asOf: null };
    const jobs = [];
    if (env.FRED_API_KEY) {
      jobs.push(fredLatest(env, "DGS10").then((r) => r && (base.items.tenYear = r)).catch(() => {}));
      jobs.push(fredLatest(env, "DGS2").then((r) => r && (base.items.twoYear = r)).catch(() => {}));
      jobs.push(fredLatest(env, "DFF").then((r) => r && (base.items.fedFunds = r)).catch(() => {}));
    }
    if (env.BLS_API_KEY) {
      jobs.push(
        blsSeries(env)
          .then((s) => {
            const cpi = s.CUUR0000SA0;
            // Latest month that has a published year-ago reading to compare against.
            for (const latest of cpi || []) {
              const prior = cpi.find((p) => p.year === latest.year - 1 && p.month === latest.month);
              if (prior) {
                base.items.cpiYoY = { value: (latest.value / prior.value - 1) * 100, date: `${latest.year}-${String(latest.month).padStart(2, "0")}` };
                break;
              }
            }
            const jobless = s.LNS14000000;
            if (jobless?.length) base.items.unemployment = { value: jobless[0].value, date: `${jobless[0].year}-${String(jobless[0].month).padStart(2, "0")}` };
          })
          .catch(() => {})
      );
    }
    await Promise.all(jobs);
    base.asOf = Object.values(base.items).map((i) => i.date).sort().pop() || null;
    if (Object.keys(base.items).length) cache.value = base;
    cache.at = Date.now();
  }

  const result = { items: { ...base.items }, asOf: base.asOf };
  if (includeEnergy && env.EIA_API_KEY) {
    await Promise.all([
      eiaDaily(env, "petroleum/pri/spt", "RWTC").then((r) => r && (result.items.wti = r)).catch(() => {}),
      eiaDaily(env, "natural-gas/pri/fut", "RNGWHHD").then((r) => r && (result.items.natGas = r)).catch(() => {}),
    ]);
  }
  return result;
}
