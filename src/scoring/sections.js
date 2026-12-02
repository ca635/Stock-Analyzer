// The 2-3 sentence report shown at the top of the page. It is rebuilt in the browser every
// time the weights change, so the words always match the headline number.

import { CATEGORY_INFO } from "./sectorWeights.js";
import { ratingSignal } from "../utils/format.js";

const lowerFirst = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const stripDot = (s) => String(s || "").replace(/[.\s]+$/, "");

// scoring = result of computeRating(); facts = { bull, bear } text from the server.
export function buildReport({ name, sector, scoring, facts = {} }) {
  const rows = scoring.rows.filter((r) => r.weight > 0 && r.category !== "Data Quality Adjustment");
  const first = `${name || "This stock"} scores ${scoring.ratingScore}/100 (${ratingSignal(scoring.ratingScore)}) when judged as a ${sector || "broad-market"} company.`;
  const sentences = [first];

  if (rows.length >= 2) {
    const sorted = [...rows].sort((a, b) => b.score - a.score);
    const best = sorted[0];
    const worst = sorted[sorted.length - 1];
    if (best.score10 !== worst.score10) {
      sentences.push(
        `Its strongest area is ${CATEGORY_INFO[best.category].short.toLowerCase()} (${best.score10}/10) and its weakest is ${CATEGORY_INFO[worst.category].short.toLowerCase()} (${worst.score10}/10).`
      );
    }
  }

  const bull = stripDot(facts.bull);
  const bear = stripDot(facts.bear);
  if (bull && bear) sentences.push(`On the plus side, ${lowerFirst(bull)}; on the minus side, ${lowerFirst(bear)}.`);
  else if (bull) sentences.push(`On the plus side, ${lowerFirst(bull)}.`);
  else if (bear) sentences.push(`The main concern: ${lowerFirst(bear)}.`);

  return sentences.slice(0, 3).join(" ");
}
