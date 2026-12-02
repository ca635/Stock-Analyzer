import { escapeHtml } from "../../utils/format.js";

export function renderTable(columns, rows) {
  return `
    <div class="table-wrap card">
      <table>
        <thead>
          <tr>${columns.map((column) => `<th>${escapeHtml(column.label)}</th>`).join("")}</tr>
        </thead>
        <tbody>
          ${rows.map((row) => renderRow(columns, row)).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderRow(columns, row) {
  return `
    <tr>
      ${columns.map((column) => `<td>${renderCell(column.key, row[column.key], row)}</td>`).join("")}
    </tr>
  `;
}

const TONE_TITLE = {
  green: "Strong",
  yellow: "Mixed / mid-range",
  red: "Weak",
  neutral: "Not rated",
};

function renderCell(key, value, row = {}) {
  if (key === "flag") {
    const tone = escapeHtml(value || "neutral");
    const reason = row.flagReason || TONE_TITLE[value] || "";
    const tip = escapeHtml(reason);
    return `<span class="flag ${tone}" role="img" tabindex="0" data-tip="${tip}" aria-label="${escapeHtml(`${TONE_TITLE[value] || value}. ${reason}`)}" title="${tip}"></span>`;
  }
  if (key === "sentiment") {
    const color = value === "Positive" ? "green" : value === "Negative" ? "red" : "yellow";
    return `<span class="badge ${color}">${escapeHtml(value)}</span>`;
  }
  if (key === "materiality") {
    const color = value === "High" ? "orange" : value === "Low" ? "green" : "yellow";
    return `<span class="badge ${color}">${escapeHtml(value)}</span>`;
  }
  return escapeHtml(value);
}
