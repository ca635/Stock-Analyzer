export function scoreColor(score) {
  if (score >= 80) return "green";
  if (score >= 65) return "green";
  if (score >= 50) return "yellow";
  if (score >= 35) return "orange";
  return "red";
}

export function confidenceColor(score) {
  if (score >= 85) return "green";
  if (score >= 70) return "green";
  if (score >= 50) return "yellow";
  return "red";
}

export function ratingSignal(score) {
  if (score >= 80) return "Buy";
  if (score >= 60) return "Hold";
  if (score >= 35) return "Follow / Watchlist";
  return "Sell";
}

export function colorValue(color) {
  return {
    green: "#2f8f5b",
    yellow: "#b68a19",
    orange: "#c46f2d",
    red: "#b13d3d",
  }[color] || "#2f8f5b";
}

export function escapeHtml(value) {
  return String(value ?? "N/A")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function nowLabel() {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date());
}
