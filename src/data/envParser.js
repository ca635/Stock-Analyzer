// Parses the project's .env. Two line styles are accepted so keys pasted in
// either form just work:
//   FINNHUB_API_KEY=abc123          (standard)
//   Finnhub: abc123                 (label: value)
// Labels are mapped to the environment names the app uses.

const LABEL_TO_NAME = {
  "alpha vantage": "ALPHA_VANTAGE_API_KEY",
  alphavantage: "ALPHA_VANTAGE_API_KEY",
  finnhub: "FINNHUB_API_KEY",
  "census data": "CENSUS_API_KEY",
  census: "CENSUS_API_KEY",
  bea: "BEA_API_KEY",
  eia: "EIA_API_KEY",
  bls: "BLS_API_KEY",
  fred: "FRED_API_KEY",
};

export function parseEnvText(text) {
  const values = {};
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;

    const eq = line.indexOf("=");
    const colon = line.indexOf(":");
    let key;
    let value;
    if (eq > 0 && (colon === -1 || eq < colon)) {
      key = line.slice(0, eq).trim();
      value = line.slice(eq + 1);
    } else if (colon > 0) {
      const label = line.slice(0, colon).trim().toLowerCase();
      key = LABEL_TO_NAME[label] || label.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "") + "_API_KEY";
      value = line.slice(colon + 1);
    } else {
      continue;
    }
    value = value.trim().replace(/^["']|["']$/g, "");
    if (key && value) values[key] = value;
  }
  return values;
}
