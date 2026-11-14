import { readFile, stat } from "node:fs/promises";
import { diseaseNamePath } from "./diseaseNames";

/**
 * HPO frequency bands. The number is the middle of the band HPO publishes.
 * Obligate is 100%. Excluded is 0%.
 */
const FREQUENCY_BAND: Record<string, number> = {
  "HP:0040280": 1,
  "HP:0040281": 0.895,
  "HP:0040282": 0.545,
  "HP:0040283": 0.17,
  "HP:0040284": 0.025,
  "HP:0040285": 0,
};

/**
 * A listed term with no frequency stays in the frequent band.
 * It still counts, and a documented hallmark outranks it.
 */
export const UNSTATED_TERM_STRENGTH = 0.545;

/** disease id → HPO id → fraction of people with that disease who have the term. */
export type TermStrengthTable = ReadonlyMap<string, ReadonlyMap<string, number>>;

export function frequencyToStrength(raw: string | null | undefined): number | null {
  const text = (raw || "").trim().toUpperCase();
  if (!text) return null;
  const band = FREQUENCY_BAND[text];
  if (band != null) return band;
  const fraction = text.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (fraction) {
    const denominator = Number(fraction[2]);
    if (!Number.isFinite(denominator) || denominator <= 0) return null;
    return clamp(Number(fraction[1]) / denominator);
  }
  const percent = text.match(/^(\d+(?:\.\d+)?)\s*%$/);
  if (percent) return clamp(Number(percent[1]) / 100);
  return null;
}

function clamp(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/** Highest recorded frequency for each disease term. An excluded row does not erase a positive one. */
export function indexTermStrength(text: string): Map<string, Map<string, number>> {
  const table = new Map<string, Map<string, number>>();
  let header: string[] | null = null;
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end).replace(/\r$/, "");
    start = end + 1;
    if (!line || line.charCodeAt(0) === 35) continue;
    const cols = line.split("\t");
    if (!header) {
      header = cols;
      continue;
    }
    const diseaseId = (cols[header.indexOf("database_id")] || "").trim();
    const termId = (cols[header.indexOf("hpo_id")] || "").trim().toUpperCase();
    if (!diseaseId || !termId.startsWith("HP:")) continue;
    const qualifier = (cols[header.indexOf("qualifier")] || "").trim().toUpperCase();
    const frequency = cols[header.indexOf("frequency")] || "";
    const excluded = qualifier === "NOT" || frequencyToStrength(frequency) === 0;
    const strength = excluded ? 0 : frequencyToStrength(frequency);
    if (strength == null) continue;
    let terms = table.get(diseaseId);
    if (!terms) {
      terms = new Map();
      table.set(diseaseId, terms);
    }
    const previous = terms.get(termId);
    if (previous == null || strength > previous) terms.set(termId, strength);
  }
  return table;
}

/** Strength of this term in this disease. Missing annotations use the frequent band when a table is loaded. */
export function termDiseaseStrength(
  table: TermStrengthTable | undefined,
  diseaseId: string,
  termId: string
): number {
  if (!table) return 1;
  const value = table.get(diseaseId)?.get(termId.toUpperCase());
  return value == null ? UNSTATED_TERM_STRENGTH : value;
}

type Cache = { file: string; mtimeMs: number; table: TermStrengthTable };
let cache: Cache | null = null;

export async function loadTermStrength(): Promise<TermStrengthTable | null> {
  const file = diseaseNamePath();
  try {
    const info = await stat(file);
    if (cache && cache.file === file && cache.mtimeMs === info.mtimeMs) return cache.table;
    const table = indexTermStrength(await readFile(file, "utf8"));
    cache = { file, mtimeMs: info.mtimeMs, table };
    return table;
  } catch {
    return null;
  }
}
