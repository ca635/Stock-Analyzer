import { escapeHtml } from "../../utils/format.js";

const RANGES = [
  { key: "1y", label: "1Y" },
  { key: "3y", label: "3Y" },
  { key: "5y", label: "5Y" },
  { key: "10y", label: "10Y" },
  { key: "max", label: "MAX" },
];

const WIDTH = 960;
const HEIGHT = 300;
const PAD = { top: 16, right: 12, bottom: 26, left: 56 };

const cache = new Map(); // `${ticker}:${range}` -> series payload

export function renderPriceChartShell() {
  return `
    <div class="card card-pad price-chart" data-price-chart>
      <div class="price-chart-head">
        <div>
          <h3>Price History</h3>
          <p class="caption" data-chart-sub>Adjusted close.</p>
        </div>
        <div class="range-tabs" role="tablist" aria-label="Chart range">
          ${RANGES.map(
            (range, index) =>
              `<button class="range-tab${index === 0 ? " active" : ""}" data-range="${range.key}" role="tab">${range.label}</button>`
          ).join("")}
        </div>
      </div>
      <div class="price-chart-body" data-chart-body>${loadingMarkup()}</div>
    </div>
  `;
}

export function mountPriceChart(root, ticker) {
  const container = root.querySelector("[data-price-chart]");
  if (!container || !ticker) return;

  const body = container.querySelector("[data-chart-body]");
  const sub = container.querySelector("[data-chart-sub]");
  const buttons = [...container.querySelectorAll(".range-tab")];
  let activeRange = container.dataset.activeRange || "1y";

  const setActive = (range) => {
    buttons.forEach((button) => button.classList.toggle("active", button.dataset.range === range));
  };

  const load = async (range) => {
    activeRange = range;
    container.dataset.activeRange = range;
    setActive(range);

    const key = `${ticker}:${range}`;
    if (cache.has(key)) {
      draw(body, sub, cache.get(key));
      return;
    }

    body.innerHTML = loadingMarkup();
    try {
      const response = await fetch(`/api/history?ticker=${encodeURIComponent(ticker)}&range=${encodeURIComponent(range)}`);
      const payload = await response.json();
      if (!payload.ok || !Array.isArray(payload.series) || payload.series.length < 2) {
        body.innerHTML = errorMarkup(payload.status || "unavailable");
        return;
      }
      cache.set(key, payload);
      if (activeRange === range) draw(body, sub, payload);
    } catch {
      body.innerHTML = errorMarkup("network_error");
    }
  };

  buttons.forEach((button) => {
    button.addEventListener("click", () => load(button.dataset.range));
  });

  load(activeRange);
}

function draw(body, sub, payload) {
  const series = payload.series;
  const values = series.map((point) => point.c);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;

  const innerW = WIDTH - PAD.left - PAD.right;
  const innerH = HEIGHT - PAD.top - PAD.bottom;
  const x = (index) => PAD.left + (index / (series.length - 1)) * innerW;
  const y = (value) => PAD.top + innerH - ((value - min) / span) * innerH;

  const linePoints = series.map((point, index) => `${x(index).toFixed(1)},${y(point.c).toFixed(1)}`).join(" ");
  const areaPath = `M ${PAD.left},${(PAD.top + innerH).toFixed(1)} L ${linePoints.replace(/ /g, " L ")} L ${(PAD.left + innerW).toFixed(1)},${(PAD.top + innerH).toFixed(1)} Z`;

  const up = payload.changePct >= 0;
  const stroke = up ? "var(--green)" : "var(--red)";
  const changeText =
    Math.abs(payload.changePct) >= 1000
      ? `${(payload.changePct / 100 + 1).toLocaleString("en-US", { maximumFractionDigits: 0 })}×`
      : `${up ? "+" : ""}${payload.changePct}%`;

  const gridLines = [0, 0.25, 0.5, 0.75, 1]
    .map((fraction) => {
      const value = min + span * (1 - fraction);
      const gy = PAD.top + innerH * fraction;
      return `
        <line x1="${PAD.left}" y1="${gy.toFixed(1)}" x2="${(PAD.left + innerW).toFixed(1)}" y2="${gy.toFixed(1)}" class="chart-grid" />
        <text x="${PAD.left - 8}" y="${(gy + 4).toFixed(1)}" class="chart-axis" text-anchor="end">${formatPrice(value)}</text>
      `;
    })
    .join("");

  const tickIndexes = [0, Math.floor((series.length - 1) / 2), series.length - 1];
  const xLabels = tickIndexes
    .map((index, position) => {
      const anchor = position === 0 ? "start" : position === tickIndexes.length - 1 ? "end" : "middle";
      return `<text x="${x(index).toFixed(1)}" y="${HEIGHT - 6}" class="chart-axis" text-anchor="${anchor}">${formatTickDate(series[index].d)}</text>`;
    })
    .join("");

  const first = series[0];
  const last = series[series.length - 1];
  sub.textContent = `${payload.source} · adjusted close · ${payload.interval === "1d" ? "daily" : payload.interval === "1wk" ? "weekly" : "monthly"} · ${first.d} → ${last.d}`;

  body.innerHTML = `
    <div class="chart-summary">
      <strong>${formatPrice(last.c)}</strong>
      <span class="badge ${up ? "green" : "red"}">${changeText} over ${rangeLabel(payload.range)}</span>
      <span class="chart-readout" data-readout></span>
    </div>
    <svg viewBox="0 0 ${WIDTH} ${HEIGHT}" preserveAspectRatio="none" role="img" aria-label="Price history chart" data-chart-svg>
      <defs>
        <linearGradient id="chartFill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stop-color="${up ? "var(--green)" : "var(--red)"}" stop-opacity="0.22" />
          <stop offset="100%" stop-color="${up ? "var(--green)" : "var(--red)"}" stop-opacity="0" />
        </linearGradient>
      </defs>
      ${gridLines}
      <path d="${areaPath}" fill="url(#chartFill)" stroke="none" />
      <polyline points="${linePoints}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      ${xLabels}
      <line class="chart-crosshair" data-crosshair y1="${PAD.top}" y2="${PAD.top + innerH}" x1="0" x2="0" style="opacity:0" />
      <circle class="chart-dot" data-dot r="3.5" cx="0" cy="0" fill="${stroke}" style="opacity:0" />
      <rect data-hit x="${PAD.left}" y="${PAD.top}" width="${innerW}" height="${innerH}" fill="transparent" />
    </svg>
  `;

  bindHover(body, series, { x, y, min, max });
}

function bindHover(body, series, geo) {
  const svg = body.querySelector("[data-chart-svg]");
  const crosshair = body.querySelector("[data-crosshair]");
  const dot = body.querySelector("[data-dot]");
  const readout = body.querySelector("[data-readout]");
  const hit = body.querySelector("[data-hit]");
  if (!svg || !hit) return;

  const move = (event) => {
    const rect = svg.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / rect.width;
    const svgX = ratio * WIDTH;
    let index = Math.round(((svgX - PAD.left) / (WIDTH - PAD.left - PAD.right)) * (series.length - 1));
    index = Math.max(0, Math.min(series.length - 1, index));
    const point = series[index];
    const px = geo.x(index);
    const py = geo.y(point.c);

    crosshair.setAttribute("x1", px);
    crosshair.setAttribute("x2", px);
    crosshair.style.opacity = "1";
    dot.setAttribute("cx", px);
    dot.setAttribute("cy", py);
    dot.style.opacity = "1";
    readout.textContent = `${point.d}  ·  ${formatPrice(point.c)}`;
  };

  const clear = () => {
    crosshair.style.opacity = "0";
    dot.style.opacity = "0";
    readout.textContent = "";
  };

  hit.addEventListener("pointermove", move);
  hit.addEventListener("pointerleave", clear);
}

function loadingMarkup() {
  return `<div class="chart-state">Loading price history…</div>`;
}

function errorMarkup(status) {
  return `<div class="chart-state chart-error">Price history unavailable (${escapeHtml(String(status))}).</div>`;
}

function rangeLabel(key) {
  return (RANGES.find((range) => range.key === key) || {}).label || key;
}

function formatPrice(value) {
  if (value >= 1000) return `$${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (value >= 100) return `$${value.toFixed(1)}`;
  if (value >= 1) return `$${value.toFixed(2)}`;
  return `$${value.toFixed(3)}`;
}

function formatTickDate(iso) {
  const [year, month] = iso.split("-");
  return `${["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(month)]} ${year}`;
}
