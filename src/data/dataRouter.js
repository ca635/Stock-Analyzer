import { createLiveStockShell } from "./liveStockShell.js";
import { calculateScores } from "../scoring/scoringEngine.js";

export async function getStockAnalysis(ticker, { sector } = {}) {
  const live = await fetchLiveAnalysis(ticker, sector);
  if (live?.analysis) return live.analysis;

  const stock = createLiveStockShell(ticker);
  const analysis = calculateScores(stock);
  return {
    ...analysis,
    apiStatus: live?.apiStatus || {
      alphaVantage: { ok: false, status: "backend_unavailable" },
      finnhub: { ok: false, status: "backend_unavailable" },
    },
    backendUnavailable: true,
  };
}

async function fetchLiveAnalysis(ticker, sector) {
  if (!globalThis.location || globalThis.location.protocol === "file:") return null;

  const sectorParam = sector ? `&sector=${encodeURIComponent(sector)}` : "";
  const result = await tryFetchLiveAnalysis(`/api/analyze?ticker=${encodeURIComponent(ticker)}${sectorParam}`);
  if (result?.analysis) return result;

  return {
    apiStatus: {
      alphaVantage: { ok: false, status: result?.status || "backend_unavailable" },
      finnhub: { ok: false, status: result?.status || "backend_unavailable" },
    },
  };
}

async function tryFetchLiveAnalysis(url) {
  try {
    const response = await fetch(url);
    if (!response.ok) {
      return {
        status: `backend_http_${response.status}`,
      };
    }
    const payload = await response.json();
    return payload.ok ? { analysis: payload.analysis } : null;
  } catch {
    return {
      status: "backend_unavailable",
    };
  }
}
