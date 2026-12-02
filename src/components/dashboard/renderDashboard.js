import { bindTabs, renderTabs } from "../tabs/renderTabs.js";
import { colorValue, confidenceColor, escapeHtml, ratingSignal, scoreColor } from "../../utils/format.js";
import { weightPresetLabel, CATEGORY_INFO, SUB_COMPONENTS, subKey } from "../../scoring/sectorWeights.js";
import { GICS_SECTORS } from "../../scoring/sectorBands.js";
import { buildReport } from "../../scoring/sections.js";
import {
  clearWeightMap,
  computeRating,
  defaultWeightMap,
  isCustomised,
  loadWeightMap,
  saveWeightMap,
  getRiskTolerance,
  listTemplates,
  saveTemplate,
  deleteTemplate,
  sameWeights,
} from "../../scoring/weights.js";

export function renderDashboard(app, analysis, onReset, onSectorChange) {
  const sector = analysis.scoringProfile?.weightKey || analysis.scoringProfile?.sector;
  const weightMap = loadWeightMap(sector);
  const scoring = computeRating(analysis.scoringBreakdown, weightMap, analysis.subScores);
  const ratingColor = scoreColor(scoring.ratingScore);
  const confidenceTone = confidenceColor(analysis.dataConfidence.overall);

  app.innerHTML = `
    <section class="app-shell">
      <header class="topbar">
        <div class="topbar-inner">
          <div class="toolbar">
            <span class="brand-mark">ISA</span>
            <div>
              <h2>Individual Stock Analyzer</h2>
              <span class="eyebrow">${escapeHtml(analysis.snapshot.companyName)} (${escapeHtml(analysis.snapshot.ticker)})</span>
            </div>
          </div>
          <button class="ghost-button" id="newSearch">New Search</button>
        </div>
      </header>
      <div class="dashboard">
        ${renderBackendWarning(analysis)}

        <section class="card hero">
          <div class="hero-top">
            <div class="hero-score">
              <div class="gauge" id="ratingGauge" style="--score:${scoring.ratingScore}; --score-color:${colorValue(ratingColor)}">
                <div class="gauge-inner">
                  <span class="score-value">${scoring.ratingScore}</span>
                  <span class="score-denom">/ 100</span>
                </div>
              </div>
              <div>
                <span class="eyebrow">Stock Rating Score</span>
                <h1 class="signal" id="ratingSignal">${escapeHtml(ratingSignal(scoring.ratingScore))}</h1>
                <span class="badge ${ratingColor}" id="ratingBadge">Research signal</span>
                ${renderScoredAs(analysis)}
              </div>
            </div>
            <div class="hero-report">
              <span class="eyebrow">Summary</span>
              <p id="reportText">${escapeHtml(reportFor(analysis, scoring))}</p>
            </div>
          </div>
          <div class="hero-snapshot">
            ${snapshotItems(analysis).map((item) => `<div class="kv"><span>${item.label}</span><strong>${escapeHtml(item.value)}</strong></div>`).join("")}
            <div class="kv"><span>Today</span><strong><span class="badge ${dailyChangeTone(analysis.snapshot.dailyChange)}">${escapeHtml(analysis.snapshot.dailyChange)}</span></strong></div>
            <div class="kv"><span>Updated</span><strong>${escapeHtml(analysis.snapshot.lastUpdated)}</strong></div>
          </div>
        </section>

        ${renderApiNotice(analysis)}
        ${analysis.filingUpload && !(analysis.filer?.isAdr && !analysis.filingUpload.populatedCount) ? renderFilingUpload(analysis) : ""}

        ${renderFilerNotice(analysis)}
        <details class="card logic" id="logicDetails">
          <summary><strong>How this score is built</strong> <small>click to open — the logic in plain English, plus the weights you can edit</small></summary>
          <div class="logic-body">
            ${renderLogicSteps()}
            ${renderSectorSwitch(analysis)}
            ${renderScoringProfile(analysis.scoringProfile)}
            ${renderWeightTable(scoring, weightMap, sector, analysis)}
            <div class="logic-confidence">
              <div class="section-header">
                <div>
                  <h3>Data confidence</h3>
                  <p class="caption">How complete, reliable, fresh and consistent the data behind these scores is. It does not change the score.</p>
                </div>
                <span class="badge ${confidenceTone}">${analysis.dataConfidence.overall} / 100</span>
              </div>
              <div class="progress" style="--score-color:${colorValue(confidenceTone)}"><span style="--width:${analysis.dataConfidence.overall}%"></span></div>
              <div class="confidence-grid section">
                ${confidenceItems(analysis).map((item) => `<div class="kv"><span>${item.label}</span><strong>${item.value}</strong></div>`).join("")}
              </div>
              ${renderSourceSummary(analysis)}
            </div>
          </div>
        </details>

        ${renderTabs(analysis)}

        <p class="disclaimer">This analysis is based on available public/free data and is for research support only. It is not investment advice.</p>
      </div>
    </section>
  `;

  document.querySelector("#newSearch").addEventListener("click", onReset);
  bindWeightEditor(analysis);
  bindSectorSwitch(analysis, onSectorChange);
  bindTabs(analysis);
}

function reportFor(analysis, scoring) {
  return buildReport({
    name: analysis.snapshot?.companyName,
    sector: analysis.scoringProfile?.sector,
    scoring,
    facts: analysis.overview?.reportFacts || {},
  });
}

// The model in six plain steps.
function renderLogicSteps() {
  return `
    <ol class="logic-steps">
      <li><strong>Collect the facts.</strong> Live prices, financial statements, analyst opinions and news from free public sources.</li>
      <li><strong>Grade each fact against its neighbours.</strong> Every number (like P/E or profit margin) is compared with similar companies in the same sector. Strong end of the range = 100, weak end = 0.</li>
      <li><strong>Roll the facts up into five categories.</strong> Fundamentals, Valuation, Price Momentum, Analysts &amp; Sentiment, and Risk. Each gets a score out of 100 (shown as /10 elsewhere). Each category is a weighted mix of smaller ingredients (for example, Fundamentals = Profitability, Growth, Balance sheet, Cash flow, Income). Every ingredient is the average of the rated rows on the data tabs, scored with the same sector bands that colour them, so a green or red row moves the score in the same direction. A very weak balance-sheet or cash-flow reading counts extra, because a company is only as safe as its weakest link. Use "Adjust inside" in the table to change those mixes.</li>
      <li><strong>Decide how much each category counts.</strong> Each sector has default weights (for example, growth matters more for tech; income and balance sheet matter more for utilities). You can change any weight below.</li>
      <li><strong>Blend them into one number.</strong> The Stock Rating Score is the weighted average of the category scores. If anything changes (a price move, new earnings, an analyst upgrade, one of your weights), the category scores change and the main number moves with them.</li>
      <li><strong>Risk works like any other category.</strong> Calmer, safer stocks score higher. Set your risk tolerance on the Risk tab (low, medium or high): the lower your tolerance, the more Risk counts, and the other weights shrink proportionally to make room.</li>
    </ol>`;
}

let toleranceListener = null;

function bindWeightEditor(analysis) {
  const sector = analysis.scoringProfile?.weightKey || analysis.scoringProfile?.sector;
  const table = document.querySelector("#weightTable");
  if (!table) return;

  const inputs = [...table.querySelectorAll(".weight-input")];
  const gauge = document.querySelector("#ratingGauge");
  const scoreValue = gauge?.querySelector(".score-value");
  const signalEl = document.querySelector("#ratingSignal");
  const badgeEl = document.querySelector("#ratingBadge");
  const sumEl = table.querySelector("[data-weight-sum]");
  const ratingEl = table.querySelector("[data-weight-rating]");

  const readMap = () => {
    const map = {};
    for (const input of inputs) {
      const value = Number(input.value);
      map[input.dataset.category] = Number.isFinite(value) && value >= 0 ? value : 0;
    }
    return map;
  };

  const select = document.querySelector("#templateSelect");
  const deleteBtn = document.querySelector("#templateDelete");
  const saveBox = document.querySelector("#templateSaveBox");
  const nameInput = document.querySelector("#templateName");
  const DEFAULT = "__default";
  const CUSTOM = "__custom";

  // Keeps the dropdown honest: sector default, a saved template, or custom (edited).
  const sync = (map) => {
    const templates = listTemplates();
    let value = CUSTOM;
    if (!isCustomised(map, sector)) value = DEFAULT;
    else {
      const hit = Object.keys(templates).find((name) => sameWeights(templates[name], map));
      if (hit) value = hit;
    }
    const names = Object.keys(templates).sort((a, b) => a.localeCompare(b));
    select.innerHTML =
      `<option value="${DEFAULT}">Sector default (${escapeHtml(weightPresetLabel(sector, getRiskTolerance()).replace(/ default weights/, ""))})</option>` +
      (value === CUSTOM ? `<option value="${CUSTOM}">Custom (edited)</option>` : "") +
      (names.length ? `<optgroup label="My templates">${names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("")}</optgroup>` : "");
    select.value = value;
    deleteBtn.hidden = !templates[value];
    const presetEl = document.querySelector("[data-weight-preset]");
    if (presetEl) presetEl.textContent = value === DEFAULT ? weightPresetLabel(sector, getRiskTolerance()) : value === CUSTOM ? "Custom weights" : `Template: ${value}`;
  };

  const apply = (map, { persist } = { persist: true }) => {
    const scoring = computeRating(analysis.scoringBreakdown, map, analysis.subScores);
    const color = scoreColor(scoring.ratingScore);

    for (const row of scoring.rows) {
      const cell = table.querySelector(`[data-contribution="${cssEscape(row.category)}"]`);
      if (cell) cell.textContent = row.contribution.toFixed(2);
      const scoreCell = table.querySelector(`[data-score="${cssEscape(row.category)}"]`);
      if (scoreCell) scoreCell.textContent = row.score;
      const shares = subShares(analysis, row.category, map);
      for (const [key, pct] of Object.entries(shares)) {
        const shareCell = table.querySelector(`[data-subshare="${cssEscape(subKey(row.category, key))}"]`);
        if (shareCell) shareCell.textContent = pct === null ? "no data" : `${pct}% of ${row.category}`;
      }
    }
    if (sumEl) {
      sumEl.textContent = Math.round(scoring.weightSum);
      sumEl.classList.toggle("off-100", Math.round(scoring.weightSum) !== 100);
    }
    if (ratingEl) ratingEl.textContent = scoring.ratingScore;
    if (gauge) gauge.style.setProperty("--score", scoring.ratingScore);
    if (gauge) gauge.style.setProperty("--score-color", colorValue(color));
    if (scoreValue) scoreValue.textContent = scoring.ratingScore;
    if (signalEl) signalEl.textContent = ratingSignal(scoring.ratingScore);
    if (badgeEl) badgeEl.className = `badge ${color}`;
    const reportEl = document.querySelector("#reportText");
    if (reportEl) reportEl.textContent = reportFor(analysis, scoring);
    sync(map);

    if (persist) saveWeightMap(map, sector);
    document.dispatchEvent(new CustomEvent("isa:weights-changed")); // Overview scores follow the weights
  };

  inputs.forEach((input) => {
    input.addEventListener("input", () => apply(readMap()));
  });

  // Choosing a risk tolerance (Risk tab) resets this sector to that preset.
  if (toleranceListener) document.removeEventListener("isa:tolerance-changed", toleranceListener);
  toleranceListener = () => {
    const base = defaultWeightMap(sector);
    inputs.forEach((input) => {
      input.value = base[input.dataset.category];
    });
    apply(base, { persist: false });
  };
  document.addEventListener("isa:tolerance-changed", toleranceListener);

  table.querySelectorAll("[data-toggle-sub]").forEach((button) => {
    button.addEventListener("click", () => {
      const category = button.dataset.toggleSub;
      const open = button.getAttribute("aria-expanded") !== "true";
      button.setAttribute("aria-expanded", String(open));
      button.textContent = open ? "Hide ▾" : "Adjust inside ▸";
      table.querySelectorAll(`[data-sub-of="${cssEscape(category)}"]`).forEach((row) => { row.hidden = !open; });
    });
  });

  const fill = (map) => inputs.forEach((input) => { input.value = map[input.dataset.category] ?? 0; });

  select.addEventListener("change", () => {
    const value = select.value;
    if (value === CUSTOM) return;
    if (value === DEFAULT) {
      const base = defaultWeightMap(sector);
      fill(base);
      clearWeightMap(sector);
      apply(base, { persist: false });
      return;
    }
    const template = listTemplates()[value];
    if (template) {
      const map = { ...defaultWeightMap(sector), ...template };
      fill(map);
      apply(map);
    }
  });

  document.querySelector("#templateSave").addEventListener("click", () => {
    saveBox.hidden = false;
    nameInput.value = "";
    nameInput.focus();
  });
  document.querySelector("#templateSaveCancel").addEventListener("click", () => { saveBox.hidden = true; });
  const confirmSave = () => {
    const saved = saveTemplate(nameInput.value, readMap());
    if (!saved) { nameInput.focus(); return; }
    saveBox.hidden = true;
    sync(readMap());
  };
  document.querySelector("#templateSaveOk").addEventListener("click", confirmSave);
  nameInput.addEventListener("keydown", (event) => { if (event.key === "Enter") confirmSave(); });
  deleteBtn.addEventListener("click", () => {
    deleteTemplate(select.value);
    sync(readMap());
  });

  sync(readMap());
}

function cssEscape(value) {
  return String(value).replace(/["\\]/g, "\\$&");
}

function snapshotItems(analysis) {
  const snapshot = analysis.snapshot;
  return [
    ["Company", snapshot.companyName],
    ["Ticker", snapshot.ticker],
    ["Current Price", snapshot.currentPrice],
    ["Market Cap", snapshot.marketCap],
    ["Sector", snapshot.sector],
    ["Industry", snapshot.industry],
    ...(analysis.filer?.isAdr ? [["Filer type", "ADR · 20-F / 6-K"]] : []),
  ].map(([label, value]) => ({ label, value }));
}

function dailyChangeTone(value) {
  if (String(value).startsWith("-")) return "red";
  if (value === "N/A") return "yellow";
  return "green";
}

function confidenceItems(analysis) {
  const confidence = analysis.dataConfidence;
  return [
    ["Required Data", `${confidence.requiredCompleteness} / 100`],
    ["Source Reliability", `${confidence.sourceReliability} / 100`],
    ["Freshness", `${confidence.freshness} / 100`],
    ["Agreement", `${confidence.crossSourceAgreement} / 100`],
    ["Missing Required", confidence.missingRequired],
    ["Missing Optional", confidence.missingOptional],
  ].map(([label, value]) => ({ label, value }));
}

function renderScoringProfile(profile) {
  if (!profile) return "";
  if (profile.peerBased) {
    const shown = (profile.peers || []).slice(0, 6).join(", ");
    const blend = profile.peerWeight < 0.7 ? ` (blended ${Math.round(profile.peerWeight * 100)}% peers / ${Math.round((1 - profile.peerWeight) * 100)}% sector norms because the peer group is small)` : "";
    return `
    <p class="scoring-profile">
      <span class="badge green">Peer-relative</span>
      Scored against ${profile.peerCount} comparable ${escapeHtml(profile.sector)} peers (${escapeHtml(shown)}${profile.peers.length > 6 ? ", …" : ""})${escapeHtml(blend)}. Each metric's thresholds are anchored on where those peers sit (roughly their 20th–80th percentile range).
    </p>`;
  }
  const matched = profile.matched;
  return `
    <p class="scoring-profile">
      <span class="badge ${matched ? "green" : "yellow"}">${escapeHtml(profile.sector)}</span>
      ${
        matched
          ? `Sector-adjusted bands applied${profile.rawSector ? ` (classified from "${escapeHtml(profile.rawSector)}")` : ""}. Valuation, margin, growth, leverage and yield thresholds are tuned for this sector.`
          : `Broad-market default bands${profile.rawSector ? ` — "${escapeHtml(profile.rawSector)}" did not map to a sector profile` : " — sector unknown"}.`
      }
    </p>
  `;
}

function renderWeightTable(scoring, weightMap, sector, analysis) {
  const sumOff = Math.round(scoring.weightSum) !== 100;
  const custom = isCustomised(weightMap, sector);
  return `
    <div class="template-bar">
      <label for="templateSelect">Weighting</label>
      <select id="templateSelect" aria-label="Weighting template"></select>
      <button type="button" class="ghost-button" id="templateSave">Save as template…</button>
      <button type="button" class="ghost-button" id="templateDelete" hidden>Delete template</button>
      <span class="template-save" id="templateSaveBox" hidden>
        <input type="text" id="templateName" maxlength="40" placeholder="Name your template" aria-label="Template name" />
        <button type="button" class="ghost-button" id="templateSaveOk">Save</button>
        <button type="button" class="ghost-button" id="templateSaveCancel">Cancel</button>
      </span>
    </div>
    <div class="table-wrap">
      <table id="weightTable">
        <thead>
          <tr>
            <th>Category</th>
            <th>Weight</th>
            <th>Category Score</th>
            <th>Weighted Contribution</th>
          </tr>
        </thead>
        <tbody>
          ${renderWeightRows(scoring, weightMap, analysis)}
        </tbody>
        <tfoot>
          <tr class="weight-total-row">
            <td>Total weight</td>
            <td><span data-weight-sum class="${sumOff ? "off-100" : ""}">${Math.round(scoring.weightSum)}</span>%</td>
            <td>Stock Rating Score</td>
            <td><strong data-weight-rating>${scoring.ratingScore}</strong> / 100</td>
          </tr>
        </tfoot>
      </table>
    </div>
    <div class="weights-note">
      <span><strong data-weight-preset>${escapeHtml(custom ? "Custom weights" : weightPresetLabel(sector, getRiskTolerance()))}</strong> — the sector default is picked automatically. Change any weight and it switches to custom weights; save them as a template to reuse on any stock. Weights don't have to add up to 100, the rating always stays on a 0-100 scale.</span>
    </div>
  `;
}

// Percent of its category each ingredient currently counts for (null = no data for it).
function subShares(analysis, category, map) {
  const subs = analysis.subScores?.[category] || [];
  const usable = subs.filter((x) => Number.isFinite(x.score));
  const total = usable.reduce((t, x) => t + Math.max(0, Number(map[subKey(category, x.key)]) || 0), 0);
  const out = {};
  for (const x of subs) {
    if (!Number.isFinite(x.score)) out[x.key] = null;
    else out[x.key] = total > 0 ? Math.round((Math.max(0, Number(map[subKey(category, x.key)]) || 0) / total) * 100) : Math.round(100 / usable.length);
  }
  return out;
}

// One row per category, each with a hidden set of rows to re-weight what is inside it.
function renderWeightRows(scoring, weightMap, analysis) {
  return scoring.rows.map((row) => {
    const comps = SUB_COMPONENTS[row.category] || [];
    const subs = analysis.subScores?.[row.category] || [];
    const scoreByKey = Object.fromEntries(subs.map((x) => [x.key, x.score]));
    const shares = subShares(analysis, row.category, weightMap);
    const toggle = comps.length
      ? `<button type="button" class="link-button sub-toggle" data-toggle-sub="${escapeHtml(row.category)}" aria-expanded="false">Adjust inside ▸</button>`
      : "";
    const main = `
      <tr class="cat-row">
        <td>
          <strong>${escapeHtml(row.category)}</strong> ${toggle}
          <small class="cat-line">${escapeHtml(CATEGORY_INFO[row.category].measures)}</small>
        </td>
        <td>
          <span class="weight-field">
            <input class="weight-input" type="number" min="0" max="100" step="1"
              inputmode="numeric" aria-label="Weight for ${escapeHtml(row.category)}"
              data-category="${escapeHtml(row.category)}" value="${Number(weightMap[row.category]) || 0}" />
            <span class="weight-unit">%</span>
          </span>
        </td>
        <td data-score="${escapeHtml(row.category)}">${row.score}</td>
        <td data-contribution="${escapeHtml(row.category)}">${row.contribution.toFixed(2)}</td>
      </tr>`;
    const inner = comps.map((c) => {
      const key = subKey(row.category, c.key);
      const score = scoreByKey[c.key];
      const pct = shares[c.key];
      return `
      <tr class="sub-row" data-sub-of="${escapeHtml(row.category)}" hidden>
        <td><span class="sub-indent">↳</span> ${escapeHtml(c.label)} <small class="cat-line">${escapeHtml(c.hint)}</small></td>
        <td>
          <span class="weight-field">
            <input class="weight-input" type="number" min="0" max="100" step="1"
              inputmode="numeric" aria-label="Weight of ${escapeHtml(c.label)} inside ${escapeHtml(row.category)}"
              data-category="${escapeHtml(key)}" value="${Number(weightMap[key]) || 0}" />
            <span class="weight-unit">%</span>
          </span>
        </td>
        <td>${Number.isFinite(score) ? score : "–"}</td>
        <td data-subshare="${escapeHtml(key)}">${pct === null || pct === undefined ? "no data" : `${pct}% of ${escapeHtml(row.category)}`}</td>
      </tr>`;
    }).join("");
    return main + inner;
  }).join("");
}

// ADRs / foreign companies file 20-F and 6-K instead of 10-K and 10-Q.
function renderFilerNotice(analysis) {
  const f = analysis.filer;
  if (!f?.isAdr) return "";
  const link = (item, label) => (item ? `<a href="${escapeHtml(item.indexUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)} filed ${escapeHtml(item.filingDate)}</a>` : null);
  const annual = link(f.annual, f.annual?.form || "20-F");
  const sixK = link(f.sixK, "6-K");
  const currency = f.reportingCurrency || (f.homeCurrency && f.homeCurrency !== "USD" ? f.homeCurrency : null);
  const converted = currency
    ? ` It reports in ${escapeHtml(currency)}; money amounts are converted to US dollars at ${Number(f.fxRate || 0).toPrecision(4)} (today's rate).`
    : "";
  const sixKNote = f.sixK && !f.sixK.parsed ? " (a news-style filing with no financial statements to read)" : "";
  return `
    <div class="notice adr-notice" role="note">
      <strong>ADR / foreign company${f.country ? ` (${escapeHtml(f.country)})` : ""}.</strong>
      It files a <b>20-F</b> (annual) and <b>6-K</b> (interim updates) with the SEC instead of the 10-K and 10-Q.
      Latest: ${[annual, sixK].filter(Boolean).join(" · ") || "none found"}${sixKNote}.${converted}
      Per-share earnings are not shown because the number of ordinary shares per ADR is not in the data.
    </div>`;
}

function renderApiNotice(analysis) {
  if (!analysis.apiStatus) return "";
  const alpha = analysis.apiStatus.alphaVantage;
  const finnhub = analysis.apiStatus.finnhub;
  const sec = analysis.apiStatus.sec;
  const edgar = analysis.apiStatus.edgar;
  const alphaText = alpha.ok ? "Alpha Vantage connected" : `Alpha Vantage ${alpha.status}`;
  const finnhubText = finnhub.ok ? "Finnhub connected" : `Finnhub ${finnhub.status}`;
  const secText = sec ? (sec.ok ? "SEC Company Facts connected" : `SEC Company Facts ${sec.status}`) : "";
  const edgarText = edgar ? (edgar.ok ? "EDGAR filing loaded" : `EDGAR ${edgar.status}`) : "";
  const sourceText = analysis.liveDataSource ? ` Primary live source: ${analysis.liveDataSource}.` : "";
  return `<div class="notice">${escapeHtml(finnhubText)}. ${escapeHtml(alphaText)}.${secText ? ` ${escapeHtml(secText)}.` : ""}${edgarText ? ` ${escapeHtml(edgarText)}.` : ""}${escapeHtml(sourceText)}</div>`;
}

function renderSourceSummary(analysis) {
  const rows = Array.isArray(analysis.sourceSummary) ? analysis.sourceSummary.filter((item) => item?.label && item?.value) : [];
  if (!rows.length) return "";
  return `
    <section class="source-summary" aria-label="Data sources">
      ${rows.map((item) => `
        <div class="source-summary-item">
          <span>${escapeHtml(item.label)}</span>
          <strong>${escapeHtml(item.value)}</strong>
        </div>
      `).join("")}
    </section>
  `;
}

function scoreCaption(analysis) {
  if (analysis.liveData) {
    return "Score uses live provider fields where available and leaves missing data as N/A. It is separate from data confidence.";
  }
  return "Score is unavailable until the live API backend returns data.";
}

function renderBackendWarning(analysis) {
  if (!analysis.backendUnavailable) return "";
  return `<div class="notice">Live Finnhub data is not loading because the local API backend is not reachable. Stop the old server, use START_STOCK_ANALYZER.bat, and open http://127.0.0.1:5173.</div>`;
}

function renderFilingUpload(analysis) {
  const status = filingStatus(analysis);
  const source = analysis.filingUpload?.source || "Filing";
  return `
    <section class="section card card-pad filing-panel">
      <div class="section-header">
        <div>
          <h3>Company Filing</h3>
          <p class="caption">${escapeHtml(source)} filing data applied to the initial dashboard when available.</p>
        </div>
      </div>
      ${status}
    </section>
  `;
}

function filingStatus(analysis) {
  const upload = analysis.filingUpload;
  if (!upload) {
    return `<div class="filing-status neutral"><strong>No filing loaded.</strong><span>After upload, this panel will show whether values changed.</span></div>`;
  }
  if (upload.status === "loading") {
    return `<div class="filing-status loading"><strong>Reading filing...</strong><span>${escapeHtml(upload.message)}</span></div>`;
  }
  if (upload.error || upload.status === "error") {
    return `<div class="filing-status error"><strong>Upload failed.</strong><span>${escapeHtml(upload.fileName)}: ${escapeHtml(upload.error || "Could not read filing.")}</span></div>`;
  }
  if (upload.status === "warning") {
    return `<div class="filing-status warning"><strong>No values loaded.</strong><span>${escapeHtml(upload.fileName)}: extracted ${upload.populatedCount} usable values from ${upload.factCount} filing facts.</span><span>Try downloading the actual filing HTML document instead of the Inline Viewer page.</span></div>`;
  }

  const changedRows = upload.changedRows?.slice(0, 8) || [];
  return `
    <div class="filing-status success">
      <strong>Filing loaded.</strong>
      <span>${escapeHtml(upload.fileName)}: extracted ${upload.populatedCount} usable values from ${upload.factCount} filing facts.</span>
      <span>Updated ${upload.changedRows?.length || 0} dashboard values${changedRows.length ? `: ${escapeHtml(changedRows.join(", "))}` : "."}</span>
    </div>
  `;
}

// ---- Sector selector: score the company as a different sector (what-if) ----
function renderScoredAs(analysis) {
  const sp = analysis.scoringProfile;
  if (!sp?.sector) return "";
  return `<p class="caption scored-as${sp.override ? " override" : ""}">Scored as <strong>${escapeHtml(sp.sector)}</strong> (${sp.override ? "manual override" : "detected automatically"})</p>`;
}

function renderSectorSwitch(analysis) {
  const sp = analysis.scoringProfile || {};
  if (!sp.sector) return "";
  const detected = sp.detectedSector || sp.sector;
  const ticker = analysis.snapshot?.ticker || "This company";
  const industry = analysis.snapshot?.industry && analysis.snapshot.industry !== "N/A" ? ` (${analysis.snapshot.industry})` : "";
  const options = GICS_SECTORS.map(
    (name) => `<option value="${escapeHtml(name)}"${sp.override && sp.sector === name ? " selected" : ""}>${escapeHtml(name)}${name === detected ? " (detected)" : ""}</option>`
  ).join("");
  const banner = sp.override
    ? `<strong>Manual sector override.</strong> Every score, threshold and weight below is for the <strong>${escapeHtml(sp.sector)}</strong> sector. ${escapeHtml(ticker)} is actually classified as <strong>${escapeHtml(detected)}</strong>${escapeHtml(industry)}, so treat these as what-if numbers.`
    : `Every score, threshold and weight below is for the <strong>${escapeHtml(sp.sector)}</strong> sector, detected automatically for ${escapeHtml(ticker)}${escapeHtml(industry)}.`;
  return `
    <div class="sector-switch${sp.override ? " is-override" : ""}">
      <div class="sector-switch-row">
        <label for="sectorSelect">Score this company as</label>
        <select id="sectorSelect" aria-label="Sector used for scoring">
          <option value=""${sp.override ? "" : " selected"}>Automatic \u2014 ${escapeHtml(detected)}</option>
          ${options}
        </select>
        ${sp.override ? `<button type="button" class="ghost-button" id="sectorAuto">Back to automatic</button>` : ""}
      </div>
      <p class="sector-banner">${banner}</p>
    </div>`;
}

function bindSectorSwitch(analysis, onSectorChange) {
  const select = document.querySelector("#sectorSelect");
  if (!select || typeof onSectorChange !== "function") return;
  const detected = analysis.scoringProfile?.detectedSector || analysis.scoringProfile?.sector;
  select.addEventListener("change", () => {
    // Choosing the detected sector is the same as automatic.
    onSectorChange(select.value === detected ? "" : select.value);
  });
  document.querySelector("#sectorAuto")?.addEventListener("click", () => onSectorChange(""));
}
