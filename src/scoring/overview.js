// Builds the "Overview" snapshot shown first on the dashboard.
//
// Everything here is derived from data the app already has (plus a business
// description and 13F holdings passed in as `extras`). Anything that cannot be
// supported by data is reported as "Not available." — nothing is guessed. The
// 1-10 scores are research signals computed from the same category scores and
// sector bands the rest of the app uses; they are not investment advice.

import { parseMetricNumber as num } from "./flags.js";
import { trendScore, analystGrade } from "./signals.js";
import { riskFromAnalysis } from "./risk.js";
import { actionLabel, ratingFlag } from "./analystFirms.js";

const NA = "Not available.";
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const isNum = Number.isFinite;
const has = (v) => v !== undefined && v !== null && v !== "" && v !== "N/A" && !/^Not applicable/i.test(String(v));

function money(n) {
  if (!isNum(n)) return null;
  return n >= 1000 ? `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : `$${n.toFixed(2)}`;
}

function signed(n, digits = 0) {
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
}

export function buildOverview(a, extras = {}) {
  const cats = a.categoryScores || {};
  // Scores now come from the rated rows (see rowScores.js); the raw feed scores are only a fallback.
  const catScore = (name) => a.scoringBreakdown?.find((r) => r.category === name)?.score;
  const subScore = (category, key) => a.subScores?.[category]?.find((s) => s.key === key)?.score;
  const bands = a.scoringProfile?.bands || {};
  const sector = a.scoringProfile?.sector || a.snapshot?.sector || "its sector";
  const price = num(a.snapshot?.currentPrice);
  const hi = num(a.high52);
  const lo = num(a.low52);
  const ma50 = num(a.ma50);
  const ma200 = num(a.ma200);
  const rsi = num(a.rsi);
  const beta = num(a.beta);
  const vol = num(a.volatility);

  // Revenue growth is meaningless for lenders and insurers (their "revenue" is interest and premiums
  // mixed with trading), but it is fine for asset managers, exchanges and payment networks.
  const fKind = a.scoringProfile?.financialKind;
  const revenueMeaningful = !["bank", "capitalMarkets", "insurance"].includes(fKind) && sector !== "Financials" || ["assetManager", "exchange", "payments", "other"].includes(fKind);
  const profile = a.scoringProfile || {};
  // Wording for what valuation is judged against.
  const normsLabel = profile.peerBased ? `its ${profile.peerCount} closest peers` : `${sector} norms`;
  const sectorLabel = profile.peerBased ? "its peers" : sector;
  const macroItems = extras.macro?.items || {};
  const tenYear = macroItems.tenYear?.value;
  const peForYield = num(a.pe);
  const earningsYield = isNum(peForYield) && peForYield > 0 ? 100 / peForYield : null;
  // Equity risk premium proxy: earnings yield minus the 10-year Treasury yield (pts).
  const erp = isNum(earningsYield) && isNum(tenYear) ? earningsYield - tenYear : null;
  const sections = [];

  // 1. WHAT IT DOES
  sections.push({
    key: "business",
    title: "What it does",
    body: [extras.description || NA],
  });

  // 2. MARKET VALUE
  const marketBody = [];
  if (isNum(price)) {
    marketBody.push(`Trading at ${a.snapshot.currentPrice}${has(a.snapshot.marketCap) ? ` with a market cap of ${a.snapshot.marketCap}` : ""}.`);
  }
  if (isNum(price) && isNum(hi) && isNum(lo) && hi > lo) {
    const pos = clamp(((price - lo) / (hi - lo)) * 100, 0, 100);
    const below = has(a.distHigh) ? ` — ${a.distHigh.replace("-", "")} below the high` : "";
    marketBody.push(`It sits about ${Math.round(pos)}% of the way up its 52-week range (${a.low52} to ${a.high52})${below}.`);
  }
  const marketStats = [];
  if (isNum(price)) marketStats.push({ label: "Price", value: a.snapshot.currentPrice });
  if (has(a.snapshot?.marketCap)) marketStats.push({ label: "Market cap", value: a.snapshot.marketCap });
  const range = isNum(price) && isNum(hi) && isNum(lo) && hi > lo
    ? { low: a.low52, high: a.high52, pos: Math.round(clamp(((price - lo) / (hi - lo)) * 100, 0, 100)), fromHigh: has(a.distHigh) ? a.distHigh : null }
    : null;
  sections.push({ key: "market", title: "Market value", body: marketBody.length ? marketBody : [NA], stats: marketStats, range });

  // 3. FUNDAMENTALS
  const peNum = num(a.pe);
  const peBand = bands.pe;
  let peText = null;
  if (has(a.pe) && isNum(peNum)) {
    if (profile.peerBased && isNum(profile.peerMedians?.pe)) {
      const med = profile.peerMedians.pe;
      const times = med > 0 ? ` (similar companies typically trade at ${med.toFixed(1)}x)` : "";
      peText = `P/E ${a.pe}${times}`;
    } else if (peBand) {
      const lowEnd = Math.min(peBand[0], peBand[1]);
      const highEnd = Math.max(peBand[0], peBand[1]);
      const where = peNum < lowEnd ? "below" : peNum > highEnd ? "above" : "within";
      peText = `P/E ${a.pe} (${where} the usual ${sector} range of ${lowEnd}–${highEnd}x)`;
    } else {
      peText = `P/E ${a.pe}`;
    }
  }
  const debtText = has(a.debtEquity)
    ? `debt-to-equity of ${a.debtEquity}`
    : has(a.netDebtEbitda) ? `net debt-to-EBITDA of ${a.netDebtEbitda}` : null;
  const fundParts = [
    revenueMeaningful && has(a.revGrowth) ? `revenue growth of ${a.revGrowth} over the past year` : null,
    !revenueMeaningful && has(a.epsGrowth) ? `earnings-per-share growth of ${a.epsGrowth} over the past year` : null,
    has(a.netMargin) ? `net profit margin of ${a.netMargin}` : null,
    debtText,
    has(a.fcf) ? `free cash flow of ${a.fcf}` : null,
  ].filter(Boolean);
  sections.push({
    key: "fundamentals",
    title: "Fundamentals",
    body: [
      fundParts.length ? `${capitalize(fundParts.join(", "))}.` : NA,
      ...(extras.nasdaq?.surprises
        ? [`Earnings beat analyst expectations in ${extras.nasdaq.surprises.beats} of the last ${extras.nasdaq.surprises.quarters} quarters (on average ${extras.nasdaq.surprises.avgSurprisePct >= 0 ? "above" : "below"} expectations by ${Math.abs(extras.nasdaq.surprises.avgSurprisePct).toFixed(1)}%).`]
        : []),
    ],
  });

  // 4. VALUATION  and  5. PRICE MOMENTUM  (two categories; the entry zone belongs to momentum)
  const valScore = catScore("Valuation") ?? cats["Valuation / Ratios"];
  const momScore = catScore("Price Momentum") ?? cats["Price Momentum / Technicals"];
  const trend = trendScore({ price, ma50, ma200, rsi, high52: hi });
  const trendBits = [];
  if (isNum(ma50) && isNum(price)) trendBits.push(`${pctVs(price / ma50 - 1)} its 50-day average price`);
  if (isNum(ma200) && isNum(price)) trendBits.push(`${pctVs(price / ma200 - 1)} its 200-day average`);
  if (isNum(rsi)) trendBits.push(`RSI is ${rsi.toFixed(0)}, ${rsi >= 70 ? "which suggests it may be overbought" : rsi <= 30 ? "which suggests it may be oversold" : "a neutral reading"}`);
  const yieldClause = isNum(erp)
    ? `earnings yield (profit as a share of price) is ${earningsYield.toFixed(1)}%, ${erp >= 0 ? `${erp.toFixed(1)} points above` : `${Math.abs(erp).toFixed(1)} points below`} the ${tenYear.toFixed(2)}% 10-year Treasury yield`
    : null;
  const priceBits = [peText, yieldClause].filter(Boolean);
  const valuationBody = [];
  if (priceBits.length) valuationBody.push(`${capitalize(priceBits.join("; "))}.`);
  if (isNum(valScore)) valuationBody.push(`The valuation score is ${valScore}/100 compared with ${normsLabel}.`);
  sections.push({ key: "valuation", title: "Valuation", body: valuationBody.length ? valuationBody : [NA] });

  const momentumBody = [];
  if (trendBits.length && isNum(trend)) {
    momentumBody.push(`The price trend looks ${trend >= 60 ? "healthy" : trend >= 40 ? "mixed" : "weak"}: the stock is ${trendBits.join("; ")}.`);
  }
  if (isNum(momScore)) momentumBody.push(`The momentum score is ${momScore}/100.`);
  const zone = entryZone(price, ma50, ma200, lo);
  momentumBody.push(
    zone
      ? `Price area to watch: ${money(zone.low)}–${money(zone.high)} (${zone.why}). This is a chart-based reference, not advice.`
      : "Price area to watch: Not available."
  );
  sections.push({ key: "momentum", title: "Price momentum", body: momentumBody });

  // 5. UPSIDE
  const targets = (a.tabs?.analystTargets || [])
    .filter((r) => r.sourceUrl || /marketbeat/i.test(r.source || ""))
    .map((r) => num(r.target))
    .filter((v) => isNum(v) && v > 0);
  const upsideBody = [];
  const consensus = extras.analyst && isNum(extras.analyst.mean) ? extras.analyst : null; // Yahoo
  const nq = extras.nasdaq || {};
  const nqConsensus = nq.consensus && isNum(nq.consensus.mean) ? nq.consensus : null; // Nasdaq
  const marketBeatAvg = targets.length ? targets.reduce((s, v) => s + v, 0) / targets.length : null;
  const sourceMeans = [consensus?.mean, nqConsensus?.mean].filter(isNum);
  const firms = extras.firms || null; // named firms' latest targets (Yahoo rating history)
  const aggregateAvg = sourceMeans.length ? sourceMeans.reduce((s, v) => s + v, 0) / sourceMeans.length : marketBeatAvg;
  const targetAvg = firms ? firms.mean : aggregateAvg;
  if (isNum(targetAvg) && isNum(price)) {
    const upside = (targetAvg / price - 1) * 100;
    const rangeSrc = consensus && isNum(consensus.low) ? consensus : nqConsensus;
    const bits = [];
    if (firms) {
      bits.push(`based on the latest targets from ${firms.count} firms in the last ${firms.windowDays} days`);
      bits.push(`lowest ${money(firms.low.value)}, highest ${money(firms.high.value)}`);
    } else {
      if (consensus && nqConsensus) bits.push(`Yahoo says ${money(consensus.mean)}, Nasdaq says ${money(nqConsensus.mean)}`);
      else if (consensus) bits.push(consensus.count ? `based on ${consensus.count} analysts` : "analyst consensus");
      else if (nqConsensus) bits.push("based on Nasdaq's analyst consensus");
      else bits.push(`based on ${targets.length} recent targets`);
      if (rangeSrc && isNum(rangeSrc.low) && isNum(rangeSrc.high)) bits.push(`lowest ${money(rangeSrc.low)}, highest ${money(rangeSrc.high)}`);
    }
    let line = `Analysts' average 12-month price target is ${money(targetAvg)}, which is ${Math.abs(upside).toFixed(1)}% ${upside >= 0 ? "above" : "below"} today's price (${bits.join("; ")}).`;
    if (nqConsensus && isNum(nqConsensus.buy) && isNum(nqConsensus.hold) && isNum(nqConsensus.sell)) {
      line += ` Analyst ratings: ${nqConsensus.buy} say buy, ${nqConsensus.hold} say hold, ${nqConsensus.sell} say sell.`;
    }
    upsideBody.push(line);
  } else {
    upsideBody.push("Analyst average price target: Not available.");
  }
  const growthSignals = [
    ...(revenueMeaningful ? [["revenue growth", num(a.revGrowth), a.revGrowth]] : []),
    ["EPS growth", num(a.epsGrowth), a.epsGrowth],
    ...(revenueMeaningful ? [["yearly revenue growth over 3 years", num(a.revCagr), a.revCagr]] : []),
    ["yearly earnings-per-share growth over 3 years", num(a.epsCagr), a.epsCagr],
  ].filter(([, n]) => isNum(n));
  const fy = nq.forecast;
  let forwardLine = null;
  if (fy && fy.length >= 2 && fy[0].eps > 0) {
    const g = (fy[1].eps / fy[0].eps - 1) * 100;
    const rev = isNum(fy[0].up) && isNum(fy[0].down) ? `; recently ${fy[0].up} analysts raised and ${fy[0].down} lowered this estimate` : "";
    forwardLine = `Analysts expect earnings per share of ${money(fy[0].eps)} for the year ending ${fy[0].fiscalEnd} and ${money(fy[1].eps)} for the year after, a ${g >= 0 ? "rise" : "drop"} of ${Math.abs(g).toFixed(1)}%${rev}.`;
  }
  if (growthSignals.length) {
    const best = growthSignals.sort((x, y) => y[1] - x[1])[0];
    const signal = `Its strongest growth number is ${best[0]} of ${best[2]}.`;
    upsideBody.push(forwardLine ? `${forwardLine} ${signal}` : `${signal} The data does not say what is driving it.`);
  } else if (forwardLine) {
    upsideBody.push(forwardLine);
  } else {
    upsideBody.push("Main growth driver: Not available.");
  }
  const analystPanel = buildAnalystPanel(a, price, consensus, nqConsensus, targetAvg, firms, extras.firmActions);
  sections.push({ key: "upside", title: "Analyst & sentiment", body: upsideBody });

  // 6. RISK (10 = highest). Same calculation that adjusts the headline grade (risk.js).
  const shortInt = extras.nasdaq?.shortInterest;
  const risk = a.risk || riskFromAnalysis(a, shortInt);
  const riskScore = risk.score;
  const shortPct = risk.factors.find((f) => f.key === "short")?.value ?? null;
  const riskText = {
    volatility: (f) => `The price swings a lot (about ${f.value.toFixed(0)}% up or down over a typical year)`,
    beta: (f) => `It tends to move more than the overall market (beta ${f.value.toFixed(2)})`,
    balance: (f) => `Its balance sheet is weak, scoring ${f.value}/100${has(a.debtEquity) ? ` (debt-to-equity ${a.debtEquity})` : ""}`,
    valuation: (f) => `The stock is ${f.value < 30 ? "expensive" : "somewhat expensive"} compared with ${sectorLabel} (valuation ${f.value}/100), so there is less room for error`,
    short: (f) => `Many investors are betting against it (${f.value.toFixed(1)}% of shares are sold short)`,
    liquidity: () => `Thinly traded (average volume ${a.avgVolume}), so shares can be hard to sell`,
    coverage: (f) => `Profit covers interest only ${f.value.toFixed(1)}× over, leaving little room for a bad year`,
  };
  const riskMin = { volatility: 1.5, beta: 0.8, balance: 1, valuation: 1, short: 1, liquidity: 0.7, coverage: 0.5 };
  const topRisks = risk.factors
    .filter((f) => f.points >= riskMin[f.key])
    .sort((x, y) => y.rank - x.rank)
    .slice(0, 2)
    .map((f) => riskText[f.key](f));
  const riskBody = [];
  if (topRisks.length) riskBody.push(`${topRisks.join(". ")}.`);
  const volBits = [isNum(vol) ? `the price typically moves about ${vol.toFixed(0)}% up or down over a year` : null, isNum(beta) ? `beta is ${beta.toFixed(2)} (1.0 means it moves with the market; higher means bigger swings)` : null].filter(Boolean);
  if (volBits.length) riskBody.push(`${capitalize(volBits.join("; "))}.`);
  if (isNum(shortPct)) {
    const dtc = shortInt.daysToCover && isNum(shortInt.daysToCover) ? `it would take about ${shortInt.daysToCover.toFixed(1)} days of normal trading to buy those shares back` : null;
    const chg = isNum(shortInt.changePct) ? `${shortInt.changePct >= 0 ? "up" : "down"} ${Math.abs(shortInt.changePct).toFixed(0)}% since the last report` : null;
    const detail = [dtc, chg].filter(Boolean).join(", ");
    riskBody.push(`${shortPct.toFixed(1)}% of shares are sold short (investors betting the price will fall)${detail ? `; ${detail}` : ""}.`);
  }
  const riskLevel = isNum(riskScore) ? `Overall risk level: ${riskScore}/10 (10 = highest risk).` : null;
  sections.push({ key: "risk", title: "Risk", riskLevel, body: riskBody.length ? riskBody : [NA] });

  // 7 / 8. BULL & BEAR
  const prof = subScore("Fundamentals", "Profitability / Quality") ?? cats["Profitability / Quality"];
  const growth = subScore("Fundamentals", "Growth") ?? cats.Growth;
  const bs = subScore("Fundamentals", "Balance Sheet / Fundamentals") ?? cats["Balance Sheet / Fundamentals"];
  const upsidePct = isNum(targetAvg) && isNum(price) ? (targetAvg / price - 1) * 100 : null;

  const insider = extras.nasdaq?.insiders;
  const f0 = extras.nasdaq?.forecast?.[0];
  const sur = extras.nasdaq?.surprises;
  const bull = [];
  if (isNum(prof) && prof >= 65) bull.push([prof - 65, `Very profitable${has(a.netMargin) ? ` (net profit margin ${a.netMargin}${has(a.roe) ? `, return on equity ${a.roe}` : ""})` : ""}`]);
  if (isNum(growth) && growth >= 60) bull.push([growth - 60, `Growing well${revenueMeaningful && has(a.revGrowth) ? ` (revenue ${a.revGrowth}${has(a.epsGrowth) ? `, earnings per share ${a.epsGrowth}` : ""})` : has(a.epsGrowth) ? ` (earnings per share ${a.epsGrowth})` : ""}`]);
  if (isNum(bs) && bs >= 65) bull.push([bs - 65, "A strong balance sheet helps it invest and get through downturns"]);
  if (isNum(valScore) && valScore >= 60) bull.push([valScore - 60, `The price looks reasonable compared with ${sectorLabel}${has(a.pe) ? ` (P/E ${a.pe})` : ""}`]);
  if (isNum(price) && isNum(ma200) && price > ma200) bull.push([10, `The price is in an uptrend, ${Math.abs((price / ma200 - 1) * 100).toFixed(1)}% above its 200-day average`]);
  if (isNum(upsidePct) && upsidePct > 10) bull.push([upsidePct - 10, `Analysts' average target is ${upsidePct.toFixed(0)}% above today's price`]);
  const tTrend = analystPanel?.trend;
  if (tTrend && isNum(tTrend.change3m) && tTrend.change3m >= 8) bull.push([tTrend.change3m, `Analysts have raised their average price target ${tTrend.change3m.toFixed(0)}% over three months`]);
  if (isNum(erp) && erp >= 2) bull.push([erp * 3, `Earnings yield (${earningsYield.toFixed(1)}%) is well above the 10-year Treasury yield (${tenYear.toFixed(2)}%)`]);
  const wti = macroItems.wti;
  if (sector === "Energy" && wti && isNum(wti.change3m)) {
    if (wti.change3m >= 10) bull.push([wti.change3m, `Crude oil is up ${wti.change3m.toFixed(0)}% over three months (WTI ${money(wti.value)}), a tailwind for energy earnings`]);
  }
  if (insider && isNum(insider.buys12) && insider.buys12 >= 3 && insider.buys12 >= (insider.sells12 || 0) * 0.5) bull.push([insider.buys12, `Company insiders bought shares on the open market ${insider.buys12} times in the past year`]);
  if (f0 && isNum(f0.up) && isNum(f0.down) && f0.up - f0.down >= 3 && (f0.count || 0) >= 5) bull.push([f0.up - f0.down, `Analysts are raising their earnings estimates for the year ending ${f0.fiscalEnd} (${f0.up} raised, ${f0.down} lowered)`]);
  if (sur && sur.quarters >= 3 && sur.beats === sur.quarters) bull.push([sur.avgSurprisePct, `Earnings beat analyst expectations in each of the last ${sur.quarters} quarters`]);
  const divYears = num(a.dividend?.years);
  if (isNum(divYears) && divYears >= 5) bull.push([divYears, `Has raised its dividend for ${divYears} years in a row`]);

  const bear = [];
  if (isNum(valScore) && valScore <= 35) bear.push([35 - valScore, `The stock is expensive compared with ${sectorLabel}${has(a.pe) ? ` (P/E ${a.pe})` : ""}, so good news may already be in the price`]);
  if (isNum(growth) && growth <= 40) bear.push([40 - growth, `Growth is slow${revenueMeaningful && has(a.revGrowth) ? ` (revenue ${a.revGrowth})` : has(a.epsGrowth) ? ` (EPS ${a.epsGrowth})` : ""}`]);
  if (isNum(bs) && bs <= 40) bear.push([40 - bs, `Balance-sheet strength is weak${has(a.debtEquity) ? ` (debt-to-equity ${a.debtEquity})` : ""}`]);
  if (isNum(prof) && prof <= 40) bear.push([40 - prof, "Profits are lower than is typical for its sector"]);
  if (isNum(price) && isNum(ma200) && price < ma200) bear.push([10, `The price is ${Math.abs((price / ma200 - 1) * 100).toFixed(1)}% below its 200-day average, which is a weak trend`]);
  if (isNum(upsidePct) && upsidePct < 0) bear.push([-upsidePct, `Analysts' average target is ${Math.abs(upsidePct).toFixed(0)}% below today's price`]);
  if (tTrend && isNum(tTrend.change3m) && tTrend.change3m <= -8) bear.push([-tTrend.change3m, `Analysts have cut their average price target ${Math.abs(tTrend.change3m).toFixed(0)}% over three months`]);
  if (isNum(erp) && erp <= -1.5) bear.push([-erp * 3, `Earnings yield (${earningsYield.toFixed(1)}%) is ${Math.abs(erp).toFixed(1)} points below the 10-year Treasury yield (${tenYear.toFixed(2)}%), so the price assumes strong growth`]);
  if (sector === "Energy" && wti && isNum(wti.change3m) && wti.change3m <= -10) bear.push([-wti.change3m, `Crude oil is down ${Math.abs(wti.change3m).toFixed(0)}% over three months (WTI ${money(wti.value)}), pressuring energy earnings`]);
  if (insider && isNum(insider.sells12) && insider.sells12 >= 10 && insider.buys12 === 0) bear.push([3, `Company insiders only sold shares (${insider.sells12} sales, no purchases) in the past year`]);
  if (f0 && isNum(f0.up) && isNum(f0.down) && f0.down - f0.up >= 3 && (f0.count || 0) >= 5) bear.push([f0.down - f0.up, `Analysts are lowering their earnings estimates for the year ending ${f0.fiscalEnd} (${f0.down} lowered, ${f0.up} raised)`]);
  if (sur && sur.quarters >= 3 && sur.beats <= 1) bear.push([6, `Earnings missed or only matched analyst expectations in ${sur.quarters - sur.beats} of the last ${sur.quarters} quarters`]);
  if (isNum(shortPct) && shortPct >= 10) bear.push([shortPct, `${shortPct.toFixed(1)}% of shares are sold short, a sign many investors expect the price to fall`]);
  if (isNum(vol) && vol >= 40) bear.push([vol - 40, `Big price swings (about ${vol.toFixed(0)}% up or down over a typical year)`]);
  if (isNum(price) && isNum(hi) && isNum(lo) && hi > lo && (price - lo) / (hi - lo) >= 0.95) bear.push([8, "The price is near its 52-week high, so there is little cushion if sentiment turns"]);

  const topOf = (list) => (list.length ? [...list].sort((x, y) => y[0] - x[0])[0][1] : null);
  const reportFacts = { bull: topOf(bull), bear: topOf(bear) };
  const topItems = (list) => [...list].sort((x, y) => y[0] - x[0]).slice(0, 3).map(([, text]) => text);
  sections.push({ key: "bull", title: "Bull case", body: [listSentence(bull)], items: topItems(bull) });
  sections.push({ key: "bear", title: "Bear case", body: [bear.length ? listSentence(bear) : "No notable weaknesses were flagged by the data."], items: topItems(bear) });

  // 9. NOTABLE HOLDERS
  const holderBody = [];
  holderBody.push("Politician trades: not available, because no free data source for them is connected.");

  const inst = extras.nasdaq?.institutions;
  const haveInst = Boolean(inst && (inst.top?.length || isNum(inst.ownershipPct)));
  if (haveInst) {
    const top = (inst.top || []).slice(0, 3)
      .map((t) => `${t.name} (${compactShares(t.shares)}${isNum(t.changePct) && t.changePct !== 0 ? `, ${t.changePct > 0 ? "added" : "trimmed"} ${Math.abs(t.changePct).toFixed(1)}% since its prior filing` : ""})`)
      .join(", ");
    const ownPct = isNum(inst.ownershipPct) ? (inst.ownershipPct > 100 ? "Institutions (funds, banks and other big investors) own most of the shares (the data source reports more than 100% because some holdings are counted twice)" : `Institutions (funds, banks and other big investors) own about ${Math.round(inst.ownershipPct)}% of the shares`) : "Institutional ownership is not available";
    holderBody.push(`${ownPct}${top ? `. Largest holders: ${top}` : ""}.`);
  }

  const insd = extras.nasdaq?.insiders;
  if (insd && [insd.buys12, insd.sells12].some(isNum)) {
    if ((insd.buys12 || 0) + (insd.sells12 || 0) === 0) {
      holderBody.push("Company insiders (executives and directors): no trades reported in the past 12 months.");
    } else {
      holderBody.push(
        `Company insiders (executives and directors) bought shares on the open market ${insd.buys12 ?? 0} times and sold ${insd.sells12 ?? 0} times in the past year. In the last 3 months: ${insd.buys3 ?? 0} buys and ${insd.sells3 ?? 0} sales.`
      );
    }
  }

  // Famous-manager 13F line. When Nasdaq's institution list is shown, skip managers it
  // already named so the same name isn't repeated.
  if (extras.funds?.status === "ok") {
    const named = (inst?.top || []).slice(0, 3).map((t) => String(t.name || "").toLowerCase());
    const fresh = extras.funds.positions.filter((p) => !named.some((n) => n.includes(p.manager.split(" ")[0].toLowerCase())));
    const list = haveInst ? fresh : extras.funds.positions;
    if (list.length) {
      const exits = extras.funds.exits?.length
        ? ` Sold out completely since the prior quarter: ${extras.funds.exits.slice(0, 2).map((e) => e.manager).join(", ")}.`
        : "";
      holderBody.push(`Well-known fund managers (from filings as of ${extras.funds.asOf}): ${list.slice(0, 2).map(describeFund).join("; ")}.${exits}`);
    } else if (!haveInst) {
      holderBody.push(`Well-known fund managers: none of the ${extras.funds.tracked} we track hold this stock.`);
    }
  } else if (!haveInst) {
    holderBody.push(extras.funds?.status === "loading"
      ? "Well-known fund managers: still loading, refresh in a minute."
      : "Well-known fund managers: not available.");
  }
  const holderRows = [];
  if (haveInst) {
    if (isNum(inst.ownershipPct)) {
      holderRows.push({ label: "Institutions own", value: inst.ownershipPct > 100 ? "Most of the shares" : `about ${Math.round(inst.ownershipPct)}% of shares`, note: inst.ownershipPct > 100 ? "the data source reports over 100% because it double-counts some holdings" : "" });
    }
    for (const t of (inst.top || []).slice(0, 3)) {
      const ch = t.changePct;
      holderRows.push({
        label: shortName(t.name),
        value: compactShares(t.shares),
        note: isNum(ch) && ch !== 0 ? `${ch > 0 ? "▲ added" : "▼ trimmed"} ${Math.abs(ch).toFixed(1)}% since its prior filing` : "",
        tone: isNum(ch) && ch > 0 ? "green" : isNum(ch) && ch < 0 ? "red" : "",
      });
    }
  }
  if (insd && [insd.buys12, insd.sells12].some(isNum) && (insd.buys12 || 0) + (insd.sells12 || 0) > 0) {
    const b = insd.buys12 || 0;
    const sl = insd.sells12 || 0;
    holderRows.push({
      label: "Insider trades, past year",
      value: `${b} buys · ${sl} sells`,
      note: `last 3 months: ${insd.buys3 ?? 0} buys · ${insd.sells3 ?? 0} sells`,
      tone: b === 0 && sl >= 10 ? "red" : b >= sl ? "green" : "",
    });
  }
  if (extras.funds?.status === "ok") {
    const named = (inst?.top || []).slice(0, 3).map((t) => String(t.name || "").toLowerCase());
    const fresh = extras.funds.positions.filter((p) => !named.some((n) => n.includes(p.manager.split(" ")[0].toLowerCase())));
    for (const p of (haveInst ? fresh : extras.funds.positions).slice(0, 2)) holderRows.push(fundRow(p));
    if (extras.funds.exits?.length) holderRows.push({ label: "Sold out entirely", value: extras.funds.exits.slice(0, 2).map((e) => e.manager).join(", "), note: "since the prior quarter", tone: "red" });
  }
  sections.push({ key: "holders", title: "Notable holders", body: holderBody, rows: holderRows });


  const macro = buildMacroStrip(macroItems, sector);
  const used = ["Finnhub", "SEC EDGAR", "Yahoo Finance"];
  if (macroItems.tenYear || macroItems.fedFunds) used.push("FRED");
  if (macroItems.cpiYoY || macroItems.unemployment) used.push("BLS");
  if (macroItems.wti && sector === "Energy") used.push("EIA");
  if (!consensus && targets.length) used.push("MarketBeat");
  if (extras.descriptionSource === "Wikipedia") used.push("Wikipedia");
  if (extras.nasdaq?.ok) used.push("Nasdaq");
  if (extras.funds?.status === "ok") used.push("SEC 13F filings");
  // The five scored categories. Their scores come from the weights table in the browser;
  // the server supplies the plain-English "what" and "why" and the supporting detail.
  const byKey = Object.fromEntries(sections.map((x) => [x.key, x]));
  const info = (key) => byKey[key];
  const categories = {
    Fundamentals: { why: info("fundamentals").body[0], detail: info("fundamentals").body },
    Valuation: { why: info("valuation").body[0], detail: info("valuation").body },
    "Price Momentum": { why: info("momentum").body[0], detail: info("momentum").body },
    "Analyst & Sentiment": { why: info("upside").body[0], detail: info("upside").body },
    Risk: {
      why: topRisks.length ? `${topRisks.join(". ")}.` : riskLevel || NA,
      detail: [...(riskLevel ? [riskLevel] : []), ...info("risk").body],
      level: isNum(riskScore) ? riskScore : null,
    },
  };
  // Key figures shown on the Overview cards (colours come from the same sector-judged flags
  // as the data tabs).
  const compact = (list) => list.filter(Boolean);
  const peerNote = profile.peerBased && isNum(profile.peerMedians?.pe) ? `peers ${profile.peerMedians.pe.toFixed(1)}x` : "";
  const ratingsPanel = analystPanel?.ratings;
  const buyShare = ratingsPanel ? ratingsPanel.buy / Math.max(1, ratingsPanel.buy + ratingsPanel.hold + ratingsPanel.sell) : null;
  const sellShare = ratingsPanel ? ratingsPanel.sell / Math.max(1, ratingsPanel.buy + ratingsPanel.hold + ratingsPanel.sell) : null;
  const epsNext = fy && fy.length >= 2 && fy[0].eps > 0 ? (fy[1].eps / fy[0].eps - 1) * 100 : null;
  const isBank = fKind === "bank" || fKind === "capitalMarkets";
  categories.Fundamentals.stats = isBank
    ? compact([
        statRow(a, "profitability", "Efficiency Ratio", "Efficiency ratio", { sub: "lower is better" }) || statRow(a, "profitability", "Efficiency Ratio (broker-dealer)", "Efficiency ratio", { sub: "lower is better" }),
        statRow(a, "profitability", "Net Interest Margin (est.)", "Interest margin"),
        statRow(a, "profitability", "Return on Equity", "Return on equity"),
        statRow(a, "fundamentals", "Tangible Equity / Assets", "Tangible equity / assets") || statRow(a, "fundamentals", "Tangible Equity / Assets (broker-dealer)", "Tangible equity / assets"),
        statRow(a, "fundamentals", "Cost of Risk", "Cost of risk"),
        statRow(a, "growth", "EPS Growth YoY", "EPS growth"),
      ]).slice(0, 4)
    : compact([
        revenueMeaningful ? statRow(a, "growth", "Revenue Growth YoY", "Revenue growth") : statRow(a, "growth", "EPS Growth YoY", "EPS growth"),
        statRow(a, "profitability", "Net Profit Margin", "Net margin"),
        statRow(a, "ratios", "Debt-to-Equity", "Debt / equity"),
        statRow(a, "fundamentals", "Free Cash Flow", "Free cash flow"),
      ]);
  categories.Valuation.stats = compact([
    statRow(a, "ratios", "P/E Ratio", "P/E", { sub: peerNote }),
    statRow(a, "ratios", "Forward P/E", "Forward P/E"),
    statRow(a, "ratios", "Price-to-Tangible-Book", "Price / tangible book"),
    statRow(a, "ratios", "EV/EBITDA", "EV / EBITDA"),
    isNum(erp) ? { label: "Earnings yield", value: `${earningsYield.toFixed(1)}%`, sub: `10-yr Treasury ${tenYear.toFixed(2)}%`, tone: erp >= 0 ? "green" : erp <= -1.5 ? "red" : "yellow" } : null,
  ]);
  categories["Price Momentum"].stats = compact([
    statRow(a, "priceMetrics", "Price vs 50-Day Moving Average", "vs 50-day average"),
    statRow(a, "priceMetrics", "Price vs 200-Day Moving Average", "vs 200-day average"),
    statRow(a, "priceMetrics", "RSI", "RSI", { sub: isNum(rsi) ? (rsi >= 70 ? "overbought?" : rsi <= 30 ? "oversold?" : "neutral") : "" }),
    statRow(a, "priceMetrics", "1-Year Return", "1-year return"),
  ]);
  categories["Analyst & Sentiment"].stats = compact([
    isNum(targetAvg) && isNum(price)
      ? { label: "Avg. price target", value: money(targetAvg), sub: `${signed((targetAvg / price - 1) * 100, 1)} vs price`, tone: (targetAvg / price - 1) * 100 >= 10 ? "green" : (targetAvg / price - 1) * 100 < 0 ? "red" : "yellow" }
      : null,
    ratingsPanel ? { label: "Ratings", value: `${ratingsPanel.buy} Buy · ${ratingsPanel.hold} Hold · ${ratingsPanel.sell} Sell`, tone: buyShare >= 0.6 ? "green" : sellShare >= 0.3 ? "red" : "yellow" } : null,
    isNum(epsNext) ? { label: "Next-year EPS estimate", value: signed(epsNext, 1), tone: epsNext >= 8 ? "green" : epsNext < 0 ? "red" : "yellow" } : null,
    sur && sur.quarters >= 3 ? { label: "Earnings beats", value: `${sur.beats} of ${sur.quarters} quarters`, tone: sur.beats === sur.quarters ? "green" : sur.beats <= 1 ? "red" : "yellow" } : null,
  ]);
  categories.Risk.stats = compact([
    isNum(riskScore) ? { label: "Risk level", value: `${riskScore}/10`, sub: "10 = highest", tone: riskScore <= 3 ? "green" : riskScore >= 7 ? "red" : "yellow" } : null,
    statRow(a, "priceMetrics", "Volatility", "Volatility", { sub: "yearly swing" }),
    statRow(a, "priceMetrics", "Beta", "Beta", { sub: "1.0 = market" }),
    isNum(shortPct) ? { label: "Short interest", value: `${shortPct.toFixed(1)}%`, sub: "of shares", tone: shortPct >= 10 ? "red" : shortPct >= 5 ? "yellow" : "green" } : null,
  ]);
  const FACT_KEYS = ["business", "market", "bull", "bear", "holders"];
  return {
    sections: FACT_KEYS.map((k) => byKey[k]).filter(Boolean),
    categories,
    reportFacts,
    analystPanel,
    notice: profile.override
      ? `Manual sector override: every score on this tab is for ${sector}, not ${profile.detectedSector || "the detected sector"}.`
      : null,
    macro,
    sources: `Sources: ${used.join(", ")}. Data as of ${a.snapshot?.lastUpdated || "Not available"}.`,
    disclaimer: "Scores are research signals computed from the data shown in this app, not investment advice.",
  };
}

function entryZone(price, ma50, ma200, low52) {
  if (!isNum(price)) return null;
  if (isNum(ma50) && price > ma50 * 1.05) {
    return { low: ma50 * 0.99, high: ma50 * 1.03, why: "a pullback toward the 50-day average" };
  }
  if (isNum(ma50) && price >= ma50 * 0.97) {
    return { low: price * 0.97, high: price, why: "today's price area, close to the 50-day average" };
  }
  if (isNum(ma200) && price >= ma200) {
    return { low: ma200, high: Math.min(price, ma200 * 1.04), why: "near the 200-day average while the shorter trend is soft" };
  }
  if (isNum(ma200)) {
    const floor = isNum(low52) ? Math.max(low52, price * 0.9) : price * 0.9;
    return { low: floor, high: price * 0.97, why: "lower levels, since price is below its 200-day average" };
  }
  return null;
}

function describeFund(p) {
  const shares = p.shares >= 1e6 ? `${(p.shares / 1e6).toFixed(1)}M shares` : `${Math.round(p.shares).toLocaleString("en-US")} shares`;
  const change = p.change.type === "new" ? "a new position"
    : p.change.type === "added" ? `added ${p.change.pct}% more`
    : p.change.type === "trimmed" ? `trimmed ${Math.abs(p.change.pct)}%`
    : "no change";
  const value = p.value >= 1e9 ? `$${(p.value / 1e9).toFixed(1)}B` : `$${(p.value / 1e6).toFixed(0)}M`;
  return `${p.manager} holds ${shares} (about ${value}; ${change} since the prior quarter)`;
}

function listSentence(items) {
  if (!items.length) return NA;
  const picked = items.sort((x, y) => y[0] - x[0]).slice(0, 3).map(([, t]) => t);
  return `${picked.join("; ")}.`;
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function buildMacroStrip(items, sector) {
  const out = [];
  if (items.tenYear) out.push({ label: "10-yr Treasury", value: `${items.tenYear.value.toFixed(2)}%` });
  if (items.twoYear) out.push({ label: "2-yr Treasury", value: `${items.twoYear.value.toFixed(2)}%` });
  if (items.fedFunds) out.push({ label: "Fed funds", value: `${items.fedFunds.value.toFixed(2)}%` });
  if (items.cpiYoY) out.push({ label: "Inflation (CPI y/y)", value: `${items.cpiYoY.value.toFixed(1)}%` });
  if (items.unemployment) out.push({ label: "Unemployment", value: `${items.unemployment.value.toFixed(1)}%` });
  if (sector === "Energy") {
    if (items.wti) out.push({ label: "WTI crude", value: `$${items.wti.value.toFixed(2)}${isNum(items.wti.change3m) ? ` (${items.wti.change3m >= 0 ? "+" : ""}${items.wti.change3m.toFixed(0)}% / 3 mo)` : ""}` });
    if (items.natGas) out.push({ label: "Natural gas", value: `$${items.natGas.value.toFixed(2)}${isNum(items.natGas.change3m) ? ` (${items.natGas.change3m >= 0 ? "+" : ""}${items.natGas.change3m.toFixed(0)}% / 3 mo)` : ""}` });
  }
  return out.length ? out : null;
}

function compactShares(n) {
  if (!isNum(n)) return "";
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B shares`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M shares`;
  return `${Math.round(n).toLocaleString("en-US")} shares`;
}

function fmtInt(n) {
  return isNum(n) ? Math.round(n).toLocaleString("en-US") : "";
}

function titleCase(s) {
  return String(s || "").toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

// Everything the Upside card's analyst panel shows: consensus, rating split, how the
// consensus target has moved, and individual analyst actions when a source has them.
function buildAnalystPanel(a, price, yahoo, nqConsensus, targetAvg, firms, firmActions) {
  const summary = [];
  const rangeSrc = yahoo && isNum(yahoo.low) ? yahoo : nqConsensus;
  // Highest / average / lowest 12-month target, shown as the "12-month forecast" widget.
  const ticker = a.snapshot?.ticker || "";
  const forecast = firms
    ? {
        basis: "firms",
        high: firms.high.value, highFirm: firms.high.firm, highDate: firms.high.date,
        mean: firms.mean,
        low: firms.low.value, lowFirm: firms.low.firm, lowDate: firms.low.date,
        count: firms.count,
        windowDays: firms.windowDays,
        price: isNum(price) ? price : null,
      }
    : isNum(targetAvg) || (rangeSrc && (isNum(rangeSrc.low) || isNum(rangeSrc.high)))
    ? {
        basis: "consensus",
        high: rangeSrc && isNum(rangeSrc.high) ? rangeSrc.high : null,
        mean: isNum(targetAvg) ? targetAvg : null,
        low: rangeSrc && isNum(rangeSrc.low) ? rangeSrc.low : null,
        count: yahoo && isNum(yahoo.count) ? yahoo.count : null,
        price: isNum(price) ? price : null,
      }
    : null;

  // Rating split: Nasdaq counts, else Finnhub's consensus rows.
  let ratings = null;
  if (nqConsensus && [nqConsensus.buy, nqConsensus.hold, nqConsensus.sell].every(isNum)) {
    ratings = { buy: nqConsensus.buy, hold: nqConsensus.hold, sell: nqConsensus.sell };
  } else {
    const rows = (a.tabs?.analystTargets || []).filter((r) => /consensus/i.test(r.institution || ""));
    const count = (label) => num(rows.find((r) => r.rating === label)?.target);
    if (rows.length && [count("Buy"), count("Hold"), count("Sell")].every(isNum)) ratings = { buy: count("Buy"), hold: count("Hold"), sell: count("Sell") };
  }
  if (ratings) {
    const total = ratings.buy + ratings.hold + ratings.sell;
    if (total > 0) {
      // A label needs a clear majority; otherwise the split is genuinely mixed.
      const buyShare = ratings.buy / total;
      const sellShare = ratings.sell / total;
      summary.push({ label: "Consensus", value: buyShare >= 0.55 ? "Buy-leaning" : sellShare >= 0.3 ? "Sell-leaning" : "Mixed" });
    }
  }

  // Consensus target over time (Nasdaq keeps ~12 monthly readings).
  let history = null;
  let trend = null;
  const h = nqConsensus?.history;
  if (h && h.length >= 4) {
    history = h.map((p) => ({ t: p.t, mean: p.mean }));
    const last = h[h.length - 1];
    const ago = (months) => h.reduce((best, p) => (Math.abs(p.t - (last.t - months * 30.4 * 86400000)) < Math.abs(best.t - (last.t - months * 30.4 * 86400000)) ? p : best), h[0]);
    const p3 = ago(3);
    const p12 = h[0];
    trend = {
      change3m: p3 !== last ? (last.mean / p3.mean - 1) * 100 : null,
      change12m: p12 !== last ? (last.mean / p12.mean - 1) * 100 : null,
    };
    summary.push({ label: "Target trend", value: [isNum(trend.change3m) ? `${signed(trend.change3m, 0)} / 3 mo` : null, isNum(trend.change12m) ? `${signed(trend.change12m, 0)} / 12 mo` : null].filter(Boolean).join(", ") });
  }

  // Individual firms' recent actions (bank, rating change, prior -> new target).
  const rows = (firmActions || []).slice(0, 8).map((r) => ({
    date: r.date,
    institution: r.firm,
    action: actionLabel(r.action, r.targetAction),
    rating: r.from && r.from !== r.to ? `${r.from} → ${r.to}` : r.to || "—",
    target: r.target ? `${r.prior && r.prior !== r.target ? `${money(r.prior)} → ` : ""}${money(r.target)}` : "—",
    upside: r.target && isNum(price) ? signed((r.target / price - 1) * 100, 1) : "",
    flag: ratingFlag(r.to),
    flagReason: `${r.firm}: ${r.to || "rating"}${r.from && r.from !== r.to ? ` (from ${r.from})` : ""} on ${r.date}${r.target ? `, 12-month target ${money(r.target)}` : ""}.`,
  }));

  // Where these numbers come from, with links to the source pages.
  const slug = ticker.toLowerCase();
  const sources = [
    {
      label: "Yahoo Finance",
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/analysis`,
      note: firms ? `each firm's latest price target in the last ${firms.windowDays} days` : "analyst consensus targets",
    },
    ...(nqConsensus ? [{ label: "Nasdaq", url: `https://www.nasdaq.com/market-activity/stocks/${slug}/analyst-research`, note: "consensus target and rating counts" }] : []),
  ];
  const crosscheck = { yahoo: yahoo && isNum(yahoo.mean) ? yahoo.mean : null, nasdaq: nqConsensus ? nqConsensus.mean : null };

  const ag = analystGrade({ price, yahoo, nasdaq: nqConsensus ? { consensus: nqConsensus } : null, firms });
  if (ag) {
    summary.unshift({
      label: "Analyst grade",
      value: `${Math.max(1, Math.min(10, Math.round(ag.grade / 10)))}/10 (Buy = 10, Hold = 4, Sell = 0${isNum(ag.ratingPart) ? `: ratings ${Math.round(ag.ratingPart / 10)}/10` : ""}${isNum(ag.targetPart) ? `; price target ${Math.round(ag.targetPart / 10)}/10` : ""})`,
    });
  }
  if (!summary.length && !forecast && !ratings && !rows.length) return null;
  return { ticker, forecast, sources, crosscheck, summary, ratings, history, trend, price: isNum(price) ? price : null, rows };
}

// "4.5% above" / "12.0% below" for a ratio-minus-one value.
function pctVs(r) {
  const p = Math.abs(r * 100).toFixed(1);
  return r >= 0 ? `${p}% above` : `${p}% below`;
}

// A key figure for the Overview cards, taken from the data tabs so the colour matches the
// sector-judged flag shown there.
function statRow(a, tab, metric, label, extra = {}) {
  const r = (a.tabs?.[tab] || []).find((x) => x.metric === metric);
  if (!r || !has(r.value)) return null;
  return { label: label || metric, value: r.value, sub: extra.sub || "", tone: r.flag || "neutral", tip: r.flagReason || "" };
}

function shortName(name) {
  return titleCase(String(name || "").replace(/[,.]/g, " ").replace(/\b(inc|llc|corp|corporation|co|company|ltd|lp|plc)\b/gi, "").replace(/\s+/g, " ").trim());
}

function fundRow(p) {
  const shares = p.shares >= 1e6 ? `${(p.shares / 1e6).toFixed(1)}M shares` : `${Math.round(p.shares).toLocaleString("en-US")} shares`;
  const value = p.value >= 1e9 ? `$${(p.value / 1e9).toFixed(1)}B` : `$${(p.value / 1e6).toFixed(0)}M`;
  const t = p.change?.type;
  const note = t === "new" ? "● new position" : t === "added" ? `▲ added ${p.change.pct}% vs prior quarter` : t === "trimmed" ? `▼ trimmed ${Math.abs(p.change.pct)}% vs prior quarter` : "no change vs prior quarter";
  return { label: p.manager, value: `${shares} (about ${value})`, note, tone: t === "added" || t === "new" ? "green" : t === "trimmed" ? "red" : "" };
}
