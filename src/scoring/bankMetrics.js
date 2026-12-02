// Bank-specific measures, added to the data tabs for Financials-sector companies that report them.
//
// Banks are judged on different things than other companies: how efficiently they run, how much
// they earn on their balance sheet, how safe their loans are and how thick their capital cushion
// is. The figures come from the same SEC statements as everything else (so they only appear when
// the bank reports them) and use the same colour/score machinery, so they feed the category
// scores like any other row.

import { flagDetail, parseMetricNumber } from "./flags.js";

const isNum = Number.isFinite;
const pct = (n, digits = 1) => `${n.toFixed(digits)}%`;

export function addBankMetrics(analysis, fin, metrics = {}) {
  const profile = analysis?.scoringProfile;
  if (profile?.sector !== "Financials" || !fin || !analysis.tabs) return;
  // Insurers, asset managers and exchanges have no loan book; investment banks get broker-dealer yardsticks.
  const kind = profile.financialKind;
  if (["insurance", "assetManager", "exchange"].includes(kind)) return;
  const broker = kind === "capitalMarkets";
  // Payment networks (Visa, Mastercard) are asset-light and carry no loans; only card lenders and the like
  // that actually report interest income and loans get the bank rows.
  if (["payments", "other"].includes(kind) && !(Number.isFinite(fin.netInterestIncome) && Number.isFinite(fin.loansGross))) return;
  const phrase = profile.peerBased ? `its ${profile.peerCount}-company peer group` : undefined;
  const sourceSec = "SEC Company Facts (calculated)";

  const add = (tab, row) => {
    const detail = flagDetail(row.metric, row.value, profile.bands || {}, profile.sector, phrase);
    const full = { formula: "", notes: row.what, source: sourceSec, ...row, flag: detail.flag, flagReason: detail.reason };
    const rows = (analysis.tabs[tab] = analysis.tabs[tab] || []);
    const at = rows.findIndex((r) => r.metric === row.metric);
    if (at >= 0) rows[at] = full;
    else rows.push(full);
  };

  const nii = fin.netInterestIncome;
  const nonII = fin.nonInterestIncome;
  const nonIE = fin.nonInterestExpense;
  const loans = fin.loansGross;
  const assets = fin.assets;

  // Earning power -------------------------------------------------------------------------
  if (!broker && isNum(nii) && nii > 0 && isNum(assets) && assets > 0) {
    add("profitability", {
      metric: "Net Interest Margin (est.)",
      value: pct((nii / assets) * 100, 2),
      formula: "Net interest income / total assets",
      what: "What the bank keeps from lending: interest earned minus interest paid, as a share of its assets. Higher is better.",
      source: `${sourceSec}; uses total assets, so it reads a little lower than the margin banks quote`,
    });
  }
  if (isNum(nii) && isNum(nonII) && isNum(nonIE) && nii + nonII > 0) {
    add("profitability", {
      metric: broker ? "Efficiency Ratio (broker-dealer)" : "Efficiency Ratio",
      value: pct((nonIE / (nii + nonII)) * 100),
      formula: "Non-interest expense / (net interest income + non-interest income)",
      what: broker
        ? "How many cents the firm spends (mostly pay) to earn a dollar of revenue. Investment banks typically run in the 60s and 70s; lower is better."
        : "How many cents the bank spends to earn a dollar of revenue. Lower is better; the best banks run in the 50s.",
    });
  }

  // Loan quality and funding (investment banks are not lenders first, so these don't apply) ----
  if (!broker && isNum(fin.provision) && isNum(loans) && loans > 0) {
    add("fundamentals", {
      metric: "Cost of Risk",
      value: pct((Math.abs(fin.provision) / loans) * 100, 2),
      formula: "Provision for loan losses / loans",
      what: "How much the bank set aside this year for loans that may go bad, as a share of its loans. Lower is better.",
    });
  }
  if (!broker && isNum(fin.allowance) && isNum(loans) && loans > 0) {
    add("fundamentals", {
      metric: "Allowance Coverage",
      value: pct((Math.abs(fin.allowance) / loans) * 100, 2),
      formula: "Allowance for credit losses / loans",
      what: "The cushion already reserved against loan losses. Higher means the bank has set more aside.",
    });
  }
  if (!broker && isNum(fin.nonaccrual) && isNum(loans) && loans > 0) {
    add("fundamentals", {
      metric: "Nonperforming Loans",
      value: pct((fin.nonaccrual / loans) * 100, 2),
      formula: "Loans no longer earning interest / loans",
      what: "The share of loans where borrowers have stopped paying. Lower is better.",
    });
  }
  if (!broker && isNum(fin.deposits) && fin.deposits > 0 && isNum(loans) && loans > 0) {
    add("fundamentals", {
      metric: "Loan-to-Deposit Ratio",
      value: pct((loans / fin.deposits) * 100, 0),
      formula: "Loans / deposits",
      what: "How much of customers' deposits are lent out. Above 100% means the bank relies on borrowed money to fund its loans.",
    });
  }
  if (isNum(fin.equity) && isNum(assets) && assets > 0) {
    const tangible = fin.equity - (isNum(fin.goodwill) ? fin.goodwill : 0) - (isNum(fin.intangibles) ? fin.intangibles : 0);
    add("fundamentals", {
      metric: broker ? "Tangible Equity / Assets (broker-dealer)" : "Tangible Equity / Assets",
      value: pct((tangible / assets) * 100),
      formula: "(Equity - goodwill - intangibles) / total assets",
      what: "The real capital cushion: shareholders' money that isn't tied up in goodwill, as a share of assets. Higher is safer.",
    });
  }

  // Price vs tangible book ---------------------------------------------------------------
  const price = parseMetricNumber(analysis.snapshot?.currentPrice);
  const tbvps = Number(metrics.tangibleBookValuePerShareQuarterly ?? metrics.tangibleBookValuePerShareAnnual);
  if (isNum(price) && isNum(tbvps) && tbvps > 0) {
    add("ratios", {
      metric: "Price-to-Tangible-Book",
      value: `${(price / tbvps).toFixed(2)}x`,
      formula: "Price / tangible book value per share",
      what: "What you pay for each dollar of the bank's tangible net worth. The standard bank valuation yardstick.",
      source: "Finnhub (tangible book value per share)",
    });
  }
}
