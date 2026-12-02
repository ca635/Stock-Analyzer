// Colour-codes the balance-sheet rows on the Fundamentals tab.
//
// A raw dollar amount (Total Assets $108B, Cash $13.5B) is neither good nor bad on its own, so
// each row is judged against what it should be compared with: debt against equity and EBITDA,
// cash against debt, current assets against current liabilities, and so on. The same
// sector-adjusted bands the ratio rows use are reused where they exist, so a row's colour
// can never disagree with its ratio. Total Assets only measures size and stays neutral.

import { flagDetail, parseMetricNumber } from "./flags.js";
import { BALANCE_SHEET_BUSINESS } from "./financialKind.js";

const NO_DATA = new Set(["N/A", "", "Not applicable"]);
const isNum = Number.isFinite;

function findRow(tabs, section, metric) {
  return (tabs?.[section] || []).find((row) => row.metric === metric);
}

function numberOf(row) {
  if (!row || row.value == null || NO_DATA.has(String(row.value).trim())) return NaN;
  return parseMetricNumber(row.value);
}

function money(n) {
  const sign = n < 0 ? "-" : "";
  const a = Math.abs(n);
  if (a >= 1e12) return `${sign}$${(a / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(1)}M`;
  return `${sign}$${Math.round(a).toLocaleString("en-US")}`;
}

const pct = (n) => `${Math.round(n)}%`;

// Total liabilities as a share of total assets: [green up to, yellow up to] in percent.
const LIABILITY_LIMITS = {
  default: [50, 70],
  Utilities: [65, 80],
  "Real Estate": [60, 75],
  "Communication Services": [60, 75],
  Financials: [90, 94],
};

// Shareholders' equity as a share of total assets: [green from, yellow from] in percent.
const EQUITY_LIMITS = {
  default: [30, 15],
  Utilities: [25, 12],
  "Communication Services": [25, 12],
  Financials: [9, 6],
};

// Sectors where negative working capital is normal (customers pay before suppliers do).
const NEGATIVE_WORKING_CAPITAL_OK = new Set(["Consumer Staples", "Consumer Discretionary", "Information Technology", "Communication Services"]);

export function applyBalanceSheetFlags(analysis) {
  applyCompanionFlags(analysis);
  const tabs = analysis?.tabs;
  if (!tabs?.fundamentals) return;
  const profile = analysis.scoringProfile || {};
  const sector = profile.sector;
  const bands = profile.bands || {};
  const phrase = profile.peerBased ? `its ${profile.peerCount}-company peer group` : undefined;
  const kind = profile.financialKind;
  const bank = BALANCE_SHEET_BUSINESS.has(kind);

  const fund = (metric) => findRow(tabs, "fundamentals", metric);
  const cash = numberOf(fund("Cash and Cash Equivalents"));
  const debt = numberOf(fund("Total Debt"));
  const netDebt = numberOf(fund("Net Debt"));
  const assets = numberOf(fund("Total Assets"));
  const liabilities = numberOf(fund("Total Liabilities"));
  const equity = numberOf(fund("Shareholders' Equity"));
  const currentAssets = numberOf(fund("Current Assets"));
  const currentLiabilities = numberOf(fund("Current Liabilities"));
  const workingCapital = numberOf(fund("Working Capital"));

  const set = (metric, flag, reason) => {
    const row = fund(metric);
    if (!row || NO_DATA.has(String(row.value).trim())) return;
    row.flag = flag;
    row.flagReason = reason;
  };

  // Cash vs total debt (not meaningful for banks, whose "debt" is their funding).
  if (!bank && isNum(cash) && isNum(debt) && debt > 0) {
    const cover = cash / debt;
    const flag = cover >= 1 ? "green" : cover >= 0.25 ? "yellow" : "red";
    set("Cash and Cash Equivalents", flag, `Cash ${money(cash)} covers ${pct(cover * 100)} of total debt (${money(debt)}). Green: covers all of it; yellow: at least a quarter; red: less than a quarter.`);
  }

  // Total debt vs equity, using the same sector band as the Debt-to-Equity row.
  if (!bank && isNum(debt) && debt > 0) {
    if (isNum(equity) && equity <= 0) {
      set("Total Debt", "red", `Total debt ${money(debt)} against zero or negative shareholders' equity.`);
    } else {
      const ratioRow = numberOf(findRow(tabs, "ratios", "Debt-to-Equity"));
      const de = isNum(ratioRow) ? ratioRow : isNum(equity) && equity > 0 ? debt / equity : NaN;
      if (isNum(de)) {
        const detail = flagDetail("Debt-to-Equity", `${de.toFixed(2)}x`, bands, sector, phrase);
        set("Total Debt", detail.flag, `Total debt ${money(debt)} is ${de.toFixed(2)}× shareholders' equity. ${detail.reason}`);
      }
    }
  }

  // Net debt: net cash is the best case; otherwise judge it against yearly operating profit.
  if (!bank && isNum(netDebt)) {
    if (netDebt <= 0) {
      set("Net Debt", "green", `Net cash: the company holds ${money(Math.abs(netDebt))} more cash than debt.`);
    } else {
      const ratioRow = findRow(tabs, "ratios", "Net Debt / EBITDA");
      const ratio = numberOf(ratioRow);
      if (isNum(ratio)) {
        const detail = flagDetail("Net Debt / EBITDA", ratioRow.value, bands, sector, phrase);
        set("Net Debt", detail.flag, `Net debt ${money(netDebt)} is ${ratioRow.value} yearly operating profit (EBITDA). ${detail.reason}`);
      }
    }
  }

  // Total liabilities as a share of assets.
  if (isNum(liabilities) && isNum(assets) && assets > 0) {
    const share = (liabilities / assets) * 100;
    const [green, yellow] = (kind === "capitalMarkets" ? [93, 96] : LIABILITY_LIMITS[sector]) || LIABILITY_LIMITS.default;
    const flag = share <= green ? "green" : share <= yellow ? "yellow" : "red";
    set("Total Liabilities", flag, `Liabilities are ${pct(share)} of total assets (${money(liabilities)} of ${money(assets)}). For ${sector || "most"} companies, green is up to ${green}% and red is above ${yellow}%.`);
  }

  // Shareholders' equity as a share of assets: the cushion that absorbs losses.
  if (isNum(equity) && isNum(assets) && assets > 0) {
    const share = (equity / assets) * 100;
    const [green, yellow] = (kind === "capitalMarkets" ? [6, 4] : EQUITY_LIMITS[sector]) || EQUITY_LIMITS.default;
    const flag = equity <= 0 ? "red" : share >= green ? "green" : share >= yellow ? "yellow" : "red";
    set("Shareholders' Equity", flag, equity <= 0
      ? `Shareholders' equity is ${money(equity)}: liabilities exceed assets.`
      : `Equity is ${pct(share)} of total assets (${money(equity)} of ${money(assets)}). For ${sector || "most"} companies, green is ${green}% or more and red is below ${yellow}%.`);
  }

  // Current assets vs current liabilities (the current ratio, with the sector's own bands).
  if (!bank && isNum(currentAssets) && isNum(currentLiabilities) && currentLiabilities > 0) {
    const ratio = currentAssets / currentLiabilities;
    const detail = flagDetail("Current Ratio", `${ratio.toFixed(2)}x`, bands, sector, phrase);
    const why = `Current assets ${money(currentAssets)} vs current liabilities ${money(currentLiabilities)} (current ratio ${ratio.toFixed(2)}×). ${detail.reason}`;
    set("Current Assets", detail.flag, why);
    set("Current Liabilities", detail.flag, why);
  }

  // Working capital: the cushion left after paying short-term bills.
  if (!bank && isNum(workingCapital)) {
    let flag;
    let reason;
    if (workingCapital < 0) {
      const normal = NEGATIVE_WORKING_CAPITAL_OK.has(sector);
      flag = normal ? "yellow" : "red";
      reason = normal
        ? `Negative working capital (${money(workingCapital)}) is common in ${sector}, where customers pay before suppliers do.`
        : `Negative working capital (${money(workingCapital)}): short-term bills exceed short-term assets.`;
    } else if (isNum(currentLiabilities) && currentLiabilities > 0) {
      const cushion = workingCapital / currentLiabilities;
      flag = cushion >= 0.25 ? "green" : "yellow";
      reason = `Working capital ${money(workingCapital)} is ${pct(cushion * 100)} of current liabilities. Green: at least 25%.`;
    } else {
      flag = "green";
      reason = `Positive working capital (${money(workingCapital)}).`;
    }
    set("Working Capital", flag, reason);
  }
}

// ---------------------------------------------------------------------------------------
// Rows that are an amount (Revenue, Net Income, 52-Week High ...) take the colour of the ratio
// that measures how good that amount is, so the colour always agrees with the ratio's own row.
// ---------------------------------------------------------------------------------------
const COMPANIONS = [
  ["fundamentals", "Revenue", "growth", "Revenue Growth YoY"],
  ["fundamentals", "Gross Profit", "profitability", "Gross Margin"],
  ["fundamentals", "Operating Income", "profitability", "Operating Margin"],
  ["fundamentals", "Net Income", "profitability", "Net Profit Margin"],
  ["fundamentals", "EPS", "growth", "EPS Growth YoY"],
  ["fundamentals", "Operating Cash Flow", "profitability", "Earnings Quality"],
  ["fundamentals", "Free Cash Flow", "profitability", "Free Cash Flow Margin"],
  ["fundamentals", "Total Assets", "profitability", "Return on Assets"],
  ["income", "Annual Dividend Per Share", "income", "Dividend Yield"],
  ["priceMetrics", "52-Week High", "priceMetrics", "Distance from 52-Week High"],
  ["priceMetrics", "52-Week Low", "priceMetrics", "Distance from 52-Week Low"],
  ["priceMetrics", "Current Price", "priceMetrics", "Price vs 200-Day Moving Average"],
  ["priceMetrics", "50-Day Moving Average", "priceMetrics", "Price vs 50-Day Moving Average"],
  ["priceMetrics", "200-Day Moving Average", "priceMetrics", "Price vs 200-Day Moving Average"],
];

// Asset turnover (sales per dollar of assets): [green from, yellow from]. Asset-heavy sectors turn slowly.
const TURNOVER_LIMITS = {
  default: [0.6, 0.3],
  Utilities: [0.3, 0.15],
  "Real Estate": [0.15, 0.08],
  Financials: [0.08, 0.04],
  Energy: [0.5, 0.25],
};

export function applyCompanionFlags(analysis) {
  const tabs = analysis?.tabs;
  if (!tabs) return;
  const sector = analysis.scoringProfile?.sector;

  for (const [section, metric, srcSection, srcMetric] of COMPANIONS) {
    const target = findRow(tabs, section, metric);
    const source = findRow(tabs, srcSection, srcMetric);
    if (!target || !source || NO_DATA.has(String(target.value).trim())) continue;
    if (!source.flag || source.flag === "neutral" || NO_DATA.has(String(source.value).trim())) continue;
    target.flag = source.flag;
    target.flagReason = `${metric} ${target.value} is rated by its ${srcMetric} (${source.value}). ${source.flagReason}`;
  }

  // Free cash flow below zero is always a warning, even when no margin could be computed.
  const fcf = findRow(tabs, "fundamentals", "Free Cash Flow");
  if (fcf && numberOf(fcf) < 0) {
    fcf.flag = "red";
    fcf.flagReason = `Free cash flow is negative (${fcf.value}): the business spent more than it generated.`;
  }

  // Capital spending relative to the cash the business generates.
  const capex = findRow(tabs, "fundamentals", "Capital Expenditures");
  const ocf = numberOf(findRow(tabs, "fundamentals", "Operating Cash Flow"));
  const capexNum = Math.abs(numberOf(capex));
  if (capex && isNum(capexNum) && isNum(ocf)) {
    if (ocf <= 0) {
      capex.flag = "red";
      capex.flagReason = `Capital spending ${capex.value} while operating cash flow is not positive.`;
    } else {
      const share = (capexNum / ocf) * 100;
      capex.flag = share <= 50 ? "green" : share <= 80 ? "yellow" : "red";
      capex.flagReason = `Capital spending ${capex.value} is ${pct(share)} of operating cash flow (${money(ocf)}). Green: up to 50%, leaving plenty of cash over; red: above 80%.`;
    }
  }

  // Asset turnover, judged against what is normal for the sector.
  const turnoverRow = findRow(tabs, "ratios", "Asset Turnover");
  const turnover = numberOf(turnoverRow);
  if (turnoverRow && isNum(turnover)) {
    const [green, yellow] = TURNOVER_LIMITS[sector] || TURNOVER_LIMITS.default;
    turnoverRow.flag = turnover >= green ? "green" : turnover >= yellow ? "yellow" : "red";
    turnoverRow.flagReason = `Asset turnover ${turnoverRow.value}: each dollar of assets produces ${turnover.toFixed(2)} of sales. For ${sector || "most"} companies, green is ${green}× or more and red is below ${yellow}× (higher is better).`;
  }

  // Beta: sensitivity to the market.
  const betaRow = findRow(tabs, "priceMetrics", "Beta");
  const beta = numberOf(betaRow);
  if (betaRow && isNum(beta)) {
    betaRow.flag = beta <= 1 ? "green" : beta <= 1.3 ? "yellow" : "red";
    betaRow.flagReason = `Beta ${betaRow.value}: ${beta <= 1 ? "moves less than the market, so calmer than average" : beta <= 1.3 ? "moves somewhat more than the market" : "moves much more than the market, so a bumpier ride"} (1.0 = moves with the market; green up to 1.0, red above 1.3).`;
  }

  // Average daily volume: can the stock be traded easily?
  const volRow = findRow(tabs, "priceMetrics", "Average Volume");
  const volume = numberOf(volRow);
  if (volRow && isNum(volume)) {
    volRow.flag = volume >= 1e6 ? "green" : volume >= 2e5 ? "yellow" : "red";
    volRow.flagReason = `Average volume ${volRow.value} shares a day: ${volume >= 1e6 ? "very liquid, easy to trade" : volume >= 2e5 ? "reasonably liquid" : "thinly traded, so prices can jump and trades are harder"} (green from 1M, red below 200K).`;
  }
}
