import { flagDetail } from "../scoring/flags.js";
import { applyBalanceSheetFlags } from "../scoring/balanceSheetFlags.js";

const conceptAliases = {
  cash: ["us-gaap:CashAndCashEquivalentsAtCarryingValue", "us-gaap:CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "ifrs-full:CashAndCashEquivalents"],
  assets: ["us-gaap:Assets", "ifrs-full:Assets"],
  liabilities: ["us-gaap:Liabilities", "ifrs-full:Liabilities"],
  currentAssets: ["us-gaap:AssetsCurrent", "ifrs-full:CurrentAssets"],
  currentLiabilities: ["us-gaap:LiabilitiesCurrent", "ifrs-full:CurrentLiabilities"],
  equity: ["us-gaap:StockholdersEquity", "us-gaap:StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest", "ifrs-full:Equity"],
  revenue: ["us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax", "us-gaap:Revenues", "us-gaap:SalesRevenueNet", "ifrs-full:Revenue", "ifrs-full:RevenueFromContractsWithCustomers"],
  grossProfit: ["us-gaap:GrossProfit", "ifrs-full:GrossProfit"],
  operatingIncome: ["us-gaap:OperatingIncomeLoss", "ifrs-full:ProfitLossFromOperatingActivities"],
  netIncome: ["us-gaap:NetIncomeLoss", "ifrs-full:ProfitLoss"],
  eps: ["us-gaap:EarningsPerShareDiluted", "us-gaap:EarningsPerShareBasic", "ifrs-full:DilutedEarningsLossPerShare", "ifrs-full:BasicEarningsLossPerShare"],
  ocf: ["us-gaap:NetCashProvidedByUsedInOperatingActivities", "ifrs-full:CashFlowsFromUsedInOperatingActivities"],
  capex: ["us-gaap:PaymentsToAcquirePropertyPlantAndEquipment", "ifrs-full:PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities"],
  dividendsPaid: ["us-gaap:PaymentsOfDividends", "ifrs-full:DividendsPaidClassifiedAsFinancingActivities"],
  shortTermDebt: ["us-gaap:ShortTermBorrowings", "us-gaap:CommercialPaper", "us-gaap:LongTermDebtCurrent"],
  longTermDebt: ["us-gaap:LongTermDebtNoncurrent", "us-gaap:LongTermDebt", "ifrs-full:NoncurrentBorrowings"],
};

export async function parseFilingFile(file) {
  const extension = file.name.split(".").pop()?.toLowerCase() || "";
  if (extension === "pdf") {
    throw new Error("PDF filings are not supported yet. Use the SEC HTML, TXT, XML, or XHTML filing download.");
  }

  return parseFilingText(file.name, await file.text());
}

// options.contextAware: pick each figure from the latest reporting period (needed for 20-F
// and other multi-year filings where the first number in the document is often an old year).
export function parseFilingText(fileName, text, options = {}) {
  if (looksLikeInlineViewerWithoutFacts(text)) {
    throw new Error("This looks like an SEC Inline Viewer page, not the source filing document. Download the actual filing HTML document, then upload that file.");
  }

  const facts = extractFacts(text, options);
  const values = buildValues(facts);

  return {
    fileName,
    factCount: facts.size,
    values,
    currency: detectCurrency(text),
  };
}

// The currency the filing reports in (most common ISO 4217 unit), e.g. "USD", "TWD", "EUR".
function detectCurrency(text) {
  const counts = new Map();
  for (const match of text.matchAll(/<(?:xbrli:)?measure>\s*iso4217:([A-Z]{3})\s*</gi)) {
    counts.set(match[1].toUpperCase(), (counts.get(match[1].toUpperCase()) || 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return top ? top[0] : null;
}

// Convert a filing's money amounts to USD at the given rate. Per-share figures are dropped:
// for an ADR the number of ordinary shares per ADS is not known, so they cannot be converted.
const MONEY_KEYS = ["cash", "assets", "liabilities", "debt", "netDebt", "equity", "currentAssets", "currentLiabilities", "workingCapital", "revenue", "grossProfit", "operatingIncome", "netIncome", "ocf", "capex", "fcf"];
export function convertFilingToUsd(filing, rate) {
  const values = { ...filing.values };
  for (const key of MONEY_KEYS) if (Number.isFinite(values[key])) values[key] *= rate;
  values.eps = null;
  return { ...filing, values, originalCurrency: filing.currency, currency: "USD", fxRate: rate };
}

export function applyFilingToAnalysis(analysis, filing, options = {}) {
  const values = filing.values;
  const next = structuredClone(analysis);
  const before = flattenCurrentValues(next);
  const source = options.source || "Uploaded filing";
  const displayName = options.displayName || filing.fileName;

  next.filingUpload = {
    fileName: displayName,
    factCount: filing.factCount,
    populatedCount: countPopulated(values),
    source,
  };

  const flagContext = {
    bands: next.scoringProfile?.bands || {},
    sector: next.scoringProfile?.sector,
    peerPhrase: next.scoringProfile?.peerBased ? `its ${next.scoringProfile.peerCount}-company peer group` : undefined,
    // Auto-loaded EDGAR filings only fill gaps the structured company-facts feed
    // left empty, so the tab stays on a consistent trailing-twelve-month basis.
    fillGapsOnly: Boolean(options.fillGapsOnly),
  };
  updateFundamentals(next, values, source, flagContext);
  updateRatios(next, values, source, flagContext);
  updateProfitability(next, values, source, flagContext);
  updateIncome(next, values, source, flagContext);
  improveConfidence(next, values);
  applyBalanceSheetFlags(next);
  const changedRows = changedValues(before, flattenCurrentValues(next));
  const status = filing.factCount === 0 || next.filingUpload.populatedCount === 0 ? "warning" : "success";

  return {
    ...next,
    sourceSummary: options.sourceSummary || next.sourceSummary,
    filingUpload: {
      ...next.filingUpload,
      status,
      changedRows,
      message:
        status === "success"
          ? `Loaded filing data and updated ${changedRows.length} dashboard values.`
          : "No usable financial statement values were found in this file.",
    },
  };
}

function extractFacts(text, options = {}) {
  const facts = new Map();
  if (options.contextAware) extractInlineFactsByPeriod(text, facts);
  else extractInlineFacts(text, facts);
  extractXmlFacts(text, facts);
  return facts;
}

// Inline-XBRL facts, ordered so the first value of each concept is the latest period
// (company-wide, no segment/axis breakdown, longest duration).
function extractInlineFactsByPeriod(text, facts) {
  const contexts = new Map();
  for (const match of text.matchAll(/<(?:xbrli:)?context\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:xbrli:)?context>/gi)) {
    const body = match[2];
    const start = body.match(/<(?:xbrli:)?startDate>\s*([\d-]+)/i)?.[1];
    const end = body.match(/<(?:xbrli:)?endDate>\s*([\d-]+)/i)?.[1] || body.match(/<(?:xbrli:)?instant>\s*([\d-]+)/i)?.[1] || "";
    const days = start && end ? Math.round((Date.parse(end) - Date.parse(start)) / 86400000) : 0;
    contexts.set(match[1], { end, days: Number.isFinite(days) ? days : 0, dim: /<xbrldi:(?:explicit|typed)Member/i.test(body) });
  }

  // unit id -> currency, so facts can be told apart by the money they are in
  const unitCurrency = new Map();
  for (const match of text.matchAll(/<(?:xbrli:)?unit\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>\s*<(?:xbrli:)?measure>\s*iso4217:([A-Z]{3})\s*<\/(?:xbrli:)?measure>\s*<\/(?:xbrli:)?unit>/gi)) {
    unitCurrency.set(match[1], match[2].toUpperCase());
  }
  const tally = new Map();
  for (const match of text.matchAll(/<(?:ix:)?nonfraction\b([^>]*)>/gi)) {
    const cur = unitCurrency.get(parseAttributes(match[1]).unitref);
    if (cur) tally.set(cur, (tally.get(cur) || 0) + 1);
  }
  const mainCurrency = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;

  const byConcept = new Map();
  let order = 0;
  const pattern = /<(?:ix:)?(?:nonfraction)\b([^>]*)>([\s\S]*?)<\/(?:ix:)?(?:nonfraction)>/gi;
  for (const match of text.matchAll(pattern)) {
    const attributes = parseAttributes(match[1]);
    if (!attributes.name) continue;
    const cur = unitCurrency.get(attributes.unitref);
    if (mainCurrency && cur && cur !== mainCurrency) continue; // e.g. USD convenience translation in a TWD report
    const value = parseFactNumber(match[2], attributes.scale, attributes.sign);
    if (value === null) continue;
    const concept = normalizeConcept(attributes.name);
    const ctx = contexts.get(attributes.contextref) || { end: "", days: 0, dim: false };
    if (!byConcept.has(concept)) byConcept.set(concept, []);
    byConcept.get(concept).push({ value, ...ctx, order: order++ });
  }

  for (const [concept, list] of byConcept) {
    const plain = list.filter((item) => !item.dim);
    const pool = plain.length ? plain : list;
    pool.sort((a, b) => String(b.end).localeCompare(String(a.end)) || b.days - a.days || a.order - b.order);
    // Same period and length: stray sub-totals can share the concept, the company-wide figure is the largest.
    const top = pool[0];
    const tied = pool.filter((item) => item.end === top.end && item.days === top.days);
    const biggest = tied.reduce((best, item) => (Math.abs(item.value) > Math.abs(best.value) ? item : best), top);
    facts.set(concept, [biggest.value, ...pool.filter((item) => item !== biggest).map((item) => item.value)]);
  }
}

function extractInlineFacts(text, facts) {
  const pattern = /<(?:ix:)?(?:nonfraction|nonnumeric)\b([^>]*)>([\s\S]*?)<\/(?:ix:)?(?:nonfraction|nonnumeric)>/gi;
  for (const match of text.matchAll(pattern)) {
    const attributes = parseAttributes(match[1]);
    if (!attributes.name) continue;
    addFact(facts, normalizeConcept(attributes.name), match[2], attributes.scale, attributes.sign);
  }
}

function extractXmlFacts(text, facts) {
  const aliases = Object.values(conceptAliases).flat();
  for (const concept of aliases) {
    const [, name] = concept.split(":");
    const patterns = [
      new RegExp(`<${escapeRegExp(concept)}\\b[^>]*>([\\s\\S]*?)<\\/${escapeRegExp(concept)}>`, "gi"),
      new RegExp(`<us-gaap:${escapeRegExp(name)}\\b[^>]*>([\\s\\S]*?)<\\/us-gaap:${escapeRegExp(name)}>`, "gi"),
      new RegExp(`<ifrs-full:${escapeRegExp(name)}\\b[^>]*>([\\s\\S]*?)<\\/ifrs-full:${escapeRegExp(name)}>`, "gi"),
    ];

    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        addFact(facts, concept, match[1], "0", "");
      }
    }
  }
}

function addFact(facts, concept, rawValue, scale = "0", sign = "") {
  const value = parseFactNumber(rawValue, scale, sign);
  if (value === null) return;
  if (!facts.has(concept)) facts.set(concept, []);
  facts.get(concept).push(value);
}

function parseFactNumber(rawValue, scale = "0", sign = "") {
  const cleaned = String(rawValue || "")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/,/g, "")
    .replace(/\$/g, "")
    .trim();

  if (!cleaned || !/^-?\(?\d/.test(cleaned)) return null;
  let number = Number(cleaned.replace(/[()]/g, ""));
  if (!Number.isFinite(number)) return null;
  if (cleaned.includes("(") && cleaned.includes(")")) number *= -1;
  if (sign === "-") number *= -1;

  const scaleNumber = Number(scale || 0);
  if (Number.isFinite(scaleNumber) && scaleNumber !== 0) {
    number *= Math.pow(10, scaleNumber);
  }

  return number;
}

function buildValues(facts) {
  const value = (key) => latestFact(facts, conceptAliases[key]);
  const cash = value("cash");
  const currentDebt = sumNumbers([value("shortTermDebt")]);
  const longTermDebt = value("longTermDebt");
  const totalDebt = sumNumbers([currentDebt, longTermDebt]);
  const currentAssets = value("currentAssets");
  const currentLiabilities = value("currentLiabilities");
  const ocf = value("ocf");
  const capex = value("capex");
  const fcf = ocf !== null && capex !== null ? ocf - Math.abs(capex) : null;
  const revenue = revenueValue(facts);
  const netIncome = value("netIncome");
  const dividendsPaidRaw = value("dividendsPaid");
  const dividendsPaid = dividendsPaidRaw === null ? null : Math.abs(dividendsPaidRaw);

  return {
    cash,
    assets: value("assets"),
    liabilities: value("liabilities"),
    debt: totalDebt,
    netDebt: totalDebt !== null && cash !== null ? totalDebt - cash : null,
    equity: value("equity"),
    currentAssets,
    currentLiabilities,
    workingCapital: currentAssets !== null && currentLiabilities !== null ? currentAssets - currentLiabilities : null,
    revenue,
    grossProfit: value("grossProfit"),
    operatingIncome: value("operatingIncome"),
    netIncome,
    eps: value("eps"),
    ocf,
    capex,
    fcf,
    debtAssets: totalDebt !== null && value("assets") ? (totalDebt / value("assets")) * 100 : null,
    fcfMargin: fcf !== null && revenue ? (fcf / revenue) * 100 : null,
    payout: dividendsPaid !== null && netIncome ? (dividendsPaid / netIncome) * 100 : null,
    fcfPayout: dividendsPaid !== null && fcf ? (dividendsPaid / fcf) * 100 : null,
  };
}

function updateFundamentals(analysis, values, source, flagContext) {
  const updates = {
    "Cash and Cash Equivalents": formatLargeNumber(values.cash),
    "Total Assets": formatLargeNumber(values.assets),
    "Total Liabilities": formatLargeNumber(values.liabilities),
    "Total Debt": formatLargeNumber(values.debt),
    "Net Debt": formatLargeNumber(values.netDebt),
    "Shareholders' Equity": formatLargeNumber(values.equity),
    "Current Assets": formatLargeNumber(values.currentAssets),
    "Current Liabilities": formatLargeNumber(values.currentLiabilities),
    "Working Capital": formatLargeNumber(values.workingCapital),
    Revenue: formatLargeNumber(values.revenue),
    "Gross Profit": formatLargeNumber(values.grossProfit),
    "Operating Income": formatLargeNumber(values.operatingIncome),
    "Net Income": formatLargeNumber(values.netIncome),
    EPS: formatMoney(values.eps),
    "Operating Cash Flow": formatLargeNumber(values.ocf),
    "Capital Expenditures": formatLargeNumber(values.capex),
    "Free Cash Flow": formatLargeNumber(values.fcf),
  };
  applyTableUpdates(analysis.tabs.fundamentals, updates, source, "Extracted from company filing", flagContext);
}

function updateRatios(analysis, values, source, flagContext) {
  const updates = {
    "Debt-to-Assets": formatPercent(values.debtAssets),
  };
  applyTableUpdates(analysis.tabs.ratios, updates, source, "Derived from company filing", flagContext);
}

function updateProfitability(analysis, values, source, flagContext) {
  const updates = {
    "Free Cash Flow Margin": formatPercent(values.fcfMargin),
  };
  applyTableUpdates(analysis.tabs.profitability, updates, source, "Derived from company filing", flagContext);
}

function updateIncome(analysis, values, source, flagContext) {
  const updates = {
    "Payout Ratio": formatPercent(values.payout),
    "Free Cash Flow Payout Ratio": formatPercent(values.fcfPayout),
  };
  applyTableUpdates(analysis.tabs.income, updates, source, "Derived from company filing", flagContext);
}

function applyTableUpdates(rows, updates, source, note, flagContext = {}) {
  for (const row of rows) {
    const value = updates[row.metric];
    if (!value) continue;
    if (flagContext.fillGapsOnly && row.value && row.value !== "N/A") continue;
    row.value = value;
    row.source = source;
    row.notes = row.notes ? note : row.notes;
    const detail = flagDetail(row.metric, value, flagContext.bands || {}, flagContext.sector, flagContext.peerPhrase);
    row.flag = detail.flag;
    row.flagReason = detail.reason;
  }
}

function flattenCurrentValues(analysis) {
  const values = {};
  for (const section of ["fundamentals", "ratios", "profitability", "income"]) {
    for (const row of analysis.tabs[section] || []) {
      values[`${section}:${row.metric}`] = row.value;
    }
  }
  return values;
}

function changedValues(before, after) {
  return Object.entries(after)
    .filter(([key, value]) => value && value !== "N/A" && before[key] !== value)
    .map(([key]) => key.split(":").slice(1).join(":"));
}

function looksLikeInlineViewerWithoutFacts(text) {
  const lower = text.slice(0, 250000).toLowerCase();
  const hasFacts = /<(?:ix:)?(?:nonfraction|nonnumeric)\b/i.test(text) || /<(?:us-gaap|ifrs-full):/i.test(text);
  return !hasFacts && (lower.includes("inline viewer") || lower.includes("ixviewer") || lower.includes("inline xbrl viewer"));
}

function improveConfidence(analysis, values) {
  const populated = countPopulated(values);
  if (!populated) return;
  analysis.dataConfidence.requiredCompleteness = Math.min(100, Math.max(analysis.dataConfidence.requiredCompleteness, 82));
  analysis.dataConfidence.sourceReliability = Math.min(100, Math.max(analysis.dataConfidence.sourceReliability, 90));
  analysis.dataConfidence.crossSourceAgreement = Math.min(100, Math.max(analysis.dataConfidence.crossSourceAgreement, 78));
  analysis.dataConfidence.missingRequired = "Uploaded filing supplied statement data";
  analysis.dataConfidence.missingOptional = analysis.dataConfidence.missingOptional === "Live API data unavailable" ? "Some optional market/technical fields" : analysis.dataConfidence.missingOptional;
  analysis.dataConfidence.overall = Math.round(
    analysis.dataConfidence.requiredCompleteness * 0.4 +
      analysis.dataConfidence.sourceReliability * 0.25 +
      analysis.dataConfidence.freshness * 0.2 +
      analysis.dataConfidence.crossSourceAgreement * 0.15
  );
}

// US tags keep their order of preference; IFRS filers sometimes tag a small note item with the
// plain Revenue concept while the income statement uses RevenueFromContractsWithCustomers, so for
// IFRS the largest company-wide figure is the real top line.
function revenueValue(facts) {
  const us = latestFact(facts, conceptAliases.revenue.filter((c) => c.startsWith("us-gaap:")));
  if (us !== null) return us;
  const ifrs = conceptAliases.revenue
    .filter((c) => c.startsWith("ifrs-full:"))
    .map((c) => facts.get(c)?.[0])
    .filter((v) => Number.isFinite(v));
  return ifrs.length ? ifrs.reduce((best, v) => (Math.abs(v) > Math.abs(best) ? v : best)) : null;
}

function latestFact(facts, aliases) {
  for (const alias of aliases) {
    const values = facts.get(alias);
    if (values?.length) return values[0];
  }
  return null;
}

function normalizeConcept(name) {
  return String(name).replace("_", ":");
}

function parseAttributes(rawAttributes) {
  const attributes = {};
  const pattern = /([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  for (const match of rawAttributes.matchAll(pattern)) {
    attributes[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return attributes;
}

function formatMoney(value) {
  return value === null || !Number.isFinite(value) ? "" : `$${value.toFixed(2)}`;
}

function formatPercent(value) {
  return value === null || !Number.isFinite(value) ? "" : `${value.toFixed(2)}%`;
}

function formatLargeNumber(value) {
  if (value === null || !Number.isFinite(value)) return "";
  const sign = value < 0 ? "-" : "";
  const absolute = Math.abs(value);
  if (absolute >= 1e12) return `${sign}$${(absolute / 1e12).toFixed(2)}T`;
  if (absolute >= 1e9) return `${sign}$${(absolute / 1e9).toFixed(1)}B`;
  if (absolute >= 1e6) return `${sign}$${(absolute / 1e6).toFixed(1)}M`;
  return `${sign}$${absolute.toLocaleString("en-US")}`;
}

function sumNumbers(values) {
  const usable = values.filter((value) => Number.isFinite(value));
  if (!usable.length) return null;
  return usable.reduce((sum, value) => sum + value, 0);
}

function countPopulated(values) {
  return Object.values(values).filter((value) => Number.isFinite(value)).length;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
