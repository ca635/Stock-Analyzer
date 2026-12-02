import { escapeHtml, scoreColor } from "../../utils/format.js";
import { loadWeightMap, computeRating, isCustomised } from "../../scoring/weights.js";
import { CATEGORY_ORDER, CATEGORY_INFO, SUB_COMPONENTS, subKey } from "../../scoring/sectorWeights.js";

// The five categories that have their own tab (Data Quality is a weight row only).
export const SCORED_CATEGORIES = CATEGORY_ORDER.filter((c) => c !== "Data Quality Adjustment");

// Current weights, scores and rows for this analysis (sector defaults or the user's edits).
export function currentScoring(analysis) {
  const sector = analysis.scoringProfile?.weightKey || analysis.scoringProfile?.sector;
  const weightMap = loadWeightMap(sector);
  return { weightMap, scoring: computeRating(analysis.scoringBreakdown, weightMap, analysis.subScores), custom: isCustomised(weightMap, sector) };
}

function rowFor(analysis, scoring, category) {
  const row = scoring.rows.find((r) => r.category === category);
  const hasData = analysis.scoringBreakdown?.find((r) => r.category === category)?.hasData !== false;
  return { row, hasData };
}

// Score chip + one-liners shared by the Overview cards and every category tab.
export function renderCategoryHeader(analysis, category) {
  const info = CATEGORY_INFO[category];
  const detail = analysis.overview?.categories?.[category];
  const { scoring, weightMap } = currentScoring(analysis);
  const { row, hasData } = rowFor(analysis, scoring, category);
  if (!row) return "";
  const tone = hasData ? scoreColor(row.score) : "neutral";
  // What this category is made of, with the weight each ingredient currently has.
  const subs = (analysis.subScores?.[category] || []).filter((s) => Number.isFinite(s.score));
  const weightOf = (s) => Math.max(0, Number(weightMap[subKey(category, s.key)]) || 0);
  const subTotal = subs.reduce((t, s) => t + weightOf(s), 0);
  const labelOf = Object.fromEntries((SUB_COMPONENTS[category] || []).map((c) => [c.key, c.label]));
  const parts = subs.length
    ? `<div class="built-from"><span>Made of:</span>${subs
        .map((s) => {
          const share = subTotal > 0 ? Math.round((weightOf(s) / subTotal) * 100) : Math.round(100 / subs.length);
          return `<span class="bf-chip" title="${escapeHtml(labelOf[s.key] || s.key)} scores ${s.score}/100 and counts for ${share}% of ${escapeHtml(category)}">${escapeHtml(labelOf[s.key] || s.key)} <b>${s.score}</b><i>${share}%</i></span>`;
        })
        .join("")}</div>`
    : "";
  return `
    <div class="cat-header">
      <div class="cat-header-top">
        <div>
          <h3>${escapeHtml(category)}</h3>
          <p class="cat-measures"><b>What it measures:</b> ${escapeHtml(info.measures)}</p>
        </div>
        <div class="cat-header-score">
          <span class="overview-score ${tone}">${hasData ? row.score10 : "–"}<small>/10${category === "Risk" ? " safety" : ""}</small></span>
          <small>counts for ${Math.round(row.share)}% of the main score</small>
        </div>
      </div>
      ${detail?.why ? `<p class="cat-why"><b>Why this score:</b> ${escapeHtml(detail.why)}</p>` : ""}
      ${parts}
    </div>`;
}

// One-word verdict next to each score.
function verdict(category, score) {
  if (category === "Risk") return score >= 75 ? "Low risk" : score >= 55 ? "Moderate risk" : score >= 35 ? "Elevated risk" : "High risk";
  return score >= 75 ? "Strong" : score >= 60 ? "Good" : score >= 45 ? "Mixed" : score >= 30 ? "Weak" : "Poor";
}

function statTile(st) {
  return `<div class="stat ${escapeHtml(st.tone || "neutral")}"${st.tip ? ` title="${escapeHtml(st.tip)}"` : ""}>
    <small>${escapeHtml(st.label)}</small>
    <strong>${escapeHtml(st.value)}</strong>
    ${st.sub ? `<em>${escapeHtml(st.sub)}</em>` : ""}
  </div>`;
}

// Bold the lead phrase of a sentence ("Very profitable" in "Very profitable (margin 28%)").
function boldLead(text) {
  const m = String(text).match(/^(.*?)(?= \(|, so | so |;|,|$)/);
  const lead = m ? m[1] : text;
  return `<b>${escapeHtml(lead)}</b>${escapeHtml(String(text).slice(lead.length))}`;
}

export function renderOverview(analysis) {
  const overview = analysis.overview;
  if (!overview?.categories) {
    return `<div class="notice">Overview is unavailable because the live backend did not return data for this ticker.</div>`;
  }
  const { scoring } = currentScoring(analysis);
  const facts = Object.fromEntries((overview.sections || []).map((x) => [x.key, x]));

  const categoryCard = (category) => {
    const detail = overview.categories[category];
    const info = CATEGORY_INFO[category];
    const { row, hasData } = rowFor(analysis, scoring, category);
    const tone = hasData ? scoreColor(row.score) : "neutral";
    const stats = detail?.stats || [];
    return `
      <section class="overview-card card cat-card" data-category="${escapeHtml(category)}">
        <header class="overview-head">
          <h3>${escapeHtml(category)}</h3>
          <span class="score-wrap">
            ${hasData ? `<span class="verdict ${tone}">${escapeHtml(verdict(category, row.score))}</span>` : ""}
            <span class="overview-score ${tone}">${hasData ? row.score10 : "–"}<small>/10${category === "Risk" ? " safety" : ""}</small></span>
          </span>
        </header>
        <p class="cat-measures">${escapeHtml(info.measures)}</p>
        ${stats.length ? `<div class="stat-grid">${stats.map(statTile).join("")}</div>` : `<p class="cat-why">${escapeHtml(detail?.why || "Not available.")}</p>`}
        <div class="cat-foot">
          <span class="bf-chip">counts for <b>${Math.round(row.share)}%</b></span>
          <button type="button" class="link-button" data-goto-tab="${escapeHtml(category)}">See the data →</button>
        </div>
      </section>`;
  };

  return `
    <div class="overview">
      ${overview.notice ? `<div class="overview-notice" role="note"><strong>Sector override.</strong> ${escapeHtml(sentenceCase(overview.notice.replace(/^Manual sector override: /, "")))}</div>` : ""}
      ${renderMacro(overview.macro)}
      ${facts.business ? renderBusiness(facts.business) : ""}
      ${facts.market ? renderMarket(facts.market) : ""}
      ${SCORED_CATEGORIES.map(categoryCard).join("")}
      ${facts.bull ? renderPoints(facts.bull, "good", "No standout strengths flagged.") : ""}
      ${facts.bear ? renderPoints(facts.bear, "bad", "No notable weaknesses flagged.") : ""}
      ${facts.holders ? renderHolders(facts.holders) : ""}
      <p class="overview-sources">${escapeHtml(overview.sources)}</p>
      <p class="overview-disclaimer">${escapeHtml(overview.disclaimer)}</p>
    </div>
  `;
}

// "What it does": two sentences up front, the rest behind a click.
function renderBusiness(section) {
  const text = String(section.body?.[0] || "");
  const sentences = text.match(/[^.!?]+[.!?]+(\s|$)/g) || [text];
  const lead = sentences.slice(0, 2).join("").trim();
  const rest = sentences.slice(2).join("").trim();
  return `
    <section class="overview-card card" data-section="business">
      <header class="overview-head"><h3>What it does</h3></header>
      <p class="biz-lead">${escapeHtml(lead || text)}</p>
      ${rest ? `<details class="biz-more"><summary>Read more</summary><p>${escapeHtml(rest)}</p></details>` : ""}
    </section>`;
}

function renderMarket(section) {
  const stats = section.stats || [];
  const range = section.range;
  const bar = range
    ? `<div class="range-bar" title="Price is ${range.pos}% of the way up its 52-week range">
        <div class="range-track"><i style="left:${range.pos}%"></i></div>
        <div class="range-labels"><span>${escapeHtml(range.low)}</span><span>52-week range${range.fromHigh ? ` · ${escapeHtml(range.fromHigh.replace(/^-/, ""))} below high` : ""}</span><span>${escapeHtml(range.high)}</span></div>
      </div>`
    : "";
  return `
    <section class="overview-card card" data-section="market">
      <header class="overview-head"><h3>Market value</h3></header>
      <div class="stat-grid two">${stats.map(statTile).join("")}</div>
      ${bar}
    </section>`;
}

function renderPoints(section, kind, emptyText) {
  const items = section.items || [];
  return `
    <section class="overview-card card points ${kind}" data-section="${escapeHtml(section.key)}">
      <header class="overview-head"><h3>${escapeHtml(section.title)}</h3></header>
      ${items.length
        ? `<ul class="point-list">${items.map((t) => `<li>${boldLead(t)}</li>`).join("")}</ul>`
        : `<p class="muted-line">${escapeHtml(emptyText)}</p>`}
    </section>`;
}

function renderHolders(section) {
  const rows = section.rows || [];
  return `
    <section class="overview-card card" data-section="holders">
      <header class="overview-head"><h3>Notable holders</h3></header>
      ${rows.length
        ? `<dl class="holder-list">${rows.map((r) => `
            <div class="holder-row ${escapeHtml(r.tone || "")}">
              <dt>${escapeHtml(r.label)}</dt>
              <dd><strong>${escapeHtml(r.value)}</strong>${r.note ? `<span>${escapeHtml(r.note)}</span>` : ""}</dd>
            </div>`).join("")}</dl>`
        : `<p class="muted-line">No holder data available for this stock.</p>`}
    </section>`;
}

function renderMacro(macro) {
  if (!macro?.length) return "";
  return `
    <div class="overview-macro" aria-label="Macro backdrop">
      <span class="overview-macro-title">Macro backdrop</span>
      ${macro.map((item) => `<span class="macro-chip"><small>${escapeHtml(item.label)}</small><strong>${escapeHtml(item.value)}</strong></span>`).join("")}
    </div>
  `;
}

// ---- Analyst targets (formerly a separate tab) ----
export function renderAnalystPanel(panel) {
  if (!panel) return "";
  const chips = (panel.summary || [])
    .map((item) => `<span class="analyst-chip"><small>${escapeHtml(item.label)}</small><strong>${escapeHtml(item.value)}</strong></span>`)
    .join("");
  return `
    <div class="analyst-panel" aria-label="Analyst targets">
      <div class="analyst-main">
        <div class="analyst-left">${renderForecast(panel)}</div>
        <div class="analyst-right">
          ${chips ? `<div class="analyst-chips">${chips}</div>` : ""}
          <div class="analyst-visuals">
            ${renderRatingBar(panel.ratings)}
            ${renderTargetSpark(panel.history, panel.price)}
          </div>
        </div>
      </div>
      ${renderAnalystRows(panel.rows)}
    </div>
  `;
}

function renderRatingBar(ratings) {
  if (!ratings) return "";
  const total = ratings.buy + ratings.hold + ratings.sell;
  if (!total) return "";
  const seg = (cls, label, count) => (count > 0 ? `<span class="rb-${cls}" style="flex:${count}" title="${label}: ${count}">${label} ${count}</span>` : "");
  return `
    <div class="rating-block">
      <small>Analyst ratings (${total})</small>
      <div class="rating-bar">${seg("buy", "Buy", ratings.buy)}${seg("hold", "Hold", ratings.hold)}${seg("sell", "Sell", ratings.sell)}</div>
    </div>`;
}

// Consensus price target over the last year, with today's price as a dashed line.
function renderTargetSpark(history, price) {
  if (!history || history.length < 4) return "";
  const W = 280;
  const H = 64;
  const pad = 6;
  const values = history.map((p) => p.mean).concat(Number.isFinite(price) ? [price] : []);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const x = (i) => pad + (i / (history.length - 1)) * (W - pad * 2);
  const y = (v) => pad + (1 - (v - min) / span) * (H - pad * 2);
  const line = history.map((p, i) => `${x(i).toFixed(1)},${y(p.mean).toFixed(1)}`).join(" ");
  const last = history[history.length - 1];
  const fmt = (v) => (v >= 1000 ? `$${Math.round(v).toLocaleString("en-US")}` : `$${v.toFixed(2)}`);
  return `
    <div class="spark-block">
      <small>Consensus target, last 12 months</small>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Consensus price target history">
        ${Number.isFinite(price) ? `<line x1="${pad}" x2="${W - pad}" y1="${y(price).toFixed(1)}" y2="${y(price).toFixed(1)}" class="spark-price" />` : ""}
        <polyline points="${line}" class="spark-line" />
        <circle cx="${x(history.length - 1).toFixed(1)}" cy="${y(last.mean).toFixed(1)}" r="3" class="spark-dot" />
      </svg>
      <div class="spark-legend"><span>${fmt(history[0].mean)}</span><span class="spark-key">- - price ${Number.isFinite(price) ? fmt(price) : ""}</span><span>${fmt(last.mean)}</span></div>
    </div>`;
}

function renderAnalystRows(rows) {
  if (!rows?.length) return "";
  const body = rows.map((r) => `
      <tr>
        <td>${escapeHtml(r.date)}</td>
        <td>${escapeHtml(r.institution)}</td>
        <td>${escapeHtml(r.action)}</td>
        <td>${escapeHtml(r.rating)}</td>
        <td>${escapeHtml(r.target)}</td>
        <td>${escapeHtml(r.upside)}</td>
        <td><span class="flag ${escapeHtml(r.flag || "neutral")}" tabindex="0" data-tip="${escapeHtml(r.flagReason || "")}" title="${escapeHtml(r.flagReason || "")}"></span></td>
      </tr>`).join("");
  return `
    <div class="analyst-table-wrap">
      <table class="analyst-table">
        <thead><tr><th>Date</th><th>Firm</th><th>Action</th><th>Rating</th><th>Target</th><th>Upside</th><th></th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

// "12-month forecast": highest / average / lowest price target as bars on one scale,
// each naming the bank behind it, with the current price as a dashed marker.
function renderForecast(panel) {
  const f = panel.forecast;
  if (!f) return "";
  const firmBased = f.basis === "firms";
  const rows = [
    { label: "Highest", value: f.high, who: firmBased ? f.highFirm : "", date: f.highDate },
    { label: "Average", value: f.mean, who: firmBased ? `Mean of ${f.count} firms` : "Consensus average", date: "" },
    { label: "Lowest", value: f.low, who: firmBased ? f.lowFirm : "", date: f.lowDate },
  ].filter((r) => Number.isFinite(r.value));
  if (!rows.length) return "";

  const price = Number.isFinite(f.price) ? f.price : null;
  const scaleMax = Math.max(...rows.map((r) => r.value), price ?? 0) * 1.02;
  const pct = (v) => Math.max(2, Math.min(100, (v / scaleMax) * 100));
  const money = (v) => (v >= 1000 ? `$${v.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}` : `$${v.toFixed(2)}`);
  const diff = (v) => {
    if (price === null) return "";
    const d = (v / price - 1) * 100;
    return ` (${d >= 0 ? "+" : "\u2212"}${Math.abs(d).toFixed(2)}%)`;
  };
  const marker = price === null
    ? ""
    : `<div class="fc-marker" style="left:${pct(price)}%"><i class="fc-tri"></i><b class="fc-line"></b><em>Current ${money(price)}</em></div>`;
  const subtitle = firmBased
    ? `Based on ${f.count} Wall Street firms' latest 12-month price targets for ${escapeHtml(panel.ticker)} in the last ${f.windowDays} days.`
    : `Based on ${f.count ? `${f.count} Wall Street analysts` : "Wall Street analysts"} offering 12-month price targets${panel.ticker ? ` for ${escapeHtml(panel.ticker)}` : ""}.`;

  const bar = (r) => {
    const tip = `${r.label}: ${money(r.value)}${r.who ? ` — ${r.who}${r.date ? `, ${r.date}` : ""}` : ""}`;
    return `<div class="fc-bar" style="width:${pct(r.value).toFixed(1)}%" title="${escapeHtml(tip)}">
      <em class="fc-who">${escapeHtml(r.who || "")}</em><span>${money(r.value)}${diff(r.value)}</span>
    </div>`;
  };

  return `
    <div class="forecast">
      <h4>12-month forecast</h4>
      <p class="forecast-sub">${subtitle}</p>
      <div class="forecast-chart">
        <div class="fc-labels">${rows.map((r) => `<span>${r.label}</span>`).join("")}</div>
        <div class="fc-tracks">
          ${rows.map(bar).join("")}
          ${marker}
        </div>
      </div>
      ${renderForecastSources(panel, money)}
    </div>`;
}

// Source websites (linked) and the consensus cross-check.
function renderForecastSources(panel, money) {
  const links = (panel.sources || [])
    .map((src) => `<a href="${escapeHtml(src.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(src.label)}</a> (${escapeHtml(src.note)})`)
    .join("; ");
  const cc = panel.crosscheck || {};
  const bits = [];
  if (Number.isFinite(cc.yahoo)) bits.push(`Yahoo ${money(cc.yahoo)}`);
  if (Number.isFinite(cc.nasdaq)) bits.push(`Nasdaq ${money(cc.nasdaq)}`);
  const cross = bits.length && panel.forecast?.basis === "firms" ? ` Consensus cross-check: ${bits.join(" · ")}.` : "";
  return links ? `<p class="forecast-sources">Sources: ${links}.${cross}</p>` : "";
}

function sentenceCase(text) {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}
