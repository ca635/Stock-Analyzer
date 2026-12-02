import { renderTable } from "../tables/renderTable.js";
import { escapeHtml } from "../../utils/format.js";
import { mountPriceChart, renderPriceChartShell } from "../dashboard/priceChart.js";
import { renderOverview, renderCategoryHeader, renderAnalystPanel } from "./renderOverview.js";
import { RISK_TOLERANCE, weightsForSector } from "../../scoring/sectorWeights.js";
import { getRiskTolerance, setRiskTolerance, clearWeightMap, defaultWeightMap } from "../../scoring/weights.js";

// Overview, then one tab per scored category.
const tabs = ["Overview", "Fundamentals", "Valuation", "Price Momentum", "Analyst & Sentiment", "Risk"];

export function renderTabs(analysis) {
  return `
    <section class="section">
      <div class="tab-list" role="tablist">
        ${tabs.map((tab, index) => `<button class="tab-button ${index === 0 ? "active" : ""}" data-tab="${index}" role="tab">${escapeHtml(tab)}</button>`).join("")}
      </div>
      <div class="tab-panel" id="tabPanel">${renderTabPanel(analysis, 0)}</div>
    </section>
  `;
}

function withLegend(html) {
  return `${renderFlagLegend()}${html}`;
}

function renderFlagLegend() {
  const items = [
    ["green", "Strong end of its range"],
    ["yellow", "Mid-range / mixed"],
    ["red", "Weak end of its range"],
    ["neutral", "Descriptive figure or no data — no rating"],
  ];
  return `
    <div class="flag-legend">
      ${items.map(([tone, label]) => `<span><span class="flag ${tone}"></span>${label}</span>`).join("")}
      <span class="flag-legend-note">Ranges are sector-adjusted where a scoring band applies.</span>
    </div>
  `;
}

let weightsListener = null;

export function bindTabs(analysis) {
  const buttons = [...document.querySelectorAll(".tab-button")];
  const panel = document.querySelector("#tabPanel");
  let activeIndex = 0;

  const show = (index) => {
    buttons.forEach((item) => item.classList.toggle("active", Number(item.dataset.tab) === index));
    activeIndex = index;
    panel.innerHTML = renderTabPanel(analysis, index);
    if (tabs[index] === "Price Momentum") mountPriceChart(panel, analysis.snapshot?.ticker);
    if (tabs[index] === "Risk") bindTolerance(panel, analysis);
  };

  // Scores and weights are linked: when a weight changes, refresh what shows them.
  if (weightsListener) document.removeEventListener("isa:weights-changed", weightsListener);
  weightsListener = () => {
    if (tabs[activeIndex] === "Overview") {
      panel.innerHTML = renderTabPanel(analysis, activeIndex);
    } else {
      const header = panel.querySelector("#catHeader");
      if (header) header.innerHTML = renderCategoryHeader(analysis, tabs[activeIndex]);
    }
  };
  document.addEventListener("isa:weights-changed", weightsListener);

  buttons.forEach((button) => button.addEventListener("click", () => show(Number(button.dataset.tab))));

  // "See the data" links on the Overview cards.
  panel.addEventListener("click", (event) => {
    const link = event.target.closest("[data-goto-tab]");
    if (!link) return;
    const index = tabs.indexOf(link.dataset.gotoTab);
    if (index >= 0) {
      show(index);
      panel.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  });
}

function renderTabPanel(analysis, index) {
  const name = tabs[index];
  if (name === "Overview") return renderOverview(analysis);
  return `<div id="catHeader">${renderCategoryHeader(analysis, name)}</div>${renderCategoryBody(analysis, name)}`;
}

function detailLines(analysis, category) {
  const entry = analysis.overview?.categories?.[category];
  const lines = (entry?.detail || []).filter((line) => line !== entry?.why); // the header already shows it
  return lines.length ? `<div class="cat-detail">${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}</div>` : "";
}

function subTitle(title, note) {
  return `<div class="section-header section"><div><h3>${escapeHtml(title)}</h3>${note ? `<p class="caption">${escapeHtml(note)}</p>` : ""}</div></div>`;
}

function renderCategoryBody(analysis, category) {
  const data = analysis.tabs || {};
  const detail = detailLines(analysis, category);
  switch (category) {
    case "Fundamentals":
      return `${detail}
        ${subTitle("Profitability", "How much profit the business keeps from what it sells.")}
        ${withLegend(renderTable(showColumns, data.profitability || []))}
        ${subTitle("Growth", "How fast sales and earnings are expanding.")}
        ${renderTable(growthColumns, data.growth || [])}
        ${subTitle("Balance sheet", "How much debt the company carries and how sturdy its finances are.")}
        ${renderTable(metricColumns, data.fundamentals || [])}
        ${subTitle("Income / dividends", "Cash returned to shareholders.")}
        ${renderIncome(data.income || [])}`;
    case "Valuation":
      return `${detail}${withLegend(renderTable(ratioColumns, data.ratios || []))}`;
    case "Price Momentum":
      return `${detail}${withLegend(renderPriceMetrics(data.priceMetrics || []))}`;
    case "Analyst & Sentiment":
      return `${detail}
        ${renderAnalystPanel(analysis.overview?.analystPanel)}
        ${renderHeadlines(data.headlines || [])}`;
    case "Risk":
      return `${renderToleranceControl(analysis)}${detail}${renderRiskFactors(analysis.risk)}`;
    default:
      return "";
  }
}

function toleranceNote(sector) {
  const weights = defaultWeightMap(sector);
  const others = Object.entries(weights).filter(([k]) => k !== "Risk" && weights[k] > 0).map(([k, v]) => `${k} ${v}%`).join(", ");
  return `Risk now counts for ${weights.Risk}% of the main score. The other categories share the rest in the same proportions as the sector's defaults (${others}).`;
}

// Low / Medium / High tolerance: shifts how much Risk counts, everything else scales to fit.
function renderToleranceControl(analysis) {
  const current = getRiskTolerance();
  const sector = analysis.scoringProfile?.weightKey || analysis.scoringProfile?.sector;
  return `
    <div class="tolerance card card-pad">
      <div class="tolerance-head">
        <strong>Your risk tolerance</strong>
        <span class="caption">How much risk are you comfortable with? This changes how much Risk counts in the main score.</span>
      </div>
      <div class="tolerance-options" role="radiogroup" aria-label="Risk tolerance">
        ${Object.entries(RISK_TOLERANCE).map(([key, t]) => `
          <button type="button" class="tolerance-option${key === current ? " active" : ""}" role="radio" aria-checked="${key === current}" data-tolerance="${key}">
            <strong>${t.label}</strong><small>${t.riskWeight}% · ${t.hint}</small>
          </button>`).join("")}
      </div>
      <p class="caption" id="toleranceNote">${escapeHtml(toleranceNote(sector))}</p>
    </div>`;
}

function bindTolerance(panel, analysis) {
  const sector = analysis.scoringProfile?.weightKey || analysis.scoringProfile?.sector;
  panel.querySelectorAll("[data-tolerance]").forEach((button) => {
    button.addEventListener("click", () => {
      setRiskTolerance(button.dataset.tolerance);
      clearWeightMap(sector); // the preset replaces any hand-edited weights for this sector
      panel.querySelectorAll("[data-tolerance]").forEach((b) => {
        b.classList.toggle("active", b === button);
        b.setAttribute("aria-checked", String(b === button));
      });
      const note = panel.querySelector("#toleranceNote");
      if (note) note.textContent = toleranceNote(sector);
      document.dispatchEvent(new CustomEvent("isa:tolerance-changed"));
    });
  });
}

const RISK_FACTOR_LABELS = {
  volatility: ["Price swings (volatility)", (v) => `${v.toFixed(0)}% up or down in a typical year`],
  beta: ["Sensitivity to the market (beta)", (v) => v.toFixed(2)],
  balance: ["Balance-sheet strength score (debt also counts in Fundamentals)", (v) => `${v}/100`],
  short: ["Short interest", (v) => `${v.toFixed(1)}% of shares`],
  liquidity: ["Trading volume (how easily shares trade)", (v) => `${v >= 1e6 ? (v / 1e6).toFixed(1) + "M" : Math.round(v / 1e3) + "K"} shares a day`],
  coverage: ["Interest cover (profit vs interest owed)", (v) => `${v.toFixed(1)}×`],
};

function renderRiskFactors(risk) {
  if (!risk?.factors?.length) return `<div class="notice">Risk inputs are not available for this stock.</div>`;
  const rows = risk.factors.map((f) => {
    const [label, fmt] = RISK_FACTOR_LABELS[f.key] || [f.key, String];
    return `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(fmt(f.value))}</td><td>${f.points.toFixed(1)} of ${f.max}</td></tr>`;
  }).join("");
  const totalPoints = risk.factors.reduce((t, f) => t + f.points, 0);
  const worstCase = risk.factors.reduce((t, f) => t + f.max, 0);
  return `
    <div class="section">
      <div class="table-wrap">
        <table>
          <thead><tr><th>What we checked</th><th>Reading</th><th>Risk points (of the most each can add)</th></tr></thead>
          <tbody>
            ${rows}
            <tr><td><strong>Total</strong></td><td></td><td><strong>${totalPoints.toFixed(1)} of ${worstCase}</strong></td></tr>
          </tbody>
          <tfoot><tr class="weight-total-row"><td>Risk level (10 = highest risk)</td><td></td><td><strong>${risk.score ?? "n/a"}</strong> / 10</td></tr>
            <tr class="weight-total-row"><td>Safety score (10 = safest): the number shown at the top and used in the main score</td><td></td><td><strong>${Number.isFinite(risk.score) ? Math.max(1, Math.min(10, Math.round(((10 - risk.score) / 9) * 10))) : "n/a"}</strong> / 10</td></tr></tfoot>
        </table>
      </div>
      <p class="caption">Each check becomes a safety score (no points = 100, the most points = 0) and they are combined with the weights in "How this score is built" to give the Risk category. Safer stocks score higher. Change your risk tolerance above to make risk matter more or less.</p>
    </div>`;
}

function renderHeadlines(headlines) {
  return `
    <div class="section-header section">
      <div><h3>Recent Company News</h3><p class="caption">Live company-news items from the connected provider.</p></div>
    </div>
    <div class="headline-grid">
      ${headlines.map((item) => {
        const url = safeArticleUrl(item.url);
        const tag = url ? "a" : "article";
        const linkAttrs = url ? ` href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"` : "";
        return `
        <${tag} class="headline-card card${url ? " headline-link" : ""}"${linkAttrs}>
          <div class="meta-row">
            <span>${escapeHtml(item.source)}</span>
            <span>${escapeHtml(item.date)}</span>
            <span class="badge ${item.sentiment === "Positive" ? "green" : item.sentiment === "Negative" ? "red" : "yellow"}">${escapeHtml(item.sentiment)}</span>
            <span class="badge ${item.materiality === "High" ? "orange" : item.materiality === "Low" ? "green" : "yellow"}">${escapeHtml(item.materiality)}</span>
          </div>
          <h4>${escapeHtml(item.headline)}</h4>
          <p class="caption">${escapeHtml(item.why)}</p>
        </${tag}>
      `;
      }).join("")}
    </div>
  `;
}

function safeArticleUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function renderPriceMetrics(rows) {
  return `
    ${renderPriceChartShell()}
    <div class="section">${renderTable(priceColumns, rows)}</div>
  `;
}

function renderIncome(rows) {
  const noDividend = rows.some((row) => row.metric === "Dividend Safety Signal" && row.value === "No dividend currently detected.");
  return `
    ${noDividend ? `<div class="notice">No dividend currently detected. This is not automatically negative for growth-oriented companies.</div>` : ""}
    ${renderTable(showColumns, rows)}
  `;
}

const metricColumns = [
  { key: "metric", label: "Metric" },
  { key: "value", label: "Value" },
  { key: "source", label: "Source" },
  { key: "flag", label: "Flag" },
  { key: "notes", label: "Notes" },
];

const ratioColumns = [
  { key: "metric", label: "Ratio" },
  { key: "value", label: "Value" },
  { key: "formula", label: "Formula" },
  { key: "what", label: "What It Tells Us" },
  { key: "source", label: "Source" },
  { key: "flag", label: "Flag" },
];

const priceColumns = [
  { key: "metric", label: "Metric" },
  { key: "value", label: "Value" },
  { key: "what", label: "What It Shows" },
  { key: "source", label: "Source" },
  { key: "flag", label: "Flag" },
];

const showColumns = [
  { key: "metric", label: "Metric" },
  { key: "value", label: "Value" },
  { key: "what", label: "What It Shows" },
  { key: "source", label: "Source" },
  { key: "flag", label: "Flag" },
];

const growthColumns = [
  { key: "metric", label: "Metric" },
  { key: "value", label: "Value" },
  { key: "period", label: "Time Period" },
  { key: "what", label: "What It Shows" },
  { key: "source", label: "Source" },
  { key: "flag", label: "Flag" },
];

