// Per-firm analyst actions (from Yahoo Finance's rating history): which bank or broker
// said what, when, and at what price target. These drive the "12-month forecast"
// widget so the highest / lowest / average targets are all computed from the same set
// of named firms, and the firm behind each extreme can be shown.

const DAY = 86_400_000;
const finite = Number.isFinite;

const ACTION_LABEL = { up: "Upgrade", down: "Downgrade", main: "Maintains", reit: "Reiterates", init: "Initiates" };

// Raw Yahoo history entries -> clean, newest-first records.
export function normalizeFirmActions(history) {
  return (Array.isArray(history) ? history : [])
    .map((h) => {
      const t = Number(h.epochGradeDate) * 1000;
      const target = Number(h.currentPriceTarget);
      const prior = Number(h.priorPriceTarget);
      return {
        firm: String(h.firm || "").trim(),
        t,
        date: finite(t) ? new Date(t).toISOString().slice(0, 10) : "",
        action: h.action || "",
        targetAction: h.priceTargetAction || "",
        from: h.fromGrade || "",
        to: h.toGrade || "",
        target: finite(target) && target > 0 ? target : null,
        prior: finite(prior) && prior > 0 ? prior : null,
      };
    })
    .filter((r) => r.firm && finite(r.t))
    .sort((a, b) => b.t - a.t)
    .slice(0, 150);
}

// Latest target per firm inside a recent window. Needs at least 5 firms to be
// meaningful; widens from 90 to 180 days once if the first window is thin.
export function summarizeFirmTargets(actions, now = Date.now()) {
  for (const windowDays of [90, 180]) {
    const cutoff = now - windowDays * DAY;
    const latest = new Map();
    for (const r of actions || []) {
      if (r.t < cutoff || r.target === null) continue;
      const key = r.firm.toLowerCase();
      if (!latest.has(key)) latest.set(key, r); // actions are newest-first
    }
    const targets = [...latest.values()];
    if (targets.length < 5) continue;

    const values = targets.map((r) => r.target).sort((a, b) => a - b);
    const high = targets.reduce((best, r) => (r.target > best.target ? r : best), targets[0]);
    const low = targets.reduce((best, r) => (r.target < best.target ? r : best), targets[0]);
    const mid = Math.floor(values.length / 2);
    return {
      count: targets.length,
      windowDays,
      mean: values.reduce((s, v) => s + v, 0) / values.length,
      median: values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2,
      high: { value: high.target, firm: high.firm, date: high.date },
      low: { value: low.target, firm: low.firm, date: low.date },
    };
  }
  return null;
}

export function actionLabel(action, targetAction) {
  const base = ACTION_LABEL[action] || "Rating";
  const t = String(targetAction || "").toLowerCase();
  const tail = t.startsWith("raise") ? "raises target" : t.startsWith("lower") ? "lowers target" : t.startsWith("announce") ? "sets target" : "";
  return tail ? `${base}, ${tail}` : base;
}

// Colour for a firm's rating: bullish ratings green, bearish red, neutral/other yellow.
export function ratingFlag(grade) {
  const g = String(grade || "").toLowerCase();
  if (!g) return "neutral";
  if (/(strong buy|buy|overweight|outperform|positive|accumulate|add|long-term buy|top pick|conviction)/.test(g)) return "green";
  if (/(sell|underweight|underperform|negative|reduce)/.test(g)) return "red";
  return "yellow";
}
