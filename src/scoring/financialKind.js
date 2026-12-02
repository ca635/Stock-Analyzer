// "Financials" holds very different businesses. Judging an investment bank on loan-book measures, or
// an asset manager on bank capital rules, gives nonsense, so Financials companies are split into
// kinds using the industry label (e.g. Yahoo's "Capital Markets", "Banks - Regional").

export function financialKind(sector, industry) {
  if (sector !== "Financials") return null;
  const text = String(industry || "").toLowerCase();
  if (/bank|savings|thrift|mortgage finance/.test(text)) return "bank";
  if (/capital markets|investment bank|brokerage|broker-dealer/.test(text)) return "capitalMarkets";
  if (/insurance|reinsurance/.test(text)) return "insurance";
  if (/asset management|investment management/.test(text)) return "assetManager";
  if (/credit services|payment|transaction/.test(text)) return "payments";
  if (/exchange|financial data/.test(text)) return "exchange";
  return "other";
}

// Kinds whose balance sheet is mostly loans, deposits, policies or trading positions: working capital,
// EBITDA, free cash flow and the like don't exist for them. Asset managers, exchanges and payment
// networks are ordinary companies and keep every general measure.
export const BALANCE_SHEET_BUSINESS = new Set(["bank", "capitalMarkets", "insurance"]);

export const KIND_LABEL = {
  bank: "banks",
  capitalMarkets: "capital markets",
  insurance: "insurers",
  assetManager: "asset managers",
  payments: "payments & credit",
  exchange: "exchanges & data",
};

// Key used for sector weights: "Financials:capitalMarkets" for a kind with its own defaults.
export function weightKeyFor(sector, kind) {
  return kind && kind !== "other" ? `${sector}:${kind}` : sector;
}
