import { getStockAnalysis } from "./data/dataRouter.js";
import { renderDashboard } from "./components/dashboard/renderDashboard.js";
import { renderSkeleton } from "./components/common/skeleton.js";
import { applyFilingToAnalysis, parseFilingFile } from "./data/filingParser.js";
import { escapeHtml } from "./utils/format.js";

const app = document.querySelector("#app");

const state = {
  ticker: "",
  error: "",
  loading: false,
  analysis: null,
  filingFile: null,
  sectorOverride: "",
};

function renderLanding() {
  app.innerHTML = `
    <section class="landing-shell">
      <div class="landing-panel">
        <div class="brand-row">
          <span class="brand-mark">ISA</span>
          <span class="eyebrow">Research support dashboard</span>
        </div>
        <h1>Individual Stock Analyzer</h1>
        <p class="subtitle">Analyze public company data, market sentiment, valuation, fundamentals, profitability, growth, dividends, and data confidence.</p>
        <form class="ticker-form" id="tickerForm">
          <label for="tickerInput">Ticker</label>
          <div class="input-row">
            <input id="tickerInput" name="ticker" autocomplete="off" placeholder="Enter ticker, e.g. AAPL" value="${state.ticker}" />
            <button type="submit">Analyze Stock</button>
          </div>
          <div class="landing-filing">
            <label class="file-button" for="initialFilingUpload">Manual Filing Fallback</label>
            <input id="initialFilingUpload" class="file-input" type="file" accept=".html,.htm,.txt,.xml,.xhtml" />
            <span class="selected-file">${state.filingFile ? escapeHtml(state.filingFile.name) : "Automatic EDGAR filing will load from the ticker. Use this only if needed."}</span>
          </div>
          ${state.error ? `<p class="form-error">${state.error}</p>` : ""}
          <p class="source-note">Uses available public/free market data sources and automatically checks EDGAR for the latest 10-Q or 10-K (20-F and 6-K for foreign companies and ADRs).</p>
        </form>
      </div>
    </section>
  `;

  const input = document.querySelector("#tickerInput");
  input.addEventListener("input", (event) => {
    const value = event.target.value.toUpperCase().replace(/[^A-Z.]/g, "");
    state.ticker = value;
    input.value = value;
    state.error = "";
  });

  document.querySelector("#tickerForm").addEventListener("submit", handleSubmit);
  document.querySelector("#initialFilingUpload").addEventListener("change", (event) => {
    const [file] = event.target.files || [];
    state.filingFile = file || null;
    state.error = "";
    renderLanding();
  });
}

async function handleSubmit(event) {
  event.preventDefault();
  const ticker = state.ticker.trim().toUpperCase();

  if (!ticker) {
    state.error = "Enter a ticker to continue.";
    renderLanding();
    return;
  }

  if (!/^[A-Z.]{1,6}$/.test(ticker)) {
    state.error = "Use a valid ticker format, such as AAPL or BRK.B.";
    renderLanding();
    return;
  }

  state.sectorOverride = ""; // a new ticker always starts with automatic sector detection
  state.loading = true;
  app.innerHTML = renderSkeleton(ticker);

  window.setTimeout(async () => {
    state.analysis = await getStockAnalysis(ticker);
    if (state.filingFile) {
      state.analysis = await applyInitialFiling(state.analysis, state.filingFile);
    }
    state.loading = false;
    renderDashboard(app, state.analysis, resetApp, changeSector);
  }, 650);
}

// Re-score the current company as a different sector ("" = back to automatic).
async function changeSector(sector) {
  const ticker = state.analysis?.snapshot?.ticker;
  if (!ticker) return;
  state.sectorOverride = sector || "";
  state.loading = true;
  app.innerHTML = renderSkeleton(ticker);

  state.analysis = await getStockAnalysis(ticker, { sector: state.sectorOverride });
  if (state.filingFile) {
    state.analysis = await applyInitialFiling(state.analysis, state.filingFile);
  }
  state.loading = false;
  renderDashboard(app, state.analysis, resetApp, changeSector);
  document.querySelector("#sectorSelect")?.scrollIntoView({ block: "center" });
}

async function applyInitialFiling(analysis, file) {
  try {
    const filing = await parseFilingFile(file);
    return applyFilingToAnalysis(analysis, filing);
  } catch (error) {
    return {
      ...analysis,
      filingUpload: {
        fileName: file.name,
        status: "error",
        error: error.message,
      },
    };
  }
}

function resetApp() {
  state.ticker = "";
  state.error = "";
  state.analysis = null;
  state.filingFile = null;
  renderLanding();
}

renderLanding();
