import type { CurationDocument, CurationScores } from "@shared/curation/document";

type Parsed = Record<string, unknown>;

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "";
}

function pct(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

function formatAf(af: number): string {
  if (af === 0) return "0";
  if (af < 0.0001) return af.toExponential(1);
  return af.toFixed(4);
}

function exonPhrase(doc: CurationDocument): string | null {
  const rank = doc.variant.exon.rank;
  const total = doc.variant.exon.mrnaTotal ?? doc.variant.exon.total;
  if (!rank) return null;
  return total ? `exon ${rank} of ${total}` : `exon ${rank}`;
}

function spliceSite(consequence: string | null): "donor" | "acceptor" | null {
  const value = (consequence || "").toLowerCase();
  if (value.includes("splice_donor")) return "donor";
  if (value.includes("splice_acceptor")) return "acceptor";
  return null;
}

function topSplice(scores: CurationScores): { name: string; value: number } | null {
  const options = [
    { name: "acceptor gain", value: scores.spliceAi.dsAg },
    { name: "acceptor loss", value: scores.spliceAi.dsAl },
    { name: "donor gain", value: scores.spliceAi.dsDg },
    { name: "donor loss", value: scores.spliceAi.dsDl },
  ].filter((item): item is { name: string; value: number } => item.value != null);
  options.sort((a, b) => b.value - a.value);
  return options[0] ?? null;
}

function codingStart(label: string): number | null {
  const match = label.match(/c\.(-?\d+)/i);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/**
 * PVS1 for a 5′ re-initiation under 10% cites variants before the next methionine.
 * A protein coordinate from another transcript does not count. HGMD DM? stays in the
 * catalogue total and is called out separately; it is not pathogenic or likely pathogenic.
 */
function upstreamEvidenceSentence(parsed: Parsed): string | null {
  if (parsed.nmd_escape !== true) return null;
  if (parsed.met_reinitiation !== true && String(parsed.consequence || "") !== "start_lost") return null;
  const lost = num(parsed.nmd_escape_truncation_fraction);
  const nextMet = num(parsed.next_methionine_position);
  if (lost == null || lost <= 0 || lost > 0.1 || nextMet == null || nextMet <= 1) return null;
  const limit = (nextMet - 1) * 3 + 1;
  const hits = parsed.upstream_pathogenic_hits;
  if (!Array.isArray(hits)) return null;
  let clinvar = 0;
  let hgmdDm = 0;
  let hgmdQuestionable = 0;
  for (const hit of hits) {
    if (!hit || typeof hit !== "object") continue;
    const row = hit as Parsed;
    const label = String(row.label || "");
    const start = codingStart(label);
    if (start == null || start < 1 || start >= limit) continue;
    const source = String(row.source || "clinvar").toLowerCase();
    if (source === "hgmd") {
      if (/DM\?/i.test(label)) hgmdQuestionable += 1;
      else hgmdDm += 1;
    } else clinvar += 1;
  }
  const plp = clinvar + hgmdDm;
  const hgmd = hgmdDm + hgmdQuestionable;
  const all = plp + hgmdQuestionable;
  if (!all) return null;
  const head = `NMD is not predicted and ${pct(lost)} of the protein is removed, which is under 10%. `;
  if (!hgmdQuestionable) {
    const parts = [clinvar ? `${clinvar} ClinVar` : null, hgmdDm ? `${hgmdDm} HGMD` : null].filter(Boolean);
    const split = parts.length ? ` (${parts.join(", ")})` : "";
    return `${head}PVS1 uses ${plp} upstream pathogenic or likely pathogenic variant${plp === 1 ? "" : "s"} before the next methionine${split}.`;
  }
  const plpParts = [clinvar ? `${clinvar} ClinVar` : null, hgmdDm ? `${hgmdDm} HGMD` : null].filter(Boolean);
  const plpSplit = plpParts.length ? ` (${plpParts.join(", ")})` : "";
  const questionable = `${hgmdQuestionable} HGMD row${hgmdQuestionable === 1 ? " is" : "s are"} DM?`;
  return `${head}Before the next methionine there are ${all} catalogue variants (${clinvar} ClinVar, ${hgmd} HGMD). PVS1 uses the ${plp} pathogenic or likely pathogenic variant${plp === 1 ? "" : "s"}${plpSplit}; ${questionable}.`;
}

/** PVS1 for an NMD-escape product under 10% cites the downstream P/LP count. Links stay on the list. */
function downstreamEvidenceSentence(parsed: Parsed): string | null {
  if (parsed.nmd_escape !== true) return null;
  const lost = num(parsed.nmd_escape_truncation_fraction);
  if (lost == null || lost <= 0 || lost > 0.1) return null;
  const hits = parsed.downstream_pathogenic_hits;
  if (!Array.isArray(hits) || hits.length === 0) return null;
  let clinvar = 0;
  let hgmd = 0;
  for (const hit of hits) {
    if (!hit || typeof hit !== "object") continue;
    const source = String((hit as Parsed).source || "clinvar").toLowerCase();
    if (source === "hgmd") hgmd += 1;
    else clinvar += 1;
  }
  const n = clinvar + hgmd;
  if (!n) return null;
  const parts = [clinvar ? `${clinvar} ClinVar` : null, hgmd ? `${hgmd} HGMD` : null].filter(Boolean);
  const split = parts.length ? ` (${parts.join(", ")})` : "";
  return `NMD is not predicted and ${pct(lost)} of the protein is removed, which is under 10%. PVS1 uses ${n} downstream pathogenic or likely pathogenic variant${n === 1 ? "" : "s"}${split}.`;
}

/** In-frame exon skip stores its loss on splice_fraction_lost. NMD truncation is 0 when there is no premature stop. */
function reportedProteinLoss(parsed: Parsed): number | null {
  const splice = num(parsed.splice_fraction_lost);
  const trunc = num(parsed.nmd_escape_truncation_fraction);
  if (parsed.splice_is_in_frame === true && splice != null && splice > 0) return splice;
  if (trunc != null && trunc > 0) return trunc;
  if (splice != null && splice > 0) return splice;
  return null;
}

function lossOfFunctionSentence(doc: CurationDocument, parsed: Parsed): string | null {
  const site = spliceSite(doc.variant.consequence);
  const where = exonPhrase(doc);
  const inFrame = parsed.splice_is_in_frame === true;
  const outOfFrame = parsed.splice_is_in_frame === false;
  const protein = text(parsed.exon_skip_predicted_hgvs_p) || text(parsed.hgvs_p) || doc.variant.hgvsP;
  const lost = reportedProteinLoss(parsed);
  const nmd = parsed.nmd_escape === true ? "NMD is not predicted" : parsed.nmd_escape === false ? "NMD is expected" : null;
  const splice = topSplice(doc.scores);
  const spliceBit = splice && splice.value >= 0.2 ? `SpliceAI ${splice.name} ${splice.value.toFixed(2)}` : null;
  const plp = num(parsed.skipped_exon_pathogenic_hit_count);

  if (site && outOfFrame) {
    const head = `Out-of-frame ${site} splice${where ? ` at ${where}` : ""}${spliceBit ? ` (${spliceBit})` : ""}`;
    const change = protein ? ` predicts ${protein}` : "";
    const tail = [lost != null ? `losing ${pct(lost)} of the protein` : null, nmd].filter(Boolean).join(", and ");
    return `${head}${change}${tail ? `, ${tail}` : ""}.`;
  }

  if (site && inFrame) {
    const head = `In-frame ${site} skip${where ? ` of ${where}` : ""}`;
    const amount = lost != null ? `removes ${pct(lost)} of the protein` : "removes part of the protein";
    if (plp && plp > 0) return `${head} ${amount}, and the skipped exon has ${plp} ClinVar pathogenic or likely pathogenic variants.`;
    return `${head} ${amount}.`;
  }

  if (lost != null && lost > 0) {
    const kind = (doc.variant.consequence || "null variant").replace(/_/g, " ");
    return `${kind} removes ${pct(lost)} of the protein${nmd ? `, and ${nmd}` : ""}.`;
  }

  return null;
}

function populationSentence(af: number | null, kind: "rare" | "common" | "frequent"): string | null {
  if (af == null) return null;
  const value = formatAf(af);
  if (kind === "rare") return `gnomAD allele frequency is ${value}, so the variant is absent or extremely rare.`;
  if (kind === "common") return `gnomAD allele frequency is ${value}, which is at least 1%.`;
  return `gnomAD allele frequency is ${value}, which is at least 5%.`;
}

function joinEvidence(parts: string[]): string | null {
  if (!parts.length) return null;
  if (parts.length === 1) return `${parts[0]}.`;
  if (parts.length === 2) return `${parts[0]}, and ${parts[1]}.`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}.`;
}

/** Cite only the predictors that cleared the same cutoffs the scorer uses. */
function computationalSentence(doc: CurationDocument, benign: boolean): string | null {
  const parts: string[] = [];
  const splice = topSplice(doc.scores);
  const cadd = doc.scores.caddPhred;
  const revel = doc.scores.revelScore;
  if (splice && splice.value > 0.5 && !benign) {
    parts.push(`SpliceAI ${splice.name} is ${splice.value.toFixed(2)}, which supports a splice effect`);
  }
  if (splice && splice.value > 0 && splice.value < 0.2 && benign) {
    parts.push(`SpliceAI ${splice.name} is ${splice.value.toFixed(2)}, which does not support a splice effect`);
  }
  if (revel != null && revel >= 0.644 && !benign) {
    parts.push(`REVEL is ${revel.toFixed(3)}, which supports a deleterious effect`);
  }
  if (revel != null && revel > 0 && revel < 0.5 && benign) {
    parts.push(`REVEL is ${revel.toFixed(3)}, which suggests no impact`);
  }
  if (cadd != null && cadd >= 25 && !benign) {
    parts.push(`CADD is ${cadd.toFixed(1)}, which supports a deleterious effect`);
  }
  if (cadd != null && cadd > 0 && cadd < 10 && benign) {
    parts.push(`CADD is ${cadd.toFixed(1)}, which suggests no impact`);
  }
  if (!benign && doc.engine.parsedData.metadome_intolerant === true) {
    parts.push("MetaDome indicates an intolerant residue");
  }
  return joinEvidence(parts);
}

/** One short sentence citing the review finding that satisfied this criterion. */
export function criterionEvidence(doc: CurationDocument, code: string, rationale: string): string {
  const parsed = doc.engine.parsedData;
  const base = code.split("_")[0]?.toUpperCase() ?? code;
  const fallback = rationale.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  if (base === "PVS1" || base === "PM4") {
    const lost = num(parsed.nmd_escape_truncation_fraction);
    const fivePrime =
      parsed.nmd_escape === true &&
      (parsed.met_reinitiation === true || String(parsed.consequence || "") === "start_lost") &&
      lost != null &&
      lost > 0 &&
      lost <= 0.1;
    const sentence =
      (base === "PVS1" ? upstreamEvidenceSentence(parsed) || downstreamEvidenceSentence(parsed) : null) ||
      (fivePrime ? null : lossOfFunctionSentence(doc, parsed)) ||
      fallback;
    const haplo = text(parsed.clingen_haplo_score);
    const clingenReturned = haplo !== "" && haplo.toUpperCase() !== "N/A";
    if (base === "PVS1" && !clingenReturned) {
      return `${sentence.replace(/\.\s*$/, "")}. Mechanism unknown — look up.`;
    }
    return sentence;
  }
  if (base === "PM2") return populationSentence(doc.scores.gnomadAf, "rare") || fallback;
  if (base === "BS1") return populationSentence(doc.scores.gnomadAf, "common") || fallback;
  if (base === "BA1") return populationSentence(doc.scores.gnomadAf, "frequent") || fallback;
  if (base === "PP3") return computationalSentence(doc, false) || fallback;
  if (base === "BP4") return computationalSentence(doc, true) || fallback;
  if (base === "PS1" && doc.variant.hgvsP) return `The same protein change, ${doc.variant.hgvsP}, is already pathogenic.`;
  if (base === "PM5" && doc.variant.hgvsP) return `A different pathogenic missense has been seen at the same residue as ${doc.variant.hgvsP}.`;
  return fallback;
}
