import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLiveStockShell } from "./src/data/liveStockShell.js";
import { applyFilingToAnalysis, parseFilingText, convertFilingToUsd } from "./src/data/filingParser.js";
import { applyBalanceSheetFlags } from "./src/scoring/balanceSheetFlags.js";
import { addBankMetrics } from "./src/scoring/bankMetrics.js";
import { financialKind, BALANCE_SHEET_BUSINESS, weightKeyFor } from "./src/scoring/financialKind.js";
import { calculateScores, rescoreAnalysis } from "./src/scoring/scoringEngine.js";
import { resolveSectorProfile, applyPeerBands, forcedSectorProfile, GICS_SECTORS } from "./src/scoring/sectorBands.js";
import { flagDetail } from "./src/scoring/flags.js";
import { buildOverview } from "./src/scoring/overview.js";
import { trendScoreFromStock, sentimentScore, sentimentParts } from "./src/scoring/signals.js";
import { riskFromAnalysis } from "./src/scoring/risk.js";
import { normalizeFirmActions, summarizeFirmTargets } from "./src/scoring/analystFirms.js";
import { findFundHoldings, warmThirteenF } from "./src/data/thirteenF.js";
import { parseEnvText } from "./src/data/envParser.js";
import { fetchMacro } from "./src/data/macro.js";
import { fetchNasdaqInsights } from "./src/data/nasdaq.js";
import { fetchPeerStats } from "./src/data/peers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const requestedPort = Number(typeof process !== "undefined" ? process.env.PORT || 5173 : 5173);
const env = await loadEnv();

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

export async function analyzeTicker(tickerInput, options = {}) {
  const ticker = sanitizeTicker(tickerInput);
  if (!ticker) return { ok: false, status: 400, error: "Enter a valid ticker." };

  const [alpha, finnhub, sec, edgarFiling, history, dividends, yahooProfile, nasdaq] = await Promise.all([
    fetchAlphaVantage(ticker),
    fetchFinnhub(ticker),
    fetchSecCompanyFacts(ticker),
    fetchLatestEdgarFiling(ticker),
    fetchDailyHistory(ticker),
    fetchDividends(ticker),
    fetchYahooProfile(ticker),
    fetchNasdaqInsights(ticker).catch(() => ({ ok: false })),
  ]);

  // Latest price target per firm over the last 90 days (named banks/brokers).
  const firms = summarizeFirmTargets(yahooProfile.firmActions);

  // Dividend dates: Yahoo's calendar knows the next ex-date and payment date.
  const cal = yahooProfile.calendar;
  if (dividends.ok && cal?.payDate && (!cal.exDate || !dividends.exDate || cal.exDate >= dividends.exDate)) {
    dividends.exDate = cal.exDate || dividends.exDate;
    dividends.payDate = cal.payDate;
  }

  // ADRs: Finnhub describes the home-market listing, so market cap is in local currency
  // (e.g. TWD for TSM). Convert it to USD before using it anywhere.
  const homeCurrency = String(finnhub.profile?.currency || "USD").toUpperCase();
  // Finnhub's profile can describe either the home listing (market cap in local currency, e.g. TSM)
  // or the US listing (market cap already in USD even though "currency" is the home currency, e.g. BABA).
  // The listing exchange tells which.
  const usListed = /NEW YORK|NYSE|NASDAQ|AMEX|ARCA|BATS|CBOE/i.test(String(finnhub.profile?.exchange || ""));
  const fx = { currency: homeCurrency, rate: homeCurrency === "USD" || usListed ? 1 : await fetchFxToUsd(homeCurrency) };
  const marketCapUsdM = fx.rate ? Number(finnhub.profile?.marketCapitalization) * fx.rate : NaN;

  const peers = await fetchPeerStats(env, ticker, marketCapUsdM, path.join(__dirname, "tmp")).catch(() => null);

  const base = createLiveStockShell(ticker);
  const stock = applyLiveData(base, ticker, alpha, finnhub, sec, history, dividends, peers, { yahoo: yahooProfile.analyst, nasdaq, firms, yahooSector: yahooProfile.sector, yahooIndustry: yahooProfile.industry, sectorOverride: options.sector, fx, yahooFundamentals: yahooProfile.fundamentals });
  let analysis = applyAutomaticFiling(calculateScores(stock), edgarFiling, sec);
  analysis.filer = buildFilerInfo(edgarFiling, finnhub.profile, fx, sec);
  addBankMetrics(analysis, sec.ok ? sec.financials : null, finnhub.metrics);
  applyBalanceSheetFlags(analysis);
  finalizeGaps(analysis);
  // Final tables -> category scores -> headline rating, so numbers, colours and scores agree.
  analysis = rescoreAnalysis(analysis, { shortInterest: nasdaq?.shortInterest });

  const companyName = analysis.snapshot?.companyName;
  const [macro, funds] = await Promise.all([
    fetchMacro(env, { includeEnergy: analysis.scoringProfile?.sector === "Energy" }).catch(() => ({ items: {} })),
    findFundHoldings(path.join(__dirname, "tmp"), [companyName].filter(Boolean)).catch(() => ({ status: "error" })),
  ]);
  let description = yahooProfile.description ? firstSentences(yahooProfile.description, 3, 540) : null;
  let descriptionSource = description ? "Yahoo Finance" : null;
  if (!description) {
    description = await fetchCompanyDescription(companyName);
    descriptionSource = description ? "Wikipedia" : null;
  }
  analysis.overview = buildOverview(analysis, { description, descriptionSource, analyst: yahooProfile.analyst, firms, firmActions: yahooProfile.firmActions, macro, nasdaq, funds });

  return {
    ok: true,
    status: 200,
    analysis: {
      ...analysis,
      apiStatus: {
        alphaVantage: publicProviderStatus(alpha),
        finnhub: publicProviderStatus(finnhub),
        sec: publicProviderStatus(sec),
        edgar: publicProviderStatus(edgarFiling),
        priceHistory: { ok: history.ok, status: history.status, source: history.source || null, bars: history.bars.length },
        dividends: { ok: dividends.ok, status: dividends.status, source: dividends.source || null },
      },
    },
  };
}

function applyLiveData(stock, ticker, alpha, finnhub, sec, history = { ok: false, bars: [] }, dividends = { ok: false }, peers = null, marketView = {}) {
  const alphaQuote = alpha.quote || {};
  const finnhubQuote = finnhub.quote || {};
  const profile = finnhub.profile || {};
  const metrics = finnhub.metrics || {};
  const news = finnhub.news || [];
  const finnhubFinancials = extractReportedFinancials(finnhub.financials);
  const yahooFilled = new Set();
  const financials = fillFromYahoo(sec.ok ? sec.financials : finnhubFinancials, marketView.fx && marketView.fx.currency !== "USD" ? null : marketView.yahooFundamentals, yahooFilled);
  const livePrice = numberOrNull(finnhubQuote.c) ?? numberOrNull(alphaQuote["05. price"]);
  const previousClose = numberOrNull(finnhubQuote.pc) ?? numberOrNull(alphaQuote["08. previous close"]);
  const rawMarketCap = numberOrNull(profile.marketCapitalization || metrics.marketCapitalization);
  const fxRate = marketView.fx ? marketView.fx.rate : 1; // null = foreign currency with no usable FX rate
  const marketCap = rawMarketCap !== null && fxRate ? rawMarketCap * fxRate : null;
  const changePercent = finnhubQuote.dp ? `${formatSigned(finnhubQuote.dp)}%` : alphaQuote["10. change percent"] || percentChange(livePrice, previousClose);
  const source = finnhub.ok ? "Finnhub" : alpha.ok ? "Alpha Vantage" : "None";
  const marketAsOf = finnhub.ok ? dateFromUnixSeconds(finnhubQuote.t) : alphaQuote["07. latest trading day"];
  const marketSource = sourceWithAsOf(source, marketAsOf, "quote as of");
  const financialSource = sourceWithAsOf(sec.ok ? `SEC Company Facts, trailing 12 months${sec.reportingCurrency ? ` (converted from ${sec.reportingCurrency})` : ""}` : "Finnhub reported financials", sec.ok ? sec.asOf : marketAsOf, sec.ok ? "through" : "as of");
  const newsAsOf = latestUnixDate(news.map((item) => item.datetime));
  const analystTargets = finnhub.analystTargets || [];
  const analystSource = analystTargets.length
    ? sourceWithAsOf("MarketBeat analyst targets", analystTargets[0]?.date, "latest target")
    : sourceWithAsOf("Finnhub recommendation trends", recommendationsLatestPeriod(finnhub.recommendations), "latest period");

  // Finnhub reports shares outstanding in millions.
  stock.sharesOutstanding = numberOrNull(profile.shareOutstanding) ? Number(profile.shareOutstanding) * 1_000_000 : null;
  // ADRs: Finnhub's share count is ordinary shares, but short interest is reported per ADS.
  // The market cap divided by the ADS price gives the ADS-equivalent count.
  if (marketView.fx && marketView.fx.currency !== "USD" && marketCap && livePrice) stock.sharesOutstanding = (marketCap * 1_000_000) / livePrice;

  stock.snapshot = {
    ...stock.snapshot,
    companyName: profile.name || stock.snapshot.companyName,
    ticker,
    currentPrice: formatMoney(livePrice) || stock.snapshot.currentPrice,
    dailyChange: changePercent || stock.snapshot.dailyChange,
    marketCap: formatFinnhubMarketCap(marketCap) || stock.snapshot.marketCap,
    sector: profile.finnhubIndustry || stock.snapshot.sector,
    industry: profile.exchange || stock.snapshot.industry,
  };

  stock.previousClose = formatMoney(previousClose) || stock.previousClose;
  stock.dailyChangePct = changePercent || stock.dailyChangePct;
  stock.pe = formatMultiple(metrics.peTTM) || stock.pe;
  stock.forwardPe = formatMultiple(metrics.forwardPE) || stock.forwardPe;
  stock.ps = formatMultiple(metrics.psTTM) || stock.ps;
  stock.pb = formatMultiple(metrics.pbQuarterly || metrics.pbAnnual) || stock.pb;
  stock.peg = formatMultiple(metrics.pegTTM || metrics.forwardPEG) || stock.peg;
  const adrHome = marketView.fx && marketView.fx.currency !== "USD";
  // ADRs: Finnhub's EPS is per ordinary share in the home currency, so it is not shown as dollars per ADS.
  stock.eps = adrHome ? "N/A" : formatMoney(metrics.epsTTM) || stock.eps;
  stock.beta = formatNumber(metrics.beta, 2) || stock.beta;
  stock.high52 = formatMoney(metrics["52WeekHigh"]) || stock.high52;
  stock.low52 = formatMoney(metrics["52WeekLow"]) || stock.low52;
  stock.ma50 = formatMoney(metrics["50DayMovingAverage"]) || stock.ma50;
  stock.ma200 = formatMoney(metrics["200DayMovingAverage"]) || stock.ma200;
  stock.ytd = formatSignedPercent(metrics.yearToDatePriceReturnDaily) || stock.ytd;
  stock.oneYear = formatSignedPercent(metrics["52WeekPriceReturnDaily"]) || stock.oneYear;
  stock.volume = formatVolume(finnhubQuote.v) || stock.volume;
  stock.avgVolume = formatVolume(metrics["3MonthAverageTradingVolume"], true) || stock.avgVolume;
  stock.grossMargin = formatPercent(metrics.grossMarginTTM) || stock.grossMargin;
  stock.operatingMargin = formatPercent(metrics.operatingMarginTTM) || stock.operatingMargin;
  stock.netMargin = formatPercent(metrics.netProfitMarginTTM) || stock.netMargin;
  stock.roe = formatPercent(metrics.roeTTM) || stock.roe;
  stock.roa = formatPercent(metrics.roaTTM) || stock.roa;
  stock.currentRatio = formatMultiple(metrics.currentRatioQuarterly) || stock.currentRatio;
  stock.debtEquity = formatMultiple(metrics["totalDebt/totalEquityQuarterly"]) || stock.debtEquity;
  stock.revGrowth = formatSignedPercent(metrics.revenueGrowthTTMYoy) || stock.revGrowth;
  stock.revCagr = formatSignedPercent(metrics.revenueGrowth3Y) || stock.revCagr;
  stock.epsGrowth = formatSignedPercent(metrics.epsGrowthTTMYoy) || stock.epsGrowth;
  stock.epsCagr = formatSignedPercent(metrics.epsGrowth3Y) || stock.epsCagr;
  stock.dividend.yield = formatPercent(metrics.currentDividendYieldTTM) || stock.dividend.yield;
  stock.dividend.annual = formatMoney(metrics.dividendPerShareTTM) || stock.dividend.annual;
  stock.dividend.growth = formatSignedPercent(metrics.dividendGrowthRate5Y) || stock.dividend.growth;
  stock.dividend.pays = stock.dividend.yield !== "N/A" || stock.dividend.annual !== "N/A";
  stock.dividend.safety = stock.dividend.pays ? "Finnhub dividend data detected" : "No dividend currently detected.";
  applyReportedFinancials(stock, financials);
  applyDerivedCalculations(stock, {
    financials,
    livePrice,
    marketCap: marketCap === null ? null : marketCap * 1_000_000,
    metrics,
    volume: numberOrNull(finnhubQuote.v),
  });

  // Label figures that came from Yahoo rather than the SEC filings.
  const YAHOO_LABELS = {
    ebitda: ["EV/EBITDA", "Net Debt / EBITDA", "EBITDA Margin"],
    grossProfit: ["Gross Profit"],
    fcf: ["Free Cash Flow", "Free Cash Flow Yield", "Free Cash Flow Margin", "Cash Conversion"],
    ocf: ["Operating Cash Flow", "Earnings Quality"],
  };
  for (const key of yahooFilled) for (const metric of YAHOO_LABELS[key] || []) stock.calculatedFields[metric] = "Yahoo Finance (gap fill)";

  applyHistoryTechnicals(stock, history, livePrice);
  applyDividendHistory(stock, dividends);

  stock.dataConfidence = {
    ...stock.dataConfidence,
    requiredCompleteness: finnhub.ok ? 78 : alpha.ok ? 62 : 35,
    sourceReliability: finnhub.ok ? 86 : alpha.ok ? 78 : 42,
    freshness: finnhub.ok ? 90 : alpha.ok ? 76 : 35,
    crossSourceAgreement: alpha.ok && finnhub.ok ? 82 : 50,
    missingRequired: sec.ok && (finnhub.ok || alpha.ok) ? "None for live quote and SEC statement data" : finnhub.ok ? "SEC statement data unavailable" : "Live provider data unavailable",
    missingOptional: sec.ok ? "Some optional market/technical fields" : finnhub.ok ? "SEC statement data unavailable" : "Finnhub data unavailable",
  };

  stock.isGeneric = stock.isGeneric && !alpha.ok && !finnhub.ok;
  stock.liveData = finnhub.ok || alpha.ok || sec.ok;
  stock.liveDataSource = marketSource;
  stock.sourceSummary = [
    { label: "Market Data", value: marketSource },
    { label: "Statement Data", value: financialSource },
    { label: "Company News", value: sourceWithAsOf(finnhub.ok ? "Finnhub company news" : "Unavailable", newsAsOf, "latest article") },
    { label: "Analyst Targets", value: analystSource },
  ];
  const detectedProfile = resolveSectorProfile(stock.snapshot.sector, marketView.yahooSector);
  // The user may choose to score the company as a different sector (what-if).
  const overrideSector =
    GICS_SECTORS.includes(marketView.sectorOverride) && marketView.sectorOverride !== detectedProfile.sector ? marketView.sectorOverride : null;
  const sectorProfile = overrideSector
    ? { ...forcedSectorProfile(overrideSector), peerBased: false, peerCount: 0, peerWeight: 0, peers: [], peerMedians: {} }
    : applyPeerBands(detectedProfile, peers);
  // The snapshot always shows the company's real classification: a standard sector
  // (e.g. "Information Technology") and its industry (e.g. "Semiconductors").
  if (detectedProfile.sector !== "Broad market") stock.snapshot.sector = detectedProfile.sector;
  stock.snapshot.industry = marketView.yahooIndustry || profile.finnhubIndustry || stock.snapshot.industry;
  const scored = scoreLiveCategories(stock, metrics, news.length, sectorProfile.bands, { price: livePrice, ...marketView });
  stock.categoryScores = scored.categoryScores;
  stock.subScores = scored.subScores;
  // Risk lens: shared calculation, also applied to the headline grade (see risk.js).
  stock.risk = riskFromAnalysis(stock, marketView.nasdaq?.shortInterest);
  stock.scoringProfile = {
    sector: sectorProfile.sector,
    matched: sectorProfile.matched,
    rawSector: sectorProfile.rawSector,
    bands: sectorProfile.bands,
    override: Boolean(overrideSector),
    detectedSector: detectedProfile.sector,
    industry: stock.snapshot.industry,
    financialKind: financialKind(sectorProfile.sector, stock.snapshot.industry),
    weightKey: weightKeyFor(sectorProfile.sector, financialKind(sectorProfile.sector, stock.snapshot.industry)),
    peerBased: sectorProfile.peerBased,
    peerCount: sectorProfile.peerCount,
    peerWeight: sectorProfile.peerWeight,
    peers: sectorProfile.peers,
    peerMedians: sectorProfile.peerMedians,
  };
  stock.tabs = rebuildTabs(stock, news, marketSource, financialSource, finnhub.priceTarget, finnhub.recommendations, analystTargets);
  return stock;
}

function applyAutomaticFiling(analysis, edgarFiling, sec = {}) {
  // Foreign companies (ADRs) can bring several filings (a 20-F and a recent 6-K); newest first.
  const filings = Array.isArray(edgarFiling.filings) ? edgarFiling.filings : edgarFiling.ok && edgarFiling.filing ? [edgarFiling] : [];
  const foreignNote = edgarFiling.filer?.type === "foreign"
    ? [edgarFiling.filer.annual ? `${edgarFiling.filer.annual.form} filed ${edgarFiling.filer.annual.filingDate}` : null, edgarFiling.filer.sixK ? `latest 6-K filed ${edgarFiling.filer.sixK.filingDate}` : null].filter(Boolean).join(", ")
    : "";
  const sourceSummary = mergeSourceSummary(analysis.sourceSummary, {
    label: "SEC Filing",
    value: filings.length
      ? filings.map((f) => sourceWithAsOf(`EDGAR ${f.form}`, f.filingDate, "filed")).join(" + ")
      : foreignNote ? `EDGAR ${foreignNote} (no financial data to read)` : "EDGAR filing unavailable",
  });

  if (filings.length > 1 || (filings.length === 1 && edgarFiling.filings)) {
    let next = analysis;
    const changed = new Set();
    let populated = 0;
    let facts = 0;
    for (const f of filings) {
      const converted = f.originalCurrency ? ` (converted from ${f.originalCurrency} at ${Number(f.fxRate).toPrecision(4)})` : "";
      next = applyFilingToAnalysis(next, f.filing, {
        source: sourceWithAsOf(`EDGAR ${f.form}${converted}`, f.filingDate, "filed"),
        displayName: `${f.form} ${f.filingDate}`,
        sourceSummary,
        // The SEC fact feed can lag a foreign company's latest annual report by a year. When the
        // filing is clearly newer than the feed, it replaces those figures instead of only filling gaps.
        fillGapsOnly: !(sec.asOf && Date.parse(f.filingDate) - Date.parse(sec.asOf) > 100 * 86_400_000),
      });
      (next.filingUpload.changedRows || []).forEach((row) => changed.add(row));
      populated += next.filingUpload.populatedCount || 0;
      facts += next.filingUpload.factCount || 0;
    }
    next.filingUpload = {
      ...next.filingUpload,
      fileName: filings.map((f) => `${f.form} ${f.filingDate}`).join(" + "),
      source: "EDGAR",
      factCount: facts,
      populatedCount: populated,
      changedRows: [...changed],
      status: populated ? "success" : "warning",
      message: `Loaded ${filings.map((f) => f.form).join(" + ")} and updated ${changed.size} dashboard values.`,
    };
    return next;
  }

  if (!edgarFiling.ok || !edgarFiling.filing) {
    return {
      ...analysis,
      sourceSummary,
      filingUpload: {
        fileName: "Automatic EDGAR filing",
        status: "warning",
        factCount: 0,
        populatedCount: 0,
        changedRows: [],
        message: edgarFiling.status || "Automatic EDGAR filing unavailable.",
        source: "EDGAR",
      },
    };
  }

  return applyFilingToAnalysis(analysis, edgarFiling.filing, {
    source: sourceWithAsOf(`EDGAR ${edgarFiling.form}`, edgarFiling.filingDate, "filed"),
    displayName: `${edgarFiling.form} ${edgarFiling.filingDate}`,
    sourceSummary,
    fillGapsOnly: true,
  });
}

function scoreLiveCategories(stock, metrics, newsCount, bands, marketView = {}) {
  const lowerBand = (value, band) => (band ? lowerIsBetter(value, band[0], band[1]) : NaN);
  const higherBandScore = (value, band) => (band ? higherIsBetter(value, band[0], band[1]) : NaN);

  const valuationParts = [
    lowerBand(metrics.peTTM, bands.pe),
    lowerBand(metrics.forwardPE, bands.forwardPe),
    lowerBand(metrics.psTTM, bands.ps),
    lowerBand(metrics.pbQuarterly || metrics.pbAnnual, bands.pb),
    lowerBand(metrics.pegTTM || metrics.forwardPEG, bands.peg),
  ];
  const valuation = average(valuationParts);

  const profitability = average([
    higherBandScore(metrics.grossMarginTTM, bands.grossMargin),
    higherBandScore(metrics.operatingMarginTTM, bands.operatingMargin),
    higherBandScore(metrics.netProfitMarginTTM, bands.netMargin),
    higherBandScore(metrics.roeTTM, bands.roe),
    higherBandScore(metrics.roaTTM, bands.roa),
  ]);

  const growth = average([
    higherBandScore(metrics.revenueGrowthTTMYoy, bands.revenueGrowthYoy),
    higherBandScore(metrics.revenueGrowth3Y, bands.revenueGrowth3Y),
    higherBandScore(metrics.epsGrowthTTMYoy, bands.epsGrowthYoy),
    higherBandScore(metrics.epsGrowth3Y, bands.epsGrowth3Y),
  ]);

  const balanceSheet = average([
    higherBandScore(metrics.currentRatioQuarterly, bands.currentRatio),
    bands.debtEquity ? lowerIsBetter(metrics["totalDebt/totalEquityQuarterly"], bands.debtEquity[0], bands.debtEquity[1]) : NaN,
  ]);

  // Momentum = recent returns + the technical trend (price vs 50/200-day averages, RSI,
  // extension vs the 52-week high). The Overview's "Price entry" story reads this same
  // category, so the two can't disagree about the trend.
  const trend = trendScoreFromStock(stock, marketView.price);
  const momentumParts = [
    higherBandScore(metrics.yearToDatePriceReturnDaily, bands.ytdReturn),
    higherBandScore(metrics["52WeekPriceReturnDaily"], bands.oneYearReturn),
    trend === null ? NaN : trend,
  ];
  const momentum = average(momentumParts);

  // Market view = news flow + analyst targets, rating mix, estimate revisions, earnings beats.
  const sentimentInput = { newsCount, price: marketView.price, yahoo: marketView.yahoo, nasdaq: marketView.nasdaq, firms: marketView.firms };
  const sentiment = sentimentScore(sentimentInput);
  const sp = sentimentParts(sentimentInput);

  const income = average([
    higherBandScore(metrics.currentDividendYieldTTM, bands.dividendYield),
    higherBandScore(metrics.dividendGrowthRate5Y, bands.dividendGrowth5Y),
  ]);

  // A category with no usable metric (e.g. leverage ratios for a bank, where the
  // bands are intentionally null) stays neutral at 60 rather than scoring 0.
  const orNeutral = (value) => (value === null ? 60 : value);

  const sub = (key, score) => ({ key, score: Number.isFinite(score) ? score : null });
  const categoryScores = {
    "Valuation / Ratios": orNeutral(valuation),
    "Profitability / Quality": orNeutral(profitability),
    Growth: orNeutral(growth),
    "Balance Sheet / Fundamentals": orNeutral(balanceSheet),
    "Price Momentum / Technicals": orNeutral(momentum),
    "Headlines / Market Sentiment": sentiment === null ? 60 : sentiment,
    "Income / Dividends": orNeutral(income),
    "Data Quality Adjustment": stock.dataConfidence.sourceReliability,
  };
  // Each category's ingredients, so the browser can re-weight them (see model.js).
  const subScores = {
    Valuation: ["pe", "forwardPe", "ps", "pb", "peg"].map((k, i) => sub(k, valuationParts[i])),
    "Price Momentum": ["ytd", "oneYear", "trend"].map((k, i) => sub(k, momentumParts[i])),
    "Analyst & Sentiment": ["ratings", "targets", "revisions", "surprises", "news"].map((k) => sub(k, sp[k])),
  };
  return { categoryScores, subScores };
}

function average(values) {
  const usable = values.filter((value) => Number.isFinite(value));
  if (!usable.length) return null;
  return Math.round(usable.reduce((sum, value) => sum + value, 0) / usable.length);
}

function higherIsBetter(value, low, high) {
  const number = numberOrNull(value);
  if (number === null) return NaN;
  return clampScore(((number - low) / (high - low)) * 100);
}

function lowerIsBetter(value, good, bad) {
  const number = numberOrNull(value);
  if (number === null) return NaN;
  return clampScore(((bad - number) / (bad - good)) * 100);
}

function clampScore(value) {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function rebuildTabs(stock, news, source, financialSource = source, priceTarget = {}, recommendations = [], analystTargets = []) {
  const existing = stock.tabs;
  const sourceFor = (metric) => stock.calculatedFields?.[metric] || source;

  if (news.length) {
    existing.headlines = news.slice(0, 8).map((item) => ({
      headline: item.headline || "N/A",
      source: item.source || source,
      date: item.datetime ? new Date(item.datetime * 1000).toLocaleString("en-US") : "N/A",
      url: item.url || "",
      sentiment: "Neutral",
      materiality: "Medium",
      why: item.summary || "Finnhub company-news item. Sentiment scoring will be expanded in the next analysis step.",
    }));
  }

  existing.fundamentals = existing.fundamentals.map((row) => {
    const updates = {
      "Cash and Cash Equivalents": stock.cash,
      "Total Assets": stock.assets,
      "Total Liabilities": stock.liabilities,
      "Total Debt": stock.debt,
      "Net Debt": stock.netDebt,
      "Shareholders' Equity": stock.equity,
      "Current Assets": stock.currentAssets,
      "Current Liabilities": stock.currentLiabilities,
      "Working Capital": stock.workingCapital,
      Revenue: stock.revenue,
      "Gross Profit": stock.grossProfit,
      "Operating Income": stock.operatingIncome,
      "Net Income": stock.netIncome,
      EPS: stock.eps,
      "Operating Cash Flow": stock.ocf,
      "Capital Expenditures": stock.capex,
      "Free Cash Flow": stock.fcf,
    };
    if (updates[row.metric]) {
      return flaggedRow({ ...row, value: updates[row.metric], source: financialSource, notes: updates[row.metric] === "N/A" ? "Not available from current provider response" : "Reported financial value" });
    }
    return financialSource ? { ...row, source: financialSource, notes: row.value === "N/A" ? `Not available from ${financialSource}` : row.notes } : row;
  });

  existing.ratios = existing.ratios.map((row) => {
    const updates = {
      "P/E Ratio": stock.pe,
      "Forward P/E": stock.forwardPe,
      "Price-to-Sales": stock.ps,
      "Price-to-Book": stock.pb,
      "EV/EBITDA": stock.evEbitda,
      "PEG Ratio": stock.peg,
      "Free Cash Flow Yield": stock.fcfYield,
      "Current Ratio": stock.currentRatio,
      "Quick Ratio": stock.quickRatio,
      "Working Capital Ratio": stock.currentRatio,
      "Debt-to-Equity": stock.debtEquity,
      "Debt-to-Assets": stock.debtAssets,
      "Net Debt / EBITDA": stock.netDebtEbitda,
      "Interest Coverage": stock.interestCoverage,
      ROE: stock.roe,
      ROA: stock.roa,
      ROIC: stock.roic,
      "Asset Turnover": stock.assetTurnover,
    };
    return updates[row.metric] ? flaggedRow({ ...row, value: updates[row.metric], source: sourceFor(row.metric) }) : { ...row, source };
  });

  existing.priceMetrics = existing.priceMetrics.map((row) => {
    const updates = {
      "Current Price": stock.snapshot.currentPrice,
      "Previous Close": stock.previousClose,
      "Daily Change %": stock.dailyChangePct,
      "YTD Return": stock.ytd,
      "1-Year Return": stock.oneYear,
      "3-Year Return": stock.threeYear,
      "5-Year Return": stock.fiveYear,
      "52-Week High": stock.high52,
      "52-Week Low": stock.low52,
      "Distance from 52-Week High": stock.distHigh,
      "Distance from 52-Week Low": stock.distLow,
      "Trading Volume": stock.volume,
      "Average Volume": stock.avgVolume,
      "Relative Volume": stock.relativeVolume,
      Volatility: stock.volatility,
      RSI: stock.rsi,
      Beta: stock.beta,
      "50-Day Moving Average": stock.ma50,
      "200-Day Moving Average": stock.ma200,
      "Price vs 50-Day Moving Average": stock.priceVs50,
      "Price vs 200-Day Moving Average": stock.priceVs200,
    };
    return updates[row.metric] ? flaggedRow({ ...row, value: updates[row.metric], source: sourceFor(row.metric) }) : { ...row, source };
  });

  existing.profitability = existing.profitability.map((row) => {
    const updates = {
      "Gross Margin": stock.grossMargin,
      "Operating Margin": stock.operatingMargin,
      "Net Profit Margin": stock.netMargin,
      "EBITDA Margin": stock.ebitdaMargin,
      "Free Cash Flow Margin": stock.fcfMargin,
      "Return on Equity": stock.roe,
      "Return on Assets": stock.roa,
      "Return on Invested Capital": stock.roic,
      "Earnings Quality": stock.earningsQuality,
      "Cash Conversion": stock.cashConversion,
    };
    return updates[row.metric] ? flaggedRow({ ...row, value: updates[row.metric], source: sourceFor(row.metric) }) : { ...row, source };
  });

  existing.growth = existing.growth.map((row) => {
    const updates = {
      "Revenue Growth YoY": stock.revGrowth,
      "Revenue Growth 3Y CAGR": stock.revCagr,
      "EPS Growth YoY": stock.epsGrowth,
      "EPS Growth 3Y CAGR": stock.epsCagr,
      "Net Income Growth": stock.niGrowth,
      "EBITDA Growth": stock.ebitdaGrowth,
      "Free Cash Flow Growth": stock.fcfGrowth,
      "Dividend Growth": stock.dividend.growth,
      "Book Value Growth": stock.bookGrowth,
      "Margin Expansion / Compression": stock.marginChange,
    };
    return updates[row.metric] ? flaggedRow({ ...row, value: updates[row.metric], source: sourceFor(row.metric) }) : { ...row, source };
  });

  existing.income = existing.income.map((row) => {
    const updates = {
      "Dividend Yield": stock.dividend.yield,
      "Annual Dividend Per Share": stock.dividend.annual,
      "Payout Ratio": stock.dividend.payout,
      "Free Cash Flow Payout Ratio": stock.dividend.fcfPayout,
      "Dividend Growth Rate": stock.dividend.growth,
      "Years of Dividend Growth": stock.dividend.years,
      "Ex-Dividend Date": stock.dividend.exDate,
      "Payment Date": stock.dividend.payDate,
      "Dividend Frequency": stock.dividend.frequency,
      "Dividend Safety Signal": stock.dividend.safety,
    };
    return updates[row.metric] ? flaggedRow({ ...row, value: updates[row.metric], source: sourceFor(row.metric) }) : { ...row, source };
  });

  if (analystTargets.length) {
    existing.analystTargets = analystTargets.map((target) => ({
      date: target.date,
      institution: target.institution,
      action: target.action,
      rating: target.rating,
      target: target.target,
      upside: target.upside,
      source: "MarketBeat",
      sourceUrl: target.sourceUrl,
      flag: analystRatingFlag(target.rating),
      flagReason: `Rating "${target.rating || "n/a"}" — colour reflects the analyst's stance.`,
    }));
  } else {
    const latestRecommendation = recommendations[0] || {};
    existing.analystTargets = [
      { date: latestRecommendation.period || "N/A", institution: "Finnhub consensus", action: "Recommendation count", rating: "Buy", target: formatCount(sumNumbers([latestRecommendation.strongBuy, latestRecommendation.buy])), upside: "Buy ratings", source: "Finnhub", flag: "green", flagReason: "Count of Buy / Strong Buy recommendations." },
      { date: latestRecommendation.period || "N/A", institution: "Finnhub consensus", action: "Recommendation count", rating: "Hold", target: formatCount(latestRecommendation.hold), upside: "Hold ratings", source: "Finnhub", flag: "yellow", flagReason: "Count of Hold recommendations." },
      { date: latestRecommendation.period || "N/A", institution: "Finnhub consensus", action: "Recommendation count", rating: "Sell", target: formatCount(sumNumbers([latestRecommendation.sell, latestRecommendation.strongSell])), upside: "Sell ratings", source: "Finnhub", flag: "red", flagReason: "Count of Sell / Strong Sell recommendations." },
    ];
  }

  applyRowFlags(existing, stock.scoringProfile?.bands || {}, stock.scoringProfile?.sector, peerPhrase(stock.scoringProfile));
  return existing;
}

function analystRatingFlag(rating) {
  const text = String(rating || "").toLowerCase();
  if (/strong buy|buy|outperform|overweight|accumulate/.test(text)) return "green";
  if (/sell|underperform|underweight|reduce/.test(text)) return "red";
  if (/hold|neutral|equal|market perform|in-line/.test(text)) return "yellow";
  return "neutral";
}

// Assemble a row; the flag is (re)computed from the row's final value in
// applyRowFlags at the end of rebuildTabs, so we never carry a stale default.
function flaggedRow(row) {
  return row;
}

// Recompute every table row's flag from its final value, using the resolved
// sector bands so flags line up with the category scores.
function peerPhrase(profile) {
  return profile?.peerBased ? `its ${profile.peerCount}-company peer group` : undefined;
}

function applyRowFlags(tabs, bands, sector, phrase) {
  for (const section of ["fundamentals", "ratios", "priceMetrics", "profitability", "growth", "income"]) {
    for (const row of tabs[section] || []) {
      if (!row || !row.metric) continue;
      const detail = flagDetail(row.metric, row.value, bands, sector, phrase);
      row.flag = detail.flag;
      row.flagReason = detail.reason;
    }
  }
}

async function fetchAlphaVantage(ticker) {
  const key = env.ALPHA_VANTAGE_API_KEY;
  if (!isRealKey(key, "your_alpha_vantage_key_here")) return { ok: false, status: "missing_key" };

  const quote = await fetchJson(`https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(ticker)}&apikey=${encodeURIComponent(key)}`);
  if (quote.error) return { ok: false, status: "request_failed" };
  if (quote.data.Note) return { ok: false, status: "rate_limited" };

  const quoteData = quote.data["Global Quote"] || {};
  if (!quoteData["05. price"] && quote.data.Information) return { ok: false, status: "provider_message" };

  return {
    ok: Boolean(quoteData["05. price"]),
    status: quoteData["05. price"] ? "working" : "unexpected_response",
    quote: quoteData,
  };
}

// Daily OHLCV history. Yahoo Finance's chart endpoint is keyless and works
// server-side, so it is the primary source; Alpha Vantage TIME_SERIES_DAILY is
// the fallback when Yahoo is unavailable or throttled.
export async function fetchDailyHistory(ticker, { range = "5y" } = {}) {
  const yahoo = await fetchYahooDailyHistory(ticker, range);
  if (yahoo.ok) return yahoo;

  const alpha = await fetchAlphaVantageDailyHistory(ticker);
  if (alpha.ok) return alpha;

  return { ok: false, status: alpha.status || yahoo.status || "unavailable", bars: [] };
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36";

// Chart series for the Price Metrics tab. Yahoo has no native "3y", so we pull
// the next range up and trim; longer ranges use a coarser interval to keep the
// payload small.
const HISTORY_RANGES = {
  "1y": { yahoo: "1y", interval: "1d" },
  "3y": { yahoo: "5y", interval: "1d", trimYears: 3 },
  "5y": { yahoo: "5y", interval: "1d" },
  "10y": { yahoo: "10y", interval: "1wk" },
  max: { yahoo: "max", interval: "1mo" },
};

export async function fetchPriceHistory(tickerInput, rangeInput) {
  const ticker = sanitizeTicker(tickerInput);
  if (!ticker) return { ok: false, status: "invalid_ticker" };
  const rangeKey = HISTORY_RANGES[rangeInput] ? rangeInput : "1y";
  const plan = HISTORY_RANGES[rangeKey];

  let result = await fetchYahooDailyHistory(ticker, plan.yahoo, plan.interval);
  if (!result.ok && plan.interval === "1d") {
    const alpha = await fetchAlphaVantageDailyHistory(ticker);
    if (alpha.ok) result = alpha;
  }
  if (!result.ok) return { ok: false, status: result.status || "unavailable", range: rangeKey };

  let bars = result.bars;
  if (plan.trimYears && bars.length) {
    const cutoff = new Date(`${bars[bars.length - 1].date}T00:00:00Z`);
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() - plan.trimYears);
    const cutoffIso = cutoff.toISOString().slice(0, 10);
    bars = bars.filter((bar) => bar.date >= cutoffIso);
  }

  const series = bars
    .map((bar) => ({ d: bar.date, c: finiteOrNull(bar.adjClose) ?? finiteOrNull(bar.close) }))
    .filter((point) => point.c !== null);
  if (series.length < 2) return { ok: false, status: "insufficient_history", range: rangeKey };

  const changePct = ((series[series.length - 1].c - series[0].c) / series[0].c) * 100;
  return {
    ok: true,
    status: "working",
    ticker,
    range: rangeKey,
    interval: plan.interval,
    source: result.source || "Yahoo Finance",
    changePct: Number(changePct.toFixed(2)),
    series,
  };
}

// Dividend history. Nasdaq's key-less endpoint is primary but only serves
// Nasdaq-listed symbols; Alpha Vantage DIVIDENDS covers NYSE/AMEX names.
export async function fetchDividends(ticker) {
  const nasdaq = await fetchNasdaqDividends(ticker);
  if (nasdaq.ok) return nasdaq;

  // Yahoo's chart feed carries dividend events for NYSE/AMEX names too, with no key or daily cap.
  const yahoo = await fetchYahooDividends(ticker);
  if (yahoo.ok) return yahoo;

  const alpha = await fetchAlphaVantageDividends(ticker);
  if (alpha.ok) return alpha;

  // When Nasdaq simply doesn't cover the listing, the Alpha Vantage failure is
  // the informative one.
  const primary = nasdaq.status === "nasdaq_non_nasdaq_symbol" ? alpha.status : nasdaq.status;
  return { ok: false, status: primary || alpha.status || "unavailable" };
}

// Nasdaq's public (undocumented, key-less) dividends endpoint. Header-gated: it
// 403s without browser-like headers.
export async function fetchNasdaqDividends(ticker) {
  const symbol = encodeURIComponent(String(ticker || "").toUpperCase());
  const url = `https://api.nasdaq.com/api/quote/${symbol}/dividends?assetclass=stocks`;
  let payload;
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        Origin: "https://www.nasdaq.com",
        Referer: "https://www.nasdaq.com/",
      },
    });
    if (response.status === 403 || response.status === 429) return { ok: false, status: `nasdaq_${response.status}` };
    if (!response.ok) return { ok: false, status: `nasdaq_http_${response.status}` };
    payload = await response.json();
  } catch {
    return { ok: false, status: "nasdaq_network_error" };
  }

  const data = payload?.data;
  if (!data) return { ok: false, status: "nasdaq_no_data" };
  // Nasdaq only serves dividend history for Nasdaq-listed symbols; NYSE/AMEX
  // names come back with this message and null rows.
  if (/non-nasdaq symbols/i.test(payload.message || "")) return { ok: false, status: "nasdaq_non_nasdaq_symbol" };

  const rows = Array.isArray(data.dividends?.rows) ? data.dividends.rows : [];
  const cash = rows
    .filter((row) => /cash/i.test(row.type || ""))
    .map((row) => ({
      exDate: parseUsDate(row.exOrEffDate),
      payDate: parseUsDate(row.paymentDate),
      amount: parseMoneyAmount(row.amount),
    }))
    .filter((row) => row.exDate && row.amount !== null);

  return buildDividendResult(cash, {
    source: "Nasdaq",
    exDate: parseUsDate(data.exDividendDate),
    payDate: parseUsDate(data.dividendPaymentDate),
    annualized: parseMoneyAmount(data.annualizedDividend),
  });
}

// Dividend events from Yahoo's chart feed: every ex-dividend date and amount, back to the listing.
async function fetchYahooDividends(ticker) {
  const symbol = encodeURIComponent(String(ticker || "").replace(/\./g, "-"));
  const path = `/v8/finance/chart/${symbol}?range=40y&interval=1mo&events=div`;
  for (const host of ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]) {
    try {
      const response = await fetch(`https://${host}${path}`, { headers: { "User-Agent": BROWSER_UA, Accept: "application/json" } });
      if (response.status === 429) return { ok: false, status: "yahoo_rate_limited" };
      if (!response.ok) continue;
      const events = (await response.json())?.chart?.result?.[0]?.events?.dividends;
      if (!events) continue;
      const cash = Object.values(events)
        .map((event) => ({
          exDate: Number.isFinite(event?.date) ? new Date(event.date * 1000).toISOString().slice(0, 10) : null,
          payDate: null,
          amount: parseMoneyAmount(event?.amount),
        }))
        .filter((row) => row.exDate && row.amount !== null);
      return buildDividendResult(cash, { source: "Yahoo Finance" });
    } catch {
      continue;
    }
  }
  return { ok: false, status: "yahoo_no_dividends" };
}

// Alpha Vantage DIVIDENDS — keyed fallback that covers NYSE/AMEX symbols.
export async function fetchAlphaVantageDividends(ticker) {
  const key = env.ALPHA_VANTAGE_API_KEY;
  if (!isRealKey(key, "your_alpha_vantage_key_here")) return { ok: false, status: "missing_key" };

  const response = await fetchJson(
    `https://www.alphavantage.co/query?function=DIVIDENDS&symbol=${encodeURIComponent(ticker)}&apikey=${encodeURIComponent(key)}`
  );
  if (response.error) return { ok: false, status: "alpha_request_failed" };
  if (response.data?.Note || response.data?.Information) return { ok: false, status: "alpha_rate_limited" };
  if (!Array.isArray(response.data?.data)) return { ok: false, status: "alpha_no_data" };

  const cash = response.data.data
    .map((row) => ({
      exDate: parseIsoDate(row.ex_dividend_date),
      payDate: parseIsoDate(row.payment_date),
      amount: parseMoneyAmount(row.amount),
    }))
    .filter((row) => row.exDate && row.amount !== null);

  return buildDividendResult(cash, { source: "Alpha Vantage" });
}

// Shared shaping for any dividend source once payments are normalised to
// { exDate: "YYYY-MM-DD", payDate, amount } rows.
function buildDividendResult(cash, { source, exDate = null, payDate = null, annualized = null } = {}) {
  const sorted = [...cash].sort((a, b) => b.exDate.localeCompare(a.exDate));
  if (!sorted.length && !exDate) return { ok: false, status: `${sourceSlug(source)}_no_dividends` };

  const frequency = inferDividendFrequency(sorted);
  const perYear = { Monthly: 12, Quarterly: 4, "Semi-Annual": 2, Annual: 1 }[frequency] || null;

  return {
    ok: true,
    status: "working",
    source,
    exDate: exDate || sorted[0]?.exDate || null,
    payDate: payDate || sorted[0]?.payDate || null,
    frequency,
    years: countDividendGrowthYears(splitAdjustDividends(sorted)),
    growthPct: annualDividendCagr(splitAdjustDividends(sorted)),
    annualized: annualized ?? (perYear && sorted[0] ? Number((sorted[0].amount * perYear).toFixed(4)) : null),
    mostRecentAmount: sorted[0]?.amount ?? null,
    rowCount: sorted.length,
  };
}

function sourceSlug(source) {
  return String(source || "dividend").toLowerCase().replace(/[^a-z]+/g, "_");
}

function parseUsDate(value) {
  const match = String(value || "").match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return null;
  const [, month, day, year] = match;
  return `${year}-${month}-${day}`;
}

function parseIsoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || "")) ? value : null;
}

function parseMoneyAmount(value) {
  const number = Number(String(value ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(number) && number > 0 ? number : null;
}

function inferDividendFrequency(cash) {
  if (cash.length < 2) return null;
  const gaps = [];
  for (let i = 0; i < Math.min(cash.length - 1, 6); i += 1) {
    const days = (new Date(cash[i].exDate) - new Date(cash[i + 1].exDate)) / 86_400_000;
    if (days > 0) gaps.push(days);
  }
  if (!gaps.length) return null;
  const median = gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  if (median <= 45) return "Monthly";
  if (median <= 135) return "Quarterly";
  if (median <= 270) return "Semi-Annual";
  return "Annual";
}

// Restates historical per-share amounts in current-share terms. Nasdaq/Alpha
// Vantage report dividends as paid (not split-adjusted), so a stock split shows
// up as an abrupt ~1/N drop that would otherwise look like a dividend cut.
// `sorted` is newest-first.
function splitAdjustDividends(sorted) {
  if (sorted.length < 2) return sorted;
  let factor = 1;
  const out = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i += 1) {
    const newer = sorted[i - 1].amount;
    const older = sorted[i].amount;
    const ratio = older / newer;
    const rounded = Math.round(ratio);
    if (rounded >= 2 && rounded <= 10 && Math.abs(ratio - rounded) / rounded < 0.08) {
      factor *= rounded;
    }
    out.push({ ...sorted[i], amount: sorted[i].amount / factor });
  }
  return out;
}

// Consecutive completed calendar years where the highest per-share payment rose
// year over year. Uses the peak payment per year (rather than the yearly sum) so
// quarters landing in different calendar years don't cause false breaks, and
// requires a genuine increase each year — a flat payout ends the streak, which
// matches how dividend-growth streaks are conventionally defined.
function countDividendGrowthYears(cash) {
  if (cash.length < 4) return null;
  const peakByYear = new Map();
  for (const row of cash) {
    const year = Number(row.exDate.slice(0, 4));
    peakByYear.set(year, Math.max(peakByYear.get(year) || 0, row.amount));
  }
  const currentYear = new Date().getUTCFullYear();
  const years = [...peakByYear.keys()].filter((year) => year < currentYear).sort((a, b) => b - a);
  if (years.length < 2) return null;

  let streak = 0;
  for (let i = 0; i < years.length - 1; i += 1) {
    if (years[i] - years[i + 1] !== 1) break; // gap in the record
    // Allow a 1% wobble for rounding, but require a real raise.
    if (peakByYear.get(years[i]) <= peakByYear.get(years[i + 1]) * 1.01) break;
    streak += 1;
  }
  return streak; // 0 = the dividend was paid but not raised last year
}

// Compound annual growth of the yearly dividend total over up to 5 complete years (needs 3+).
function annualDividendCagr(cash) {
  const totals = new Map();
  const currentYear = new Date().getUTCFullYear();
  for (const row of cash) {
    const year = Number(row.exDate.slice(0, 4));
    if (year < currentYear) totals.set(year, (totals.get(year) || 0) + row.amount);
  }
  const years = [...totals.keys()].sort((a, b) => b - a).slice(0, 6);
  if (years.length < 4) return null;
  const last = years[0];
  const first = years[years.length - 1];
  const a = totals.get(last);
  const b = totals.get(first);
  if (!(a > 0) || !(b > 0) || last - first < 3) return null;
  return (Math.pow(a / b, 1 / (last - first)) - 1) * 100;
}

async function fetchYahooDailyHistory(ticker, range, interval = "1d") {
  const symbol = encodeURIComponent(String(ticker || "").replace(/\./g, "-"));
  const path = `/v8/finance/chart/${symbol}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}`;
  for (const host of ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]) {
    let payload;
    try {
      const response = await fetch(`https://${host}${path}`, { headers: { "User-Agent": BROWSER_UA, Accept: "application/json" } });
      if (response.status === 429) return { ok: false, status: "yahoo_rate_limited", bars: [] };
      if (!response.ok) continue;
      payload = await response.json();
    } catch {
      continue;
    }

    if (payload?.chart?.error) return { ok: false, status: `yahoo_${payload.chart.error.code || "error"}`, bars: [] };
    const bars = parseYahooChart(payload);
    if (bars.length) return { ok: true, status: "working", source: "Yahoo Finance", bars };
  }
  return { ok: false, status: "yahoo_no_data", bars: [] };
}

function parseYahooChart(payload) {
  const result = payload?.chart?.result?.[0];
  const timestamps = result?.timestamp;
  const quote = result?.indicators?.quote?.[0];
  const adjclose = result?.indicators?.adjclose?.[0]?.adjclose;
  if (!Array.isArray(timestamps) || !quote) return [];

  const bars = [];
  for (let i = 0; i < timestamps.length; i += 1) {
    const close = finiteOrNull(quote.close?.[i]);
    if (!Number.isFinite(timestamps[i]) || close === null) continue;
    bars.push({
      date: new Date(timestamps[i] * 1000).toISOString().slice(0, 10),
      open: finiteOrNull(quote.open?.[i]),
      high: finiteOrNull(quote.high?.[i]),
      low: finiteOrNull(quote.low?.[i]),
      close,
      adjClose: finiteOrNull(adjclose?.[i]) ?? close,
      volume: finiteOrNull(quote.volume?.[i]),
    });
  }
  return bars.sort((a, b) => a.date.localeCompare(b.date));
}

async function fetchAlphaVantageDailyHistory(ticker) {
  const key = env.ALPHA_VANTAGE_API_KEY;
  if (!isRealKey(key, "your_alpha_vantage_key_here")) return { ok: false, status: "missing_key", bars: [] };

  const url = `https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=${encodeURIComponent(ticker)}&outputsize=full&apikey=${encodeURIComponent(key)}`;
  const response = await fetchJson(url);
  if (response.error) return { ok: false, status: "alpha_request_failed", bars: [] };
  if (response.data?.Note || response.data?.Information) return { ok: false, status: "alpha_rate_limited", bars: [] };

  const series = response.data?.["Time Series (Daily)"];
  if (!series || typeof series !== "object") return { ok: false, status: "alpha_no_data", bars: [] };

  const bars = Object.entries(series)
    .map(([date, values]) => ({
      date,
      open: finiteOrNull(values["1. open"]),
      high: finiteOrNull(values["2. high"]),
      low: finiteOrNull(values["3. low"]),
      close: finiteOrNull(values["4. close"]),
      adjClose: finiteOrNull(values["4. close"]),
      volume: finiteOrNull(values["5. volume"]),
    }))
    .filter((bar) => /^\d{4}-\d{2}-\d{2}$/.test(bar.date) && bar.close !== null)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!bars.length) return { ok: false, status: "alpha_no_rows", bars: [] };
  return { ok: true, status: "working", source: "Alpha Vantage", bars };
}

function finiteOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function mean(values) {
  const usable = values.filter((value) => Number.isFinite(value));
  if (!usable.length) return null;
  return usable.reduce((sum, value) => sum + value, 0) / usable.length;
}

// Derives moving averages, RSI, realized volatility, multi-year returns and
// volume stats from a daily-bar series (ascending by date).
export function computeHistoryTechnicals(bars, livePrice) {
  if (!Array.isArray(bars) || bars.length < 20) return null;

  const closes = bars.map((bar) => finiteOrNull(bar.adjClose) ?? finiteOrNull(bar.close)).filter((n) => n !== null);
  const volumes = bars.map((bar) => finiteOrNull(bar.volume));
  const latestBar = bars[bars.length - 1];
  const latestClose = closes[closes.length - 1];
  const price = Number.isFinite(livePrice) && livePrice > 0 ? livePrice : latestClose;

  const sma = (period) => (closes.length >= period ? mean(closes.slice(-period)) : null);
  const ma50 = sma(50);
  const ma200 = sma(200);

  const latestVolume = finiteOrNull(latestBar?.volume);
  const recentVolumes = volumes.slice(-30).filter((n) => n !== null);
  const avgVolume30 = recentVolumes.length ? mean(recentVolumes) : null;

  return {
    asOf: latestBar?.date || null,
    ma50,
    ma200,
    priceVs50: ma50 ? (price / ma50 - 1) * 100 : null,
    priceVs200: ma200 ? (price / ma200 - 1) * 100 : null,
    rsi14: wilderRsi(closes, 14),
    volatilityPct: annualizedVolatilityPct(closes, 252),
    threeYearPct: trailingReturnPct(bars, closes, 3),
    fiveYearPct: trailingReturnPct(bars, closes, 5),
    latestVolume,
    avgVolume30,
    relativeVolume: latestVolume && avgVolume30 ? latestVolume / avgVolume30 : null,
  };
}

function wilderRsi(closes, period) {
  if (closes.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const change = closes[i] - closes[i - 1];
    if (change >= 0) gain += change;
    else loss -= change;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  for (let i = period + 1; i < closes.length; i += 1) {
    const change = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(change, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-change, 0)) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function annualizedVolatilityPct(closes, window) {
  const series = closes.slice(-(window + 1));
  if (series.length < 20) return null;
  const returns = [];
  for (let i = 1; i < series.length; i += 1) {
    if (series[i - 1] > 0 && series[i] > 0) returns.push(Math.log(series[i] / series[i - 1]));
  }
  if (returns.length < 15) return null;
  const avg = mean(returns);
  const variance = mean(returns.map((r) => (r - avg) ** 2));
  return Math.sqrt(variance) * Math.sqrt(252) * 100;
}

function trailingReturnPct(bars, closes, years) {
  const latestDate = new Date(`${bars[bars.length - 1].date}T00:00:00Z`);
  if (Number.isNaN(latestDate.getTime())) return null;
  const target = new Date(latestDate);
  target.setUTCFullYear(target.getUTCFullYear() - years);
  const targetIso = target.toISOString().slice(0, 10);

  let index = bars.findIndex((bar) => bar.date >= targetIso);
  if (index === -1) return null;
  // Only report the full-period return when history actually reaches back that far.
  if (index === 0 && bars[0].date > targetIso) {
    const earliest = new Date(`${bars[0].date}T00:00:00Z`);
    const missingDays = (target - earliest) / 86_400_000;
    if (missingDays < -45) return null;
  }
  const startClose = finiteOrNull(bars[index].adjClose) ?? finiteOrNull(bars[index].close);
  const endClose = closes[closes.length - 1];
  if (!startClose || !endClose) return null;
  return (endClose / startClose - 1) * 100;
}

async function fetchFinnhub(ticker) {
  const key = env.FINNHUB_API_KEY;
  if (!isRealKey(key, "your_finnhub_key_here")) return { ok: false, status: "missing_key" };

  const encodedTicker = encodeURIComponent(ticker);
  const encodedKey = encodeURIComponent(key);
  const today = new Date();
  const from = new Date(today);
  from.setDate(from.getDate() - 30);
  const range = `from=${dateOnly(from)}&to=${dateOnly(today)}`;

  const [quote, profile, metrics, news, financials, priceTarget, recommendations, analystTargets] = await Promise.all([
    fetchJson(`https://finnhub.io/api/v1/quote?symbol=${encodedTicker}&token=${encodedKey}`),
    fetchJson(`https://finnhub.io/api/v1/stock/profile2?symbol=${encodedTicker}&token=${encodedKey}`),
    fetchJson(`https://finnhub.io/api/v1/stock/metric?symbol=${encodedTicker}&metric=all&token=${encodedKey}`),
    fetchJson(`https://finnhub.io/api/v1/company-news?symbol=${encodedTicker}&${range}&token=${encodedKey}`),
    fetchJson(`https://finnhub.io/api/v1/stock/financials-reported?symbol=${encodedTicker}&freq=annual&token=${encodedKey}`),
    fetchJson(`https://finnhub.io/api/v1/stock/price-target?symbol=${encodedTicker}&token=${encodedKey}`),
    fetchJson(`https://finnhub.io/api/v1/stock/recommendation?symbol=${encodedTicker}&token=${encodedKey}`),
    fetchMarketBeatTargets(ticker),
  ]);

  if (quote.httpStatus === 401 || quote.httpStatus === 403) return { ok: false, status: "unauthorized" };
  if (quote.error) return { ok: false, status: "request_failed" };

  return {
    ok: Boolean(numberOrNull(quote.data.c)),
    status: numberOrNull(quote.data.c) ? "working" : "unexpected_response",
    quote: quote.data || {},
    profile: profile.data || {},
    metrics: metrics.data?.metric || {},
    news: Array.isArray(news.data) ? news.data : [],
    financials: financials.data || {},
    priceTarget: priceTarget.data || {},
    recommendations: Array.isArray(recommendations.data) ? recommendations.data : [],
    analystTargets: analystTargets.targets || [],
  };
}

async function fetchMarketBeatTargets(ticker) {
  const exchanges = ["NASDAQ", "NYSE", "NYSEARCA"];
  for (const exchange of exchanges) {
    const url = `https://www.marketbeat.com/stocks/${exchange}/${encodeURIComponent(ticker)}/forecast/`;
    const page = await fetchText(url);
    if (!page.ok || !page.text.includes("history-table")) continue;
    const targets = parseMarketBeatTargets(page.text, url);
    if (targets.length) return { ok: true, status: "working", targets };
  }
  return { ok: false, status: "no_marketbeat_targets", targets: [] };
}

function parseMarketBeatTargets(html, sourceUrl) {
  const tableMatch = html.match(/<table[^>]+id=["']history-table["'][\s\S]*?<tbody>([\s\S]*?)<\/tbody>/i);
  if (!tableMatch) return [];

  return [...tableMatch[1].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)]
    .map((match) => parseMarketBeatTargetRow(match[0], sourceUrl))
    .filter(Boolean)
    .slice(0, 10);
}

function parseMarketBeatTargetRow(rowHtml, sourceUrl) {
  const cells = [...rowHtml.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)];
  if (cells.length < 7) return null;

  const date = cleanHtml(cells[0][2]);
  const institution = cellCleanValue(cells[1][1])?.split("|")[0] || cleanHtml(cells[1][2]);
  const action = cleanHtml(cells[3][2]);
  const rating = cellCleanValue(cells[4][1])?.split("|").pop() || cleanHtml(cells[4][2]);
  const target = marketBeatTargetValue(cellCleanValue(cells[5][1]) || cleanHtml(cells[5][2]));
  const upside = cleanHtml(cells[6][2]);

  if (!institution || !target || target === "N/A") return null;
  return { date, institution, action, rating, target, upside, sourceUrl };
}

function cellCleanValue(attributes) {
  const match = String(attributes || "").match(/\bdata-clean=["']([^"']+)["']/i);
  return match ? decodeHtml(match[1]) : "";
}

function marketBeatTargetValue(value) {
  const prices = [...String(value || "").matchAll(/\$[\d,.]+/g)].map((match) => match[0]);
  return prices.length ? prices[prices.length - 1] : "N/A";
}

function cleanHtml(value) {
  return decodeHtml(String(value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
}

function decodeHtml(value) {
  return String(value || "")
    .replaceAll("&#x279D;", "->")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#039;", "'");
}

let secTickerCache = null;

async function fetchSecCompanyFacts(ticker) {
  const company = await lookupSecCompany(ticker);
  if (!company.ok) return company;

  const cik = String(company.cik).padStart(10, "0");
  const facts = await fetchJson(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`);
  if (facts.httpStatus === 404) return { ok: false, status: "company_facts_not_found", cik };
  if (facts.error || !facts.data?.facts) return { ok: false, status: facts.error || "request_failed", cik };

  // Foreign companies (ADRs) tag their 20-F / 6-K in IFRS, in their own currency. Map that onto
  // the US-GAAP shape the rest of this code reads, then convert the result to USD.
  let source = facts.data.facts;
  let reportingCurrency = "USD";
  let rate = 1;
  const usGaapCount = Object.keys(source["us-gaap"] || {}).length;
  const ifrs = source["ifrs-full"];
  if (ifrs && Object.keys(ifrs).length > usGaapCount) {
    const mapped = ifrsAsUsGaap(ifrs);
    source = { "us-gaap": mapped.usGaap };
    reportingCurrency = mapped.currency;
    if (reportingCurrency !== "USD") {
      rate = await fetchFxToUsd(reportingCurrency);
      if (!rate) return { ok: false, status: "fx_rate_unavailable", cik };
    }
  }

  let financials = extractSecCompanyFinancials(source);
  if (rate !== 1) financials = scaleFinancials(financials, rate);
  const asOf = latestSecFactDate(source);
  return {
    ok: hasFinancialFacts(financials),
    status: hasFinancialFacts(financials) ? "working" : "no_financial_facts",
    cik,
    asOf,
    financials,
    reportingCurrency: reportingCurrency !== "USD" ? reportingCurrency : null,
    fxRate: rate !== 1 ? rate : null,
  };
}

// The SEC ticker map sometimes points a ticker at a newly formed holding-company
// registrant whose XBRL history is sparse or mis-scoped, while the company's real
// filing history stays under the original CIK. Pin those cases to the original.
const SEC_CIK_OVERRIDES = {
  XOM: 34088, // Exxon Mobil Corp (SEC now maps XOM to ExxonMobil Holdings Corp, CIK 2115436)
};

async function lookupSecCompany(ticker) {
  if (SEC_CIK_OVERRIDES[ticker]) return { ok: true, status: "working", cik: SEC_CIK_OVERRIDES[ticker] };

  const map = await fetchSecTickerMap();
  if (!map.ok) return map;

  const match = map.companies.find((company) => company.ticker === ticker);
  if (!match) return { ok: false, status: "ticker_not_found" };
  return { ok: true, status: "working", cik: match.cik };
}

async function fetchSecTickerMap() {
  if (secTickerCache) return { ok: true, status: "cached", companies: secTickerCache };

  const result = await fetchJson("https://www.sec.gov/files/company_tickers.json");
  if (result.error || !result.data || typeof result.data !== "object") {
    return { ok: false, status: result.error || "ticker_map_unavailable" };
  }

  secTickerCache = Object.values(result.data)
    .map((company) => ({
      cik: company.cik_str,
      ticker: String(company.ticker || "").toUpperCase(),
    }))
    .filter((company) => company.cik && company.ticker);

  return { ok: true, status: "working", companies: secTickerCache };
}

const SEC_FACT_FORMS = ["10-Q", "10-K", "20-F", "40-F", "6-K"];

// IFRS concept (ifrs-full) -> the US-GAAP name the extraction code reads. First one with data wins.
const IFRS_TO_US_GAAP = {
  Revenues: ["Revenue"],
  GrossProfit: ["GrossProfit"],
  OperatingIncomeLoss: ["ProfitLossFromOperatingActivities"],
  NetIncomeLoss: ["ProfitLossAttributableToOwnersOfParent", "ProfitLoss"],
  IncomeLossFromContinuingOperationsBeforeIncomeTaxes: ["ProfitLossBeforeTax"],
  IncomeTaxExpenseBenefit: ["IncomeTaxExpenseContinuingOperations"],
  InterestExpense: ["InterestExpense", "FinanceCosts"],
  NetCashProvidedByUsedInOperatingActivities: ["CashFlowsFromUsedInOperatingActivities"],
  PaymentsToAcquirePropertyPlantAndEquipment: ["PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities", "PurchaseOfPropertyPlantAndEquipment"],
  DepreciationDepletionAndAmortization: ["DepreciationAndAmortisationExpense", "AdjustmentsForDepreciationAndAmortisationExpense"],
  PaymentsOfDividends: ["DividendsPaidClassifiedAsFinancingActivities"],
  CashAndCashEquivalentsAtCarryingValue: ["CashAndCashEquivalents"],
  InventoryNet: ["Inventories"],
  AccountsReceivableNetCurrent: ["TradeAndOtherCurrentReceivables", "CurrentTradeReceivables"],
  Assets: ["Assets"],
  AssetsCurrent: ["CurrentAssets"],
  Liabilities: ["Liabilities"],
  LiabilitiesCurrent: ["CurrentLiabilities"],
  LiabilitiesAndStockholdersEquity: ["EquityAndLiabilities"],
  StockholdersEquity: ["EquityAttributableToOwnersOfParent", "Equity"],
  StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest: ["Equity"],
  ShortTermBorrowings: ["CurrentBorrowings", "ShortTermBorrowings"],
  LongTermDebtCurrent: ["CurrentPortionOfLongtermBorrowings", "CurrentPortionOfNoncurrentBorrowings"],
  LongTermDebtNoncurrent: ["NoncurrentBorrowings", "LongtermBorrowings", "NoncurrentPortionOfNoncurrentBorrowings"],
};

// Reshape IFRS facts as "us-gaap" facts in a single currency (the company's reporting currency,
// labelled USD here only so the shared extraction code picks it up; the caller converts it).
function ifrsAsUsGaap(ifrs) {
  const tally = new Map();
  for (const name of ["Assets", "Revenue", "Equity"]) {
    for (const [unit, items] of Object.entries(ifrs[name]?.units || {})) {
      if (unit.includes("/") || unit === "shares" || unit === "pure") continue;
      const count = items.filter((item) => SEC_FACT_FORMS.includes(item.form)).length;
      tally.set(unit, (tally.get(unit) || 0) + count);
    }
  }
  const currency = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "USD";
  const usGaap = {};
  for (const [usName, candidates] of Object.entries(IFRS_TO_US_GAAP)) {
    for (const candidate of candidates) {
      const items = ifrs[candidate]?.units?.[currency];
      if (items?.length) {
        usGaap[usName] = { units: { USD: items } };
        break;
      }
    }
  }
  return { usGaap, currency };
}

// Multiply every money amount by an FX rate. Per-share EPS is dropped: for an ADR the number of
// ordinary shares per ADS is unknown, so it can't be expressed per ADS.
function scaleFinancials(financials, rate) {
  const out = {};
  for (const [key, value] of Object.entries(financials || {})) {
    if (key === "eps") out[key] = null;
    else if (Number.isFinite(value)) out[key] = value * rate;
    else if (value && typeof value === "object") out[key] = scaleFinancials(value, rate);
    else out[key] = value;
  }
  return out;
}

function extractSecCompanyFinancials(facts) {
  const usGaap = facts["us-gaap"] || {};
  const latest = secFinancialReport(usGaap, 0);
  return {
    ...latest,
    previous: secFinancialReport(usGaap, 1),
    threeBack: secFinancialReport(usGaap, 3),
  };
}

// yearsBack: 0 = latest (trailing-twelve-month for flows, most recent quarter-end
// for balance-sheet items); 1 = one year earlier; 3 = three years earlier.
function secFinancialReport(usGaap, yearsBack = 0) {
  const inst = (concepts, options = {}) => secInstantValue(usGaap, concepts, options.units, yearsBack);
  const flow = (concepts, options = {}) => secFlowValue(usGaap, concepts, options.units, yearsBack);
  const value = inst;
  const cash = value(["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"], { instant: true });
  const shortTermInvestments = value(["ShortTermInvestments", "MarketableSecuritiesCurrent"], { instant: true });
  const receivables = value(["AccountsReceivableNetCurrent", "AccountsNotesAndLoansReceivableNetCurrent"], { instant: true });
  const inventory = value(["InventoryNet"], { instant: true });
  const currentDebt = sumNumbers([
    value(["ShortTermBorrowings"], { instant: true }),
    value(["CommercialPaper"], { instant: true }),
    value(["LongTermDebtCurrent"], { instant: true }),
  ]);
  const longTermDebt = value(["LongTermDebtNoncurrent", "LongTermDebt"], { instant: true });
  const totalDebt = sumNumbers([currentDebt, longTermDebt]);
  const currentAssets = value(["AssetsCurrent"], { instant: true });
  const currentLiabilities = value(["LiabilitiesCurrent"], { instant: true });
  const assets = value(["Assets"], { instant: true });
  // Many filers (e.g. KO) never tag a bare us-gaap:Liabilities. Derive total
  // liabilities from the balance-sheet identity: total assets - total equity
  // (equity taken inclusive of noncontrolling interest so it nets to liabilities).
  const equityInclNci =
    value(["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"], { instant: true }) ??
    (() => {
      const common = value(["StockholdersEquity"], { instant: true });
      return common === null ? null : common + (value(["MinorityInterest"], { instant: true }) || 0);
    })();
  const balanceSheetTotal = value(["LiabilitiesAndStockholdersEquity"], { instant: true }) ?? assets;
  const liabilities =
    value(["Liabilities"], { instant: true }) ??
    (balanceSheetTotal !== null && equityInclNci !== null ? balanceSheetTotal - equityInclNci : null);
  const revenue = flow(["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet"]);
  const costsAndExpenses = flow(["CostsAndExpenses"]);
  // Some filers (e.g. oil majors) never tag OperatingIncomeLoss; fall back to
  // total revenue minus total costs and expenses.
  const preTaxForOp = flow(["IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest", "IncomeLossFromContinuingOperationsBeforeIncomeTaxes", "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments"]);
  const interestForOp = flow(["InterestExpenseNonOperating", "InterestExpense", "InterestExpenseDebt", "InterestAndDebtExpense", "InterestExpenseNonoperating"]);
  const costOfRevenue = flow(["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold", "CostOfServices"]);
  const operatingIncome =
    flow(["OperatingIncomeLoss"]) ??
    (revenue !== null && costsAndExpenses !== null ? revenue - costsAndExpenses : null) ??
    // pre-tax income plus the interest paid is operating income when a company doesn't tag it
    (preTaxForOp !== null && interestForOp !== null ? preTaxForOp + Math.abs(interestForOp) : null);
  const netIncome = flow(["NetIncomeLoss"]);
  const incomeBeforeTax = flow(["IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest", "IncomeLossFromContinuingOperationsBeforeIncomeTaxes"]);
  const incomeTaxExpense = flow(["IncomeTaxExpenseBenefit"]);
  const interestExpense = flow(["InterestExpenseNonOperating", "InterestExpense", "InterestExpenseDebt", "InterestAndDebtExpense", "InterestExpenseNonoperating"]);
  const ocf = flow(["NetCashProvidedByUsedInOperatingActivities"]);
  const capex = flow(["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", "PaymentsForCapitalImprovements", "PaymentsToAcquireOtherPropertyPlantAndEquipment"]);
  const depreciationAmortization = flow([
    "DepreciationDepletionAndAmortization",
    "DepreciationDepletionAndAmortizationExpense",
    "DepreciationAndAmortization",
    "Depreciation",
    "DepreciationAmortizationAndAccretionNet",
  ]);
  const dividendsPaidRaw = flow([
    "PaymentsOfDividends",
    "PaymentsOfDividendsCommonStock",
    "PaymentsOfOrdinaryDividends",
    "CommonStocksIncludingAdditionalPaidInCapitalCashDividendsPaid",
  ]);
  const dividendsPaid = dividendsPaidRaw === null ? null : Math.abs(dividendsPaidRaw);
  const ebitda = operatingIncome !== null && depreciationAmortization !== null ? operatingIncome + Math.abs(depreciationAmortization) : null;

  return {
    cash,
    shortTermInvestments,
    receivables,
    inventory,
    assets,
    liabilities,
    debt: totalDebt,
    netDebt: totalDebt !== null && cash !== null ? totalDebt - cash : null,
    equity: value(["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"], { instant: true }),
    currentAssets,
    currentLiabilities,
    workingCapital: currentAssets !== null && currentLiabilities !== null ? currentAssets - currentLiabilities : null,
    revenue,
    grossProfit: flow(["GrossProfit"]) ?? (revenue !== null && costOfRevenue !== null ? revenue - costOfRevenue : null),
    operatingIncome,
    netIncome,
    incomeBeforeTax,
    incomeTaxExpense,
    interestExpense,
    eps: flow(["EarningsPerShareDiluted", "EarningsPerShareBasic"], { units: ["USD/shares"] }),
    ocf,
    capex,
    fcf: ocf !== null && capex !== null ? ocf - Math.abs(capex) : null,
    depreciationAmortization,
    ebitda,
    dividendsPaid,
    // bank figures (empty for other companies)
    netInterestIncome: flow(["InterestIncomeExpenseNet"]),
    nonInterestIncome: flow(["NoninterestIncome"]),
    nonInterestExpense: flow(["NoninterestExpense"]),
    provision: flow(["ProvisionForLoanLeaseAndOtherLosses", "ProvisionForLoanLossesExpensed", "ProvisionForCreditLosses", "ProvisionForLoanAndLeaseLosses"]),
    loansGross: value(["FinancingReceivableExcludingAccruedInterestBeforeAllowanceForCreditLoss", "LoansAndLeasesReceivableGrossCarryingAmount", "FinancingReceivableBeforeAllowanceForCreditLosses"], { instant: true }),
    allowance: value(["FinancingReceivableAllowanceForCreditLossExcludingAccruedInterest", "FinancingReceivableAllowanceForCreditLosses", "LoansAndLeasesReceivableAllowance"], { instant: true }),
    nonaccrual: value(["FinancingReceivableExcludingAccruedInterestNonaccrual", "FinancingReceivableRecordedInvestmentNonaccrualStatus", "FinancingReceivableNonaccrual"], { instant: true }),
    deposits: value(["Deposits"], { instant: true }),
    goodwill: value(["Goodwill"], { instant: true }),
    intangibles: value(["IntangibleAssetsNetExcludingGoodwill", "FiniteLivedIntangibleAssetsNet"], { instant: true }),
  };
}

function secFactUnits(units, preferredUnits) {
  if (preferredUnits) return preferredUnits.map((unit) => units[unit] || []).filter((items) => items.length);
  return [units.USD || units.shares || Object.values(units).find((items) => Array.isArray(items)) || []];
}

function secDayspan(start, end) {
  return Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000);
}

function secDedupeByEnd(items) {
  const seen = new Set();
  return items.filter((item) => (seen.has(item.end) ? false : seen.add(item.end)));
}

// Merge candidate concepts into one date-sorted series. When two concepts report
// the same period, the earlier-listed concept wins (it is the preferred tag);
// this lets a fallback concept fill gaps a filer left in the primary one.
function secConceptItems(usGaap, concepts, preferredUnits, predicate) {
  const all = [];
  concepts.forEach((concept, priority) => {
    const fact = usGaap[concept];
    if (!fact?.units) return;
    for (const item of secFactUnits(fact.units, preferredUnits).flat()) {
      if (SEC_FACT_FORMS.includes(item.form) && Number.isFinite(Number(item.val)) && predicate(item)) {
        all.push({ ...item, val: Number(item.val), priority });
      }
    }
  });
  all.sort((a, b) => String(b.end || "").localeCompare(String(a.end || "")) || a.priority - b.priority);
  return all;
}

// Point-in-time (balance-sheet) value at roughly `yearsBack` years before latest.
function secInstantValue(usGaap, concepts, preferredUnits, yearsBack = 0) {
  const items = secDedupeByEnd(secConceptItems(usGaap, concepts, preferredUnits, (item) => item.end && !item.start));
  if (!items.length) return null;
  if (yearsBack === 0) return items[0].val;

  const targetMs = Date.parse(items[0].end) - yearsBack * 365 * 86_400_000;
  let best = null;
  let bestDiff = Infinity;
  for (const item of items) {
    const diff = Math.abs(Date.parse(item.end) - targetMs);
    if (diff < bestDiff) {
      best = item;
      bestDiff = diff;
    }
  }
  return best && bestDiff <= 130 * 86_400_000 ? best.val : null;
}

// Trailing-twelve-month flow value whose window ends `yearsBack` years before the
// latest data. Order of preference:
//   1. YTD bridge  — latest annual 10-K + current-year YTD (from 10-Qs) minus the
//      prior-year YTD through the same fiscal point. Keeps the figure current.
//   2. 4-quarter sum of clean standalone quarters.
//   3. the bare annual 10-K figure (may lag up to a year).
//   4. (year 0 only) 4x the most recent standalone quarter.
function secFlowValue(usGaap, concepts, preferredUnits, yearsBack = 0) {
  const items = secConceptItems(usGaap, concepts, preferredUnits, (item) => item.start && item.end);
  if (!items.length) return null;

  const quarters = secDedupeByEnd(items.filter((item) => within(secDayspan(item.start, item.end), 80, 100)));
  const partials = secDedupeByEnd(items.filter((item) => within(secDayspan(item.start, item.end), 80, 320)));
  const annuals = secDedupeByEnd(items.filter((item) => within(secDayspan(item.start, item.end), 330, 400)));

  const bridge = secTtmBridge(annuals[yearsBack], partials, yearsBack);
  if (bridge !== null) return bridge;

  const window = quarters.slice(yearsBack * 4, yearsBack * 4 + 4);
  if (window.length === 4) {
    const span = secDayspan(window[3].start, window[0].end);
    if (span >= 350 && span <= 385) return window.reduce((sum, item) => sum + item.val, 0);
  }
  if (annuals[yearsBack]) return annuals[yearsBack].val;
  if (yearsBack === 0 && quarters[0]) return quarters[0].val * 4;
  return null;
}

function within(value, lo, hi) {
  return value >= lo && value <= hi;
}

// annual + currentYTD - priorYearYTD, all measured to the same fiscal point.
function secTtmBridge(annual, partials, yearsBack) {
  if (!annual || !partials.length) return null;

  // Current-year YTD: the most recent partial that begins right after this annual ends.
  const afterAnnual = partials
    .filter((item) => Math.abs(Date.parse(item.start) - Date.parse(annual.end)) <= 20 * 86_400_000)
    .sort((a, b) => Date.parse(b.end) - Date.parse(a.end));
  const current = afterAnnual[0];
  if (!current) return null;
  const ytdDays = secDayspan(current.start, current.end);
  // A single-quarter YTD makes the bridge hostage to seasonal working-capital
  // swings; wait until at least two quarters of the new year are on file.
  if (ytdDays < 150) return null;

  // Prior-year YTD of the same length, ending ~1 year before.
  const targetEnd = Date.parse(current.end) - 365 * 86_400_000;
  let prior = null;
  let bestDiff = Infinity;
  for (const item of partials) {
    if (item === current) continue;
    if (Math.abs(secDayspan(item.start, item.end) - ytdDays) > 20) continue;
    const diff = Math.abs(Date.parse(item.end) - targetEnd);
    if (diff < bestDiff && diff <= 45 * 86_400_000) {
      prior = item;
      bestDiff = diff;
    }
  }
  if (!prior) return null;

  return annual.val + current.val - prior.val;
}

function hasFinancialFacts(financials) {
  const core = ["assets", "revenue", "netIncome", "ocf", "equity"].filter((key) => Number.isFinite(financials[key]));
  if (core.length < 3) return false;
  // Reject brand-new / sparse registrants (e.g. a freshly-spun holding company
  // the SEC ticker map has started pointing at) that have no prior-year history —
  // their single-period XBRL is often mis-scoped. Genuine multi-year filers are
  // unaffected; recent IPOs fall back to Finnhub metrics.
  const priorYear = financials.previous || {};
  return Number.isFinite(priorYear.revenue) || Number.isFinite(priorYear.netIncome);
}

function latestSecFactDate(facts) {
  const usGaap = facts?.["us-gaap"] || {};
  const dates = Object.values(usGaap)
    .flatMap((fact) => Object.values(fact.units || {}))
    .flatMap((items) => items)
    .filter((item) => SEC_FACT_FORMS.includes(item.form) && item.end)
    .map((item) => item.end)
    .sort((a, b) => String(b).localeCompare(String(a)));
  return dates[0] || "";
}

async function fetchLatestEdgarFiling(ticker) {
  const company = await lookupSecCompany(ticker);
  if (!company.ok) return company;

  const cik = String(company.cik).padStart(10, "0");
  const submissions = await fetchJson(`https://data.sec.gov/submissions/CIK${cik}.json`);
  if (submissions.error || !submissions.data?.filings?.recent) {
    return { ok: false, status: submissions.error || "submissions_unavailable", cik };
  }

  const filer = classifyFiler(submissions.data.filings.recent);
  if (filer.type === "foreign") return fetchForeignFilings(company, cik, submissions.data.filings.recent, filer);

  const filingMeta = latestPreferredFiling(submissions.data.filings.recent);
  if (!filingMeta) return { ok: false, status: "no_10q_or_10k_found", cik, filer };

  const documentUrl = edgarDocumentUrl(company.cik, filingMeta.accessionNumber, filingMeta.primaryDocument);
  const document = await fetchText(documentUrl);
  if (!document.ok) return { ok: false, status: document.status, cik, ...filingMeta, documentUrl };

  try {
    const filing = parseFilingText(filingMeta.primaryDocument || "edgar-filing.html", document.text);
    return {
      ok: true,
      status: "working",
      cik,
      ...filingMeta,
      documentUrl,
      filing,
    };
  } catch (error) {
    return {
      ok: false,
      status: error.message || "filing_parse_failed",
      cik,
      ...filingMeta,
      documentUrl,
    };
  }
}

// A foreign private issuer (what an ADR's company is) files 20-F / 40-F annually and 6-K for
// interim news, instead of the 10-K / 10-Q / 8-K a US company files. Whichever family appears
// most recently in the filing list wins, so a company that switched filing types is handled.
function classifyFiler(recent) {
  const forms = Array.isArray(recent.form) ? recent.form : [];
  const first = (set) => forms.findIndex((form) => set.includes(form));
  const foreign = first(["20-F", "40-F", "6-K"]);
  const domestic = first(["10-K", "10-Q"]);
  const type = foreign >= 0 && (domestic < 0 || foreign < domestic) ? "foreign" : "domestic";
  return { type, annualForm: forms.includes("20-F") ? "20-F" : forms.includes("40-F") ? "40-F" : null };
}

function filingRows(recent) {
  const forms = Array.isArray(recent.form) ? recent.form : [];
  return forms
    .map((form, index) => ({
      form,
      accessionNumber: recent.accessionNumber?.[index],
      primaryDocument: recent.primaryDocument?.[index],
      filingDate: recent.filingDate?.[index],
    }))
    .filter((row) => row.accessionNumber && row.primaryDocument);
}

const fxCache = new Map();

// Units of USD per 1 unit of `currency` (Yahoo FX quote), or null if unavailable.
async function fetchFxToUsd(currency) {
  const code = String(currency || "").toUpperCase();
  if (!code || code === "USD") return 1;
  const cached = fxCache.get(code);
  if (cached && Date.now() - cached.at < 6 * 3600 * 1000) return cached.rate;
  const history = await fetchYahooDailyHistory(`${code}USD=X`, "5d").catch(() => null);
  const last = history?.bars?.[history.bars.length - 1];
  const rate = last && Number.isFinite(last.close) && last.close > 0 ? last.close : null;
  if (rate) fxCache.set(code, { rate, at: Date.now() });
  return rate;
}

async function fetchForeignFilings(company, cik, recent, filer) {
  const rows = filingRows(recent);
  const annualRow = rows.find((row) => row.form === "20-F" || row.form === "40-F");
  const sixKRows = rows.filter((row) => row.form === "6-K").slice(0, 4);
  const filings = [];

  const load = async (row, options) => {
    const documentUrl = edgarDocumentUrl(company.cik, row.accessionNumber, row.primaryDocument);
    const indexUrl = `https://www.sec.gov/Archives/edgar/data/${Number(company.cik)}/${String(row.accessionNumber).replaceAll("-", "")}/`;
    const meta = { form: row.form, filingDate: row.filingDate, documentUrl, indexUrl };
    const document = await fetchText(documentUrl);
    if (!document.ok) return { meta, filing: null };
    try {
      let filing = parseFilingText(row.primaryDocument || "edgar-filing.html", document.text, options);
      // Money in the filing is in the company's reporting currency; the app works in USD.
      if (filing.factCount > 0 && filing.currency && filing.currency !== "USD") {
        const rate = await fetchFxToUsd(filing.currency);
        filing = rate ? convertFilingToUsd(filing, rate) : null;
        if (!filing) meta.note = "reporting currency could not be converted to USD";
      }
      return { meta, filing };
    } catch {
      return { meta, filing: null };
    }
  };

  let annual = null;
  if (annualRow) {
    const result = await load(annualRow, { contextAware: true });
    annual = { ...result.meta, parsed: Boolean(result.filing?.factCount) };
    if (result.filing?.factCount) filings.push({ ...result.meta, filing: result.filing, originalCurrency: result.filing.originalCurrency, fxRate: result.filing.fxRate });
  }

  // 6-Ks are free-form. Try the most recent few for ones that carry XBRL financial statements;
  // always remember the latest one so it can be linked.
  let sixK = sixKRows[0]
    ? { form: "6-K", filingDate: sixKRows[0].filingDate, documentUrl: edgarDocumentUrl(company.cik, sixKRows[0].accessionNumber, sixKRows[0].primaryDocument), indexUrl: `https://www.sec.gov/Archives/edgar/data/${Number(company.cik)}/${String(sixKRows[0].accessionNumber).replaceAll("-", "")}/`, parsed: false }
    : null;
  for (const row of sixKRows) {
    const result = await load(row, { contextAware: true });
    if (result.filing?.factCount > 0) {
      filings.push({ ...result.meta, filing: result.filing, originalCurrency: result.filing.originalCurrency, fxRate: result.filing.fxRate });
      if (sixK && row.filingDate === sixK.filingDate) sixK.parsed = true;
      break;
    }
  }

  filings.sort((a, b) => String(b.filingDate).localeCompare(String(a.filingDate)));
  return {
    ok: filings.length > 0,
    status: filings.length ? "working" : annualRow || sixK ? "foreign_filing_without_financial_data" : "no_20f_or_6k_found",
    cik,
    form: filings[0]?.form,
    filingDate: filings[0]?.filingDate,
    filings,
    filer: { type: "foreign", annualForm: filer.annualForm, annual, sixK },
  };
}

function buildFilerInfo(edgarFiling, profile, fx, sec = {}) {
  const f = edgarFiling?.filer;
  const country = profile?.country || null;
  // SEC form history is the authority; the listing country only decides when the SEC lookup failed.
  const type = f ? f.type : country && country !== "US" ? "foreign" : "domestic";
  const currencies = [...new Set((edgarFiling?.filings || []).map((x) => x.originalCurrency).filter(Boolean))];
  return {
    type,
    isAdr: type === "foreign",
    country,
    homeCurrency: fx?.currency || null,
    fxRate: sec.fxRate ?? (edgarFiling?.filings || []).find((x) => x.fxRate)?.fxRate ?? null,
    reportingCurrency: sec.reportingCurrency || currencies[0] || null,
    annual: f?.annual || null,
    sixK: f?.sixK || null,
  };
}

function latestPreferredFiling(recent) {
  const forms = Array.isArray(recent.form) ? recent.form : [];
  const accessions = recent.accessionNumber || [];
  const documents = recent.primaryDocument || [];
  const dates = recent.filingDate || [];
  const rows = forms.map((form, index) => ({
    form,
    accessionNumber: accessions[index],
    primaryDocument: documents[index],
    filingDate: dates[index],
  })).filter((row) => row.accessionNumber && row.primaryDocument);

  return rows.find((row) => row.form === "10-Q") || rows.find((row) => row.form === "10-K") || null;
}

function edgarDocumentUrl(cik, accessionNumber, primaryDocument) {
  const cikPath = String(Number(cik));
  const accessionPath = String(accessionNumber).replaceAll("-", "");
  return `https://www.sec.gov/Archives/edgar/data/${cikPath}/${accessionPath}/${encodeURIComponent(primaryDocument)}`;
}

function extractReportedFinancials(financials) {
  const reports = Array.isArray(financials?.data) ? financials.data : [];
  const latest = extractFinancialReport(reports[0]?.report || {});
  return {
    ...latest,
    previous: extractFinancialReport(reports[1]?.report || {}),
    threeBack: extractFinancialReport(reports[3]?.report || {}),
  };
}

function extractFinancialReport(report) {
  const bs = conceptMap(report.bs || []);
  const ic = conceptMap(report.ic || []);
  const cf = conceptMap(report.cf || []);

  const cash = valueOf(bs, ["us-gaap_CashAndCashEquivalentsAtCarryingValue", "us-gaap_CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"]);
  const shortTermInvestments = valueOf(bs, ["us-gaap_ShortTermInvestments", "us-gaap_MarketableSecuritiesCurrent"]);
  const receivables = valueOf(bs, ["us-gaap_AccountsReceivableNetCurrent", "us-gaap_AccountsNotesAndLoansReceivableNetCurrent"]);
  const inventory = valueOf(bs, ["us-gaap_InventoryNet"]);
  const currentDebt = sumNumbers([
    valueOf(bs, ["us-gaap_ShortTermBorrowings"]),
    valueOf(bs, ["us-gaap_CommercialPaper"]),
    valueOf(bs, ["us-gaap_LongTermDebtCurrent"]),
  ]);
  const longTermDebt = valueOf(bs, ["us-gaap_LongTermDebtNoncurrent", "us-gaap_LongTermDebt"]);
  const totalDebt = sumNumbers([currentDebt, longTermDebt]);
  const currentAssets = valueOf(bs, ["us-gaap_AssetsCurrent"]);
  const currentLiabilities = valueOf(bs, ["us-gaap_LiabilitiesCurrent"]);
  const assets = valueOf(bs, ["us-gaap_Assets"]);
  const equityInclNci =
    valueOf(bs, ["us-gaap_StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"]) ??
    (() => {
      const common = valueOf(bs, ["us-gaap_StockholdersEquity"]);
      return common === null ? null : common + (valueOf(bs, ["us-gaap_MinorityInterest"]) || 0);
    })();
  const balanceSheetTotal = valueOf(bs, ["us-gaap_LiabilitiesAndStockholdersEquity"]) ?? assets;
  const liabilities =
    valueOf(bs, ["us-gaap_Liabilities"]) ??
    (balanceSheetTotal !== null && equityInclNci !== null ? balanceSheetTotal - equityInclNci : null);
  const revenue = valueOf(ic, ["us-gaap_RevenueFromContractWithCustomerExcludingAssessedTax", "us-gaap_Revenues", "us-gaap_SalesRevenueNet"]);
  const costsAndExpenses = valueOf(ic, ["us-gaap_CostsAndExpenses"]);
  const operatingIncome =
    valueOf(ic, ["us-gaap_OperatingIncomeLoss"]) ??
    (revenue !== null && costsAndExpenses !== null ? revenue - costsAndExpenses : null);
  const netIncome = valueOf(ic, ["us-gaap_NetIncomeLoss"]);
  const incomeBeforeTax = valueOf(ic, ["us-gaap_IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest", "us-gaap_IncomeLossFromContinuingOperationsBeforeIncomeTaxes"]);
  const incomeTaxExpense = valueOf(ic, ["us-gaap_IncomeTaxExpenseBenefit"]);
  const interestExpense = valueOf(ic, ["us-gaap_InterestExpenseNonOperating", "us-gaap_InterestExpense"]);
  const ocf = valueOf(cf, ["us-gaap_NetCashProvidedByUsedInOperatingActivities"]);
  const capex = valueOf(cf, ["us-gaap_PaymentsToAcquirePropertyPlantAndEquipment"]);
  const depreciationAmortization = valueOf(cf, [
    "us-gaap_DepreciationDepletionAndAmortization",
    "us-gaap_DepreciationDepletionAndAmortizationExpense",
    "us-gaap_DepreciationAndAmortization",
    "us-gaap_Depreciation",
    "us-gaap_DepreciationAmortizationAndAccretionNet",
  ]);
  const dividendsPaidRaw = valueOf(cf, [
    "us-gaap_PaymentsOfDividends",
    "us-gaap_PaymentsOfDividendsCommonStock",
    "us-gaap_PaymentsOfOrdinaryDividends",
    "us-gaap_CommonStocksIncludingAdditionalPaidInCapitalCashDividendsPaid",
  ]);
  const dividendsPaid = dividendsPaidRaw === null ? null : Math.abs(dividendsPaidRaw);
  const ebitda = operatingIncome !== null && depreciationAmortization !== null ? operatingIncome + Math.abs(depreciationAmortization) : null;

  return {
    cash,
    shortTermInvestments,
    receivables,
    inventory,
    assets,
    liabilities,
    debt: totalDebt,
    netDebt: totalDebt !== null && cash !== null ? totalDebt - cash : null,
    equity: valueOf(bs, ["us-gaap_StockholdersEquity", "us-gaap_StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"]),
    currentAssets,
    currentLiabilities,
    workingCapital: currentAssets !== null && currentLiabilities !== null ? currentAssets - currentLiabilities : null,
    revenue,
    grossProfit: valueOf(ic, ["us-gaap_GrossProfit"]),
    operatingIncome,
    netIncome,
    incomeBeforeTax,
    incomeTaxExpense,
    interestExpense,
    eps: valueOf(ic, ["us-gaap_EarningsPerShareDiluted", "us-gaap_EarningsPerShareBasic"]),
    ocf,
    capex,
    fcf: ocf !== null && capex !== null ? ocf - Math.abs(capex) : null,
    depreciationAmortization,
    ebitda,
    dividendsPaid,
  };
}

function applyReportedFinancials(stock, financials) {
  stock.cash = formatLargeNumber(financials.cash) || "N/A";
  stock.assets = formatLargeNumber(financials.assets) || "N/A";
  stock.liabilities = formatLargeNumber(financials.liabilities) || "N/A";
  stock.debt = formatLargeNumber(financials.debt) || "N/A";
  stock.netDebt = formatLargeNumber(financials.netDebt) || "N/A";
  stock.equity = formatLargeNumber(financials.equity) || "N/A";
  stock.currentAssets = formatLargeNumber(financials.currentAssets) || "N/A";
  stock.currentLiabilities = formatLargeNumber(financials.currentLiabilities) || "N/A";
  stock.workingCapital = formatLargeNumber(financials.workingCapital) || "N/A";
  stock.revenue = formatLargeNumber(financials.revenue) || "N/A";
  stock.grossProfit = formatLargeNumber(financials.grossProfit) || "N/A";
  stock.operatingIncome = formatLargeNumber(financials.operatingIncome) || "N/A";
  stock.netIncome = formatLargeNumber(financials.netIncome) || "N/A";
  stock.eps = formatMoney(financials.eps) || stock.eps;
  stock.ocf = formatLargeNumber(financials.ocf) || "N/A";
  stock.capex = formatLargeNumber(financials.capex) || "N/A";
  stock.fcf = formatLargeNumber(financials.fcf) || "N/A";
  stock.fcfMargin = financials.fcf !== null && financials.revenue ? formatPercent((financials.fcf / financials.revenue) * 100) : stock.fcfMargin;
  stock.debtAssets = financials.debt !== null && financials.assets ? formatPercent((financials.debt / financials.assets) * 100) : stock.debtAssets;
  stock.dividend.payout = financials.dividendsPaid && financials.netIncome ? formatPercent((financials.dividendsPaid / financials.netIncome) * 100) : stock.dividend.payout;
  stock.dividend.fcfPayout = financials.dividendsPaid && financials.fcf ? formatPercent((financials.dividendsPaid / financials.fcf) * 100) : stock.dividend.fcfPayout;
}

function applyDerivedCalculations(stock, context) {
  stock.calculatedFields = {};
  const { financials, livePrice, marketCap, metrics, volume } = context;

  setCalculated(stock, "Distance from 52-Week High", "distHigh", formatSignedPercent(ratioDelta(livePrice, numberOrNull(metrics["52WeekHigh"]))));
  setCalculated(stock, "Distance from 52-Week Low", "distLow", formatSignedPercent(ratioDelta(livePrice, numberOrNull(metrics["52WeekLow"]))));
  setCalculated(stock, "Relative Volume", "relativeVolume", formatMultiple(safeDivide(volume || shortAverageVolumeShares(metrics), averageVolumeShares(metrics))));
  setCalculated(stock, "Price vs 50-Day Moving Average", "priceVs50", formatSignedPercent(ratioDelta(livePrice, numberOrNull(metrics["50DayMovingAverage"]))));
  setCalculated(stock, "Price vs 200-Day Moving Average", "priceVs200", formatSignedPercent(ratioDelta(livePrice, numberOrNull(metrics["200DayMovingAverage"]))));

  setCalculated(stock, "Free Cash Flow Yield", "fcfYield", formatPercent(percentRatio(financials.fcf, marketCap)));
  setCalculated(stock, "Quick Ratio", "quickRatio", formatMultiple(safeDivide(sumNumbers([financials.cash, financials.shortTermInvestments, financials.receivables]), financials.currentLiabilities)));
  setCalculated(stock, "EV/EBITDA", "evEbitda", formatMultiple(safeDivide(enterpriseValue(marketCap, financials), financials.ebitda)));
  setCalculated(stock, "Net Debt / EBITDA", "netDebtEbitda", formatMultiple(safeDivide(financials.netDebt, financials.ebitda)));
  setCalculated(stock, "Interest Coverage", "interestCoverage", formatMultiple(safeDivide(financials.operatingIncome, absoluteOrNull(financials.interestExpense))));
  setCalculated(stock, "ROIC", "roic", formatPercent(percentRatio(nopat(financials), investedCapital(financials))));
  setCalculated(stock, "Return on Invested Capital", "roic", stock.roic);
  setCalculated(stock, "Asset Turnover", "assetTurnover", formatMultiple(safeDivide(financials.revenue, financials.assets)));

  setCalculated(stock, "EBITDA Margin", "ebitdaMargin", formatPercent(percentRatio(financials.ebitda, financials.revenue)));
  setCalculated(stock, "Earnings Quality", "earningsQuality", formatMultiple(safeDivide(financials.ocf, financials.netIncome)));
  setCalculated(stock, "Cash Conversion", "cashConversion", formatPercent(percentRatio(financials.fcf, financials.netIncome)));

  setCalculated(stock, "Net Income Growth", "niGrowth", formatSignedPercent(ratioDelta(financials.netIncome, financials.previous?.netIncome)));
  setCalculated(stock, "EBITDA Growth", "ebitdaGrowth", formatSignedPercent(ratioDelta(financials.ebitda, financials.previous?.ebitda)));
  setCalculated(stock, "Free Cash Flow Growth", "fcfGrowth", formatSignedPercent(ratioDelta(financials.fcf, financials.previous?.fcf)));
  setCalculated(stock, "Book Value Growth", "bookGrowth", formatSignedPercent(ratioDelta(financials.equity, financials.previous?.equity)));
  setCalculated(stock, "Margin Expansion / Compression", "marginChange", formatPointDelta(
    percentRatio(financials.netIncome, financials.revenue),
    percentRatio(financials.previous?.netIncome, financials.previous?.revenue)
  ));

  // 3-year compound growth from the SEC history when Finnhub doesn't supply it.
  const cagr = (now, then, years) => (Number.isFinite(now) && Number.isFinite(then) && now > 0 && then > 0 ? (Math.pow(now / then, 1 / years) - 1) * 100 : null);
  if (stock.epsCagr === "N/A") setCalculated(stock, "EPS Growth 3Y CAGR", "epsCagr", formatSignedPercent(cagr(financials.eps, financials.threeBack?.eps, 3)));
  if (stock.revCagr === "N/A") setCalculated(stock, "Revenue Growth 3Y CAGR", "revCagr", formatSignedPercent(cagr(financials.revenue, financials.threeBack?.revenue, 3)));

  if (stock.dividend.payout === "N/A") {
    setDividendCalculated(stock, "Payout Ratio", "payout", formatPercent(percentRatio(financials.dividendsPaid, financials.netIncome)));
  }
  if (stock.dividend.fcfPayout === "N/A") {
    setDividendCalculated(stock, "Free Cash Flow Payout Ratio", "fcfPayout", formatPercent(percentRatio(financials.dividendsPaid, financials.fcf)));
  }
}

function applyHistoryTechnicals(stock, history, livePrice) {
  if (!history?.ok || !Array.isArray(history.bars) || !history.bars.length) return;
  const tech = computeHistoryTechnicals(history.bars, livePrice);
  if (!tech) return;

  const label = sourceWithAsOf(history.source || "Daily price history", tech.asOf, "history through");
  const fill = (field, property, value) => {
    if (!value || value === "N/A" || stock[property] !== "N/A") return;
    stock[property] = value;
    stock.calculatedFields[field] = label;
  };

  fill("50-Day Moving Average", "ma50", formatMoney(tech.ma50));
  fill("200-Day Moving Average", "ma200", formatMoney(tech.ma200));
  fill("Price vs 50-Day Moving Average", "priceVs50", formatSignedPercent(tech.priceVs50));
  fill("Price vs 200-Day Moving Average", "priceVs200", formatSignedPercent(tech.priceVs200));
  fill("RSI", "rsi", formatNumber(tech.rsi14, 1));
  fill("Volatility", "volatility", formatPercent(tech.volatilityPct));
  fill("3-Year Return", "threeYear", formatSignedPercent(tech.threeYearPct));
  fill("5-Year Return", "fiveYear", formatSignedPercent(tech.fiveYearPct));
  fill("Trading Volume", "volume", formatVolume(tech.latestVolume));
  fill("Average Volume", "avgVolume", formatVolume(tech.avgVolume30));
  fill("Relative Volume", "relativeVolume", formatMultiple(tech.relativeVolume));
}

function applyDividendHistory(stock, dividends) {
  if (!dividends?.ok) return;
  const label = `${dividends.source || "Dividend"} dividend history`;
  const div = stock.dividend;

  const set = (field, property, value) => {
    if (!value || value === "N/A") return;
    div[property] = value;
    stock.calculatedFields[field] = label;
  };

  set("Ex-Dividend Date", "exDate", formatSourceDate(dividends.exDate));
  set("Payment Date", "payDate", formatSourceDate(dividends.payDate));
  set("Dividend Frequency", "frequency", dividends.frequency);
  if (Number.isFinite(dividends.years)) set("Years of Dividend Growth", "years", `${dividends.years}`);
  if ((div.growth === "N/A" || !div.growth) && Number.isFinite(dividends.growthPct)) {
    set("Dividend Growth Rate", "growth", formatSignedPercent(dividends.growthPct));
    stock.calculatedFields["Dividend Growth"] = label;
  }
  if (div.annual === "N/A" && dividends.annualized) {
    set("Annual Dividend Per Share", "annual", formatMoney(dividends.annualized));
  }

  div.pays = true;
  if (!div.safety || div.safety === "No dividend currently detected.") {
    div.safety = `${dividends.source || "Dividend"} dividend history detected`;
  }
}

function setCalculated(stock, field, property, value) {
  if (!value || value === "N/A") return;
  stock[property] = value;
  stock.calculatedFields[field] = "Calculated";
}

function setDividendCalculated(stock, field, property, value) {
  if (!value || value === "N/A") return;
  stock.dividend[property] = value;
  stock.calculatedFields[field] = "Calculated";
}

function ratioDelta(current, prior) {
  if (!Number.isFinite(current) || !Number.isFinite(prior) || prior === 0) return null;
  return ((current - prior) / Math.abs(prior)) * 100;
}

function percentRatio(numerator, denominator) {
  const ratio = safeDivide(numerator, denominator);
  return ratio === null ? null : ratio * 100;
}

function safeDivide(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null;
  return numerator / denominator;
}

function averageVolumeShares(metrics) {
  const threeMonthAverageMillions = numberOrNull(metrics["3MonthAverageTradingVolume"]);
  return threeMonthAverageMillions === null ? null : threeMonthAverageMillions * 1_000_000;
}

function shortAverageVolumeShares(metrics) {
  const tenDayAverageMillions = numberOrNull(metrics["10DayAverageTradingVolume"]);
  return tenDayAverageMillions === null ? null : tenDayAverageMillions * 1_000_000;
}

function enterpriseValue(marketCap, financials) {
  if (!Number.isFinite(marketCap) || !Number.isFinite(financials.debt) || !Number.isFinite(financials.cash)) return null;
  return marketCap + financials.debt - financials.cash;
}

function absoluteOrNull(value) {
  return Number.isFinite(value) ? Math.abs(value) : null;
}

function nopat(financials) {
  if (!Number.isFinite(financials.operatingIncome)) return null;
  return financials.operatingIncome * (1 - effectiveTaxRate(financials));
}

function effectiveTaxRate(financials) {
  const rate = safeDivide(financials.incomeTaxExpense, financials.incomeBeforeTax);
  if (rate === null || rate < 0 || rate > 0.5) return 0.21;
  return rate;
}

function investedCapital(financials) {
  const debtPlusEquity = sumNumbers([financials.debt, financials.equity]);
  if (debtPlusEquity === null) return null;
  return Number.isFinite(financials.cash) ? debtPlusEquity - financials.cash : debtPlusEquity;
}

function formatPointDelta(currentPercent, priorPercent) {
  if (!Number.isFinite(currentPercent) || !Number.isFinite(priorPercent)) return "";
  const delta = currentPercent - priorPercent;
  return `${formatSigned(delta)} pts`;
}

function conceptMap(items) {
  const map = new Map();
  for (const item of items) {
    if (!map.has(item.concept)) map.set(item.concept, item.value);
  }
  return map;
}

function valueOf(map, concepts) {
  for (const concept of concepts) {
    if (!map.has(concept)) continue;
    const number = Number(map.get(concept));
    if (Number.isFinite(number)) return number;
  }
  return null;
}

function sumNumbers(values) {
  const usable = values.filter((value) => Number.isFinite(value));
  if (!usable.length) return null;
  return usable.reduce((sum, value) => sum + value, 0);
}

// Yahoo Finance profile + analyst consensus. Yahoo requires a cookie and crumb for
// quoteSummary; the session is cached for ~50 minutes and results for 30.
let yahooSession = null;
const yahooProfileCache = new Map();

async function getYahooSession() {
  if (yahooSession && Date.now() - yahooSession.at < 50 * 60 * 1000) return yahooSession;
  const seed = await fetch("https://fc.yahoo.com", { headers: { "User-Agent": BROWSER_UA }, redirect: "manual" });
  const cookies = (seed.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
  const crumb = await (await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", { headers: { "User-Agent": BROWSER_UA, Cookie: cookies } })).text();
  if (!cookies || !crumb || /[<{ ]/.test(crumb)) throw new Error("yahoo session unavailable");
  yahooSession = { cookies, crumb, at: Date.now() };
  return yahooSession;
}

async function fetchYahooProfile(ticker) {
  const cached = yahooProfileCache.get(ticker);
  if (cached && Date.now() - cached.at < 30 * 60 * 1000) return cached.value;
  let value = { ok: false };
  try {
    const session = await getYahooSession();
    const symbol = encodeURIComponent(String(ticker).replace(/\./g, "-"));
    const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${symbol}?modules=assetProfile,financialData,upgradeDowngradeHistory,calendarEvents&crumb=${encodeURIComponent(session.crumb)}`;
    const response = await fetch(url, { headers: { "User-Agent": BROWSER_UA, Cookie: session.cookies } });
    if (response.status === 401 || response.status === 403) yahooSession = null;
    const result = (await response.json())?.quoteSummary?.result?.[0];
    if (result) {
      const raw = (field) => (typeof field?.raw === "number" ? field.raw : null);
      const fd = result.financialData || {};
      value = {
        ok: true,
        description: result.assetProfile?.longBusinessSummary || null,
        industry: result.assetProfile?.industry || null,
        sector: result.assetProfile?.sector || null,
        // next / latest dividend dates (Yahoo's calendar)
        calendar: {
          exDate: raw(result.calendarEvents?.exDividendDate) ? new Date(raw(result.calendarEvents.exDividendDate) * 1000).toISOString().slice(0, 10) : null,
          payDate: raw(result.calendarEvents?.dividendDate) ? new Date(raw(result.calendarEvents.dividendDate) * 1000).toISOString().slice(0, 10) : null,
        },
        // statement figures used only to fill gaps the SEC data leaves (see fillFromYahoo)
        fundamentals: {
          ebitda: raw(fd.ebitda),
          grossProfit: raw(fd.grossProfits),
          fcf: raw(fd.freeCashflow),
          ocf: raw(fd.operatingCashflow),
          totalDebt: raw(fd.totalDebt),
        },
        // individual firms' rating changes and price targets (who said what, and when)
        firmActions: normalizeFirmActions(result.upgradeDowngradeHistory?.history),
        analyst: raw(fd.targetMeanPrice)
          ? { mean: raw(fd.targetMeanPrice), high: raw(fd.targetHighPrice), low: raw(fd.targetLowPrice), count: raw(fd.numberOfAnalystOpinions) }
          : null,
      };
    }
  } catch {
    value = { ok: false };
  }
  if (value.ok) yahooProfileCache.set(ticker, { at: Date.now(), value });
  return value;
}

// Short business description from Wikipedia (free, no key). Returns null when the
// company can't be matched confidently, so the Overview shows "Not available."
const descriptionCache = new Map();

async function fetchCompanyDescription(name) {
  if (!name) return null;
  if (descriptionCache.has(name)) return descriptionCache.get(name);
  const headers = { "User-Agent": "StockAnalyzer/1.0 (contact@example.com)", Accept: "application/json" };
  let result = null;
  try {
    const clean = String(name)
      .replace(/[.,]/g, " ")
      .replace(/\s+(inc|corp|corporation|co|ltd|plc|holdings|company)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(`${clean} company`)}&srlimit=4&format=json`;
    const search = await (await fetch(searchUrl, { headers })).json();
    const firstWord = clean.split(" ")[0].toLowerCase();
    const hit = (search?.query?.search || []).find((item) => item.title.toLowerCase().startsWith(firstWord));
    if (hit) {
      const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(hit.title.replace(/ /g, "_"))}`;
      const summary = await (await fetch(summaryUrl, { headers })).json();
      if (summary?.type === "standard" && summary.extract) result = firstSentences(summary.extract, 3, 420);
    }
  } catch {
    result = null;
  }
  descriptionCache.set(name, result);
  return result;
}

// First few sentences, without splitting on abbreviations such as "Inc." or "U.S.".
function firstSentences(text, count, maxChars) {
  const MARK = "․";
  const protectedText = text.replace(/\b(Inc|Corp|Co|Ltd|Jr|Sr|St|No|U\.S|U\.K)\./g, `$1${MARK}`);
  const sentences = protectedText.match(/[^.!?]+[.!?]+(\s|$)/g) || [protectedText];
  let out = "";
  for (const sentence of sentences.slice(0, count)) {
    const next = `${out}${sentence}`.trim();
    if (out && next.length > maxChars) break;
    out = `${next} `;
  }
  return out.trim().split(MARK).join(".");
}


async function fetchJson(url) {
  try {
    const response = await fetch(url, { headers: { "User-Agent": "StockAnalyzer/1.0" } });
    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      return { httpStatus: response.status, error: "invalid_json" };
    }
    return { httpStatus: response.status, data };
  } catch {
    return { httpStatus: 0, error: "network_error" };
  }
}

async function fetchText(url) {
  try {
    const response = await fetch(url, { headers: { "User-Agent": "StockAnalyzer/1.0 contact@example.com" } });
    if (!response.ok) return { ok: false, status: `http_${response.status}` };
    return { ok: true, status: "working", text: await response.text() };
  } catch {
    return { ok: false, status: "network_error" };
  }
}

async function loadEnv() {
  try {
    return parseEnvText(await readFile(path.join(__dirname, ".env"), "utf8"));
  } catch {
    return {};
  }
}

function publicProviderStatus(provider) {
  return { ok: provider.ok, status: provider.status };
}

function sanitizeTicker(value) {
  return String(value || "").trim().toUpperCase().replace(/[^A-Z.]/g, "").slice(0, 6);
}

function isRealKey(value, placeholder) {
  return Boolean(value && value !== placeholder);
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) && number !== 0 ? number : null;
}

function formatMoney(value) {
  const number = numberOrNull(value);
  return number === null ? "" : `$${number.toFixed(2)}`;
}

function formatNumber(value, decimals = 1) {
  const number = numberOrNull(value);
  return number === null ? "" : number.toFixed(decimals);
}

function formatMultiple(value) {
  const number = numberOrNull(value);
  return number === null ? "" : `${number.toFixed(1)}x`;
}

function formatPercent(value) {
  const number = numberOrNull(value);
  return number === null ? "" : `${number.toFixed(2)}%`;
}

function formatSignedPercent(value) {
  const number = numberOrNull(value);
  return number === null ? "" : `${formatSigned(number)}%`;
}

function formatSigned(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "N/A";
  return `${number >= 0 ? "+" : ""}${number.toFixed(2)}`;
}

function formatVolume(value, valueIsMillions = false) {
  const number = numberOrNull(value);
  if (number === null) return "";
  const shares = valueIsMillions ? number * 1_000_000 : number;
  if (shares >= 1_000_000_000) return `${(shares / 1_000_000_000).toFixed(2)}B`;
  if (shares >= 1_000_000) return `${(shares / 1_000_000).toFixed(1)}M`;
  if (shares >= 1_000) return `${(shares / 1_000).toFixed(1)}K`;
  return shares.toFixed(0);
}

function formatCount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? String(Math.round(number)) : "";
}

function sourceWithAsOf(source, date, label = "as of") {
  const prettyDate = formatSourceDate(date);
  return prettyDate ? `${source} (${label} ${prettyDate})` : source;
}

function formatSourceDate(value) {
  if (!value) return "";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-").map(Number);
    return new Date(year, month - 1, day).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function dateFromUnixSeconds(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  return new Date(seconds * 1000);
}

function latestUnixDate(values) {
  const latest = values.map(Number).filter(Number.isFinite).sort((a, b) => b - a)[0];
  return latest ? dateFromUnixSeconds(latest) : "";
}

function recommendationsLatestPeriod(recommendations = []) {
  return recommendations.find((item) => item?.period)?.period || "";
}

function mergeSourceSummary(summary = [], entry) {
  const rows = Array.isArray(summary) ? summary.filter((item) => item?.label !== entry.label) : [];
  return [...rows, entry];
}

function formatLargeNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number === 0) return "";
  const sign = number < 0 ? "-" : "";
  const absolute = Math.abs(number);
  if (absolute >= 1e12) return `${sign}$${(absolute / 1e12).toFixed(2)}T`;
  if (absolute >= 1e9) return `${sign}$${(absolute / 1e9).toFixed(1)}B`;
  if (absolute >= 1e6) return `${sign}$${(absolute / 1e6).toFixed(1)}M`;
  return `${sign}$${absolute.toLocaleString("en-US")}`;
}

function formatFinnhubMarketCap(value) {
  const number = numberOrNull(value);
  return number === null ? "" : formatLargeNumber(number * 1_000_000);
}

function percentChange(price, previousClose) {
  if (!price || !previousClose) return "";
  const change = ((price - previousClose) / previousClose) * 100;
  return `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`;
}

function dateOnly(date) {
  return date.toISOString().slice(0, 10);
}

async function serveStatic(request, response) {
  const url = new URL(request.url, `http://${request.headers.host}`);
  let requestPath = decodeURIComponent(url.pathname);
  if (requestPath === "/") requestPath = "/index.html";

  const target = path.normalize(path.join(__dirname, requestPath));
  if (!target.startsWith(__dirname)) {
    response.writeHead(403, { "Content-Type": "text/plain" });
    response.end("Forbidden");
    return;
  }

  try {
    const content = await readFile(target);
    response.writeHead(200, { "Content-Type": mimeTypes[path.extname(target)] || "application/octet-stream" });
    response.end(content);
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain" });
    response.end("Not found");
  }
}

export function createServer() {
  return http.createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);

    if (request.method === "OPTIONS") {
      writeCorsHeaders(response, 204);
      response.end();
      return;
    }

    if (url.pathname === "/api/analyze") {
      const result = await analyzeTicker(url.searchParams.get("ticker"), { sector: url.searchParams.get("sector") || undefined });
      writeCorsHeaders(response, result.status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(result));
      return;
    }

    if (url.pathname === "/api/history") {
      const result = await fetchPriceHistory(url.searchParams.get("ticker"), url.searchParams.get("range"));
      writeCorsHeaders(response, result.ok ? 200 : 502, { "Content-Type": "application/json" });
      response.end(JSON.stringify(result));
      return;
    }

    if (url.pathname === "/api/filing-url") {
      const result = await fetchAndParseFilingUrl(url.searchParams.get("url"));
      writeCorsHeaders(response, result.status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(result));
      return;
    }

    await serveStatic(request, response);
  });
}

async function fetchAndParseFilingUrl(rawUrl) {
  try {
    const filingUrl = new URL(rawUrl || "");
    if (!["http:", "https:"].includes(filingUrl.protocol)) {
      return { ok: false, status: 400, error: "Enter a valid http or https filing URL." };
    }

    const response = await fetch(filingUrl, {
      headers: {
        "User-Agent": "StockAnalyzer/1.0 contact@example.com",
      },
    });
    if (!response.ok) {
      return { ok: false, status: response.status, error: `Filing URL returned HTTP ${response.status}.` };
    }

    const text = await response.text();
    const filing = parseFilingText(filingUrl.pathname.split("/").pop() || "filing.html", text);
    return { ok: true, status: 200, filing };
  } catch (error) {
    return { ok: false, status: 400, error: error.message || "Could not fetch filing URL." };
  }
}

if (typeof process !== "undefined" && path.resolve(process.argv?.[1] || "") === fileURLToPath(import.meta.url)) {
  startServer();
}

function writeCorsHeaders(response, status, headers = {}) {
  response.writeHead(status, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    ...headers,
  });
}

function startServer(port = requestedPort) {
  const server = createServer();
  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error("Port 5173 is already in use. Stop the other Stock Analyzer/static server, then run START_STOCK_ANALYZER.bat again.");
      return;
    }
    throw error;
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`Individual Stock Analyzer running at http://127.0.0.1:${port}`);
    warmThirteenF(path.join(__dirname, "tmp"));
  });
}

// Fill statement figures the SEC data left empty from Yahoo's summary (EBITDA, gross profit,
// cash flows). Never overrides a figure we already have.
function fillFromYahoo(financials, yahoo, filled) {
  if (!yahoo) return financials;
  const out = { ...financials };
  const fill = (key, value) => {
    if (!Number.isFinite(out[key]) && Number.isFinite(value)) {
      out[key] = value;
      filled.add(key);
    }
  };
  fill("ebitda", yahoo.ebitda);
  fill("grossProfit", yahoo.grossProfit);
  fill("ocf", yahoo.ocf);
  fill("fcf", yahoo.fcf);
  if (!Number.isFinite(out.debt) && Number.isFinite(yahoo.totalDebt)) out.debt = yahoo.totalDebt;
  return out;
}

// Rows that simply do not exist for banks and insurers.
const NOT_APPLICABLE_FOR_FINANCIALS = new Set([
  "Current Assets", "Current Liabilities", "Working Capital", "Gross Profit", "Operating Income",
  "Capital Expenditures", "Free Cash Flow", "EV/EBITDA", "Free Cash Flow Yield", "Current Ratio",
  "Quick Ratio", "Working Capital Ratio", "Net Debt / EBITDA", "Interest Coverage", "ROIC",
  "Gross Margin", "EBITDA Margin", "Free Cash Flow Margin", "Return on Invested Capital",
  "Cash Conversion", "EBITDA Growth", "Free Cash Flow Growth", "Free Cash Flow Payout Ratio",
  "Asset Turnover", "Total Debt", "Net Debt", "Debt-to-Assets", "Operating Cash Flow", "Earnings Quality",
]);

// Utilities and energy companies don't report a cost of goods sold, so there is no gross profit.
const NOT_APPLICABLE_BY_SECTOR = {
  Utilities: new Set(["Gross Profit", "Gross Margin"]),
  Energy: new Set(["Gross Profit", "Gross Margin"]),
};

// Mark rows that cannot apply ("Not applicable" instead of N/A) and measure how complete the
// data really is: filled rows out of the rows that make sense for this company.
function finalizeGaps(analysis) {
  const tabs = analysis.tabs || {};
  const bank = BALANCE_SHEET_BUSINESS.has(analysis.scoringProfile?.financialKind);
  const sectorNa = NOT_APPLICABLE_BY_SECTOR[analysis.scoringProfile?.sector] || new Set();
  const noDividend = (tabs.income || []).some((row) => row.metric === "Dividend Safety Signal" && /No dividend/i.test(String(row.value)));
  let applicable = 0;
  let filled = 0;
  for (const [tab, rows] of Object.entries(tabs)) {
    if (!Array.isArray(rows) || ["headlines", "analystTargets"].includes(tab)) continue;
    for (const row of rows) {
      const empty = row.value === "N/A" || row.value === "" || row.value == null;
      const dividendRow = (tab === "income" && row.metric !== "Dividend Safety Signal") || (tab === "growth" && row.metric === "Dividend Growth");
      const sectorRow = sectorNa.has(row.metric);
      if (empty && ((bank && NOT_APPLICABLE_FOR_FINANCIALS.has(row.metric)) || sectorRow || (noDividend && dividendRow))) {
        row.value = "Not applicable";
        row.flag = "neutral";
        row.flagReason = noDividend && dividendRow
          ? "The company pays no dividend."
          : bank
            ? "Banks and insurers don't report this figure; it doesn't apply to their business."
            : "This kind of company doesn't report a cost of goods sold, so there is no gross profit.";
        row.notApplicable = true;
        continue;
      }
      applicable += 1;
      if (!empty) filled += 1;
    }
  }
  if (!applicable) return;
  const confidence = analysis.dataConfidence;
  confidence.requiredCompleteness = Math.round((filled / applicable) * 100);
  confidence.missingOptional = `${applicable - filled} of ${applicable} applicable figures unavailable`;
  confidence.overall = Math.round(
    confidence.requiredCompleteness * 0.4 + confidence.sourceReliability * 0.25 + confidence.freshness * 0.2 + confidence.crossSourceAgreement * 0.15
  );
}
