/**
 * Variant evidence from annotations already stored on a VCF row.
 * Computational predictors are not added together. This is not an ACMG class.
 */

export const FREQUENCY_THRESHOLDS = {
  /** Rare enough to be compatible with a dominant disorder. */
  rare: 0.0001,
  /** High for a rare dominant disorder. Carriers of recessive disease can sit above this. */
  dominantCommon: 0.001,
  /** High for a rare recessive disorder as well. */
  recessiveCommon: 0.01,
} as const;

export type EvidenceResult = {
  variant_evidence_score: number;
  variant_evidence_flags: string[];
  variant_evidence_explanation: string;
};

const LOF = ["frameshift", "stop_gained", "stop_lost", "start_lost", "splice_acceptor", "splice_donor", "transcript_ablation"];

/** Same window the classifier uses. Farther into the intron is deep intronic. */
const DEEP_INTRON_BP = 20;

function textOf(value: string | null | undefined): string {
  return (value || "").toLowerCase();
}

function intronOffsetBp(hgvsC: string | null | undefined): number | null {
  const text = (hgvsC || "").trim();
  if (!text) return null;
  let closest: number | null = null;
  for (const match of text.matchAll(/[+-](\d+)/g)) {
    const offset = Number(match[1]);
    if (!Number.isFinite(offset)) continue;
    closest = closest === null ? offset : Math.min(closest, offset);
  }
  return closest;
}

export type SplicePriority = "canonical" | "noncanonical" | "deep_intronic" | "none";

/**
 * Canonical splice is the invariant acceptor or donor (±1 or ±2).
 * A splice-region change, or any intronic change outside those two bases, is
 * not canonical. Beyond 20 bp is deep intronic even when the annotator also
 * calls it frameshift or out of frame.
 */
export function splicePriority(consequence?: string | null, hgvsC?: string | null): SplicePriority {
  const text = textOf(consequence);
  const offset = intronOffsetBp(hgvsC);
  const canonicalTerm = text.includes("splice_acceptor") || text.includes("splice_donor");
  const nearInvariant = offset === 1 || offset === 2;
  if (offset !== null && offset > DEEP_INTRON_BP) return "deep_intronic";
  if (canonicalTerm && (offset === null || nearInvariant)) return "canonical";
  if (text.includes("splice") || (offset !== null && offset > 2)) return "noncanonical";
  if (text.includes("intron")) return "deep_intronic";
  return "none";
}

export function isPredictedLof(consequence: string | null | undefined, hgvsC?: string | null): boolean {
  const splice = splicePriority(consequence, hgvsC);
  if (splice === "noncanonical" || splice === "deep_intronic") return false;
  const text = textOf(consequence);
  return LOF.some(kind => text.includes(kind));
}

export function isMissense(consequence: string | null | undefined): boolean {
  return textOf(consequence).includes("missense");
}

function clinvarBucket(significance: string | null | undefined): "conflict" | "pathogenic" | "benign" | "vus" | "none" {
  const text = textOf(significance);
  if (!text) return "none";
  if (text.includes("conflict")) return "conflict";
  if (/\b(pathogenic|likely pathogenic|likely_pathogenic)\b/.test(text)) return "pathogenic";
  if (/\b(benign|likely benign|likely_benign)\b/.test(text)) return "benign";
  if (text.includes("uncertain") || text.includes("vus")) return "vus";
  return "none";
}

function classificationBucket(significance: string | null | undefined): "pathogenic" | "likely" | "benign" | "likely_benign" | "vus" | null {
  const text = textOf(significance).replace(/_/g, " ").trim();
  if (!text) return null;
  if (text === "likely pathogenic" || text === "lp") return "likely";
  if (text === "pathogenic" || text === "p") return "pathogenic";
  if (text === "likely benign" || text === "lb") return "likely_benign";
  if (text === "benign" || text === "b") return "benign";
  if (text === "vus" || text === "uncertain significance" || text.includes("uncertain")) return "vus";
  return null;
}

export function scoreVariantEvidence(input: {
  consequence?: string | null;
  clinvarSignificance?: string | null;
  populationAf?: number | string | null;
  inheritance?: "AD" | "AR" | "UNKNOWN";
  classification?: string | null;
  hgvsC?: string | null;
}): EvidenceResult {
  const flags: string[] = [];
  const notes: string[] = [];
  const bucket = clinvarBucket(input.clinvarSignificance);
  const classified = classificationBucket(input.classification);
  let score = 30;
  if (classified === "pathogenic" || classified === "likely") {
    score = classified === "pathogenic" ? 96 : 90;
    flags.push(classified === "pathogenic" ? "CLASSIFIED_PATHOGENIC" : "CLASSIFIED_LIKELY_PATHOGENIC");
    notes.push(`Stored classification ${input.classification} raises review priority. This does not create a new ACMG call.`);
  } else if (classified === "benign" || classified === "likely_benign") {
    score = classified === "benign" ? 6 : 14;
    flags.push(classified === "benign" ? "CLASSIFIED_BENIGN" : "CLASSIFIED_LIKELY_BENIGN");
    notes.push(`Stored classification ${input.classification} lowers review priority.`);
  } else if (classified === "vus") {
    score = 48;
    flags.push("CLASSIFIED_VUS");
    notes.push("Stored classification is VUS. The variant stays on the list.");
  } else if (bucket === "pathogenic") {
    score = 88;
    flags.push("KNOWN_PATHOGENIC_VARIANT");
    notes.push(`ClinVar ${input.clinvarSignificance} supports review. This is not an ACMG reclassification.`);
  } else if (bucket === "benign") {
    score = 8;
    flags.push("BENIGN_CLINVAR");
    notes.push(`ClinVar ${input.clinvarSignificance} is strong evidence against priority.`);
  } else if (bucket === "conflict") {
    score = 40;
    flags.push("CONFLICTING_CLINVAR");
    notes.push("ClinVar submissions conflict. Manual review.");
  } else if (bucket === "vus") {
    score = 45;
    notes.push("ClinVar uncertain significance is neutral.");
  } else if (splicePriority(input.consequence, input.hgvsC) === "deep_intronic") {
    score = 18;
    flags.push("DEEP_INTRONIC");
    notes.push(`Deep intronic change (${input.hgvsC || input.consequence}). An out-of-frame label does not raise it to loss of function.`);
  } else if (splicePriority(input.consequence, input.hgvsC) === "noncanonical") {
    score = 28;
    flags.push("NONCANONICAL_SPLICE");
    notes.push(`Non-canonical splice change (${input.hgvsC || input.consequence}). It is not scored as loss of function.`);
  } else if (isPredictedLof(input.consequence, input.hgvsC)) {
    score = 58;
    flags.push("PREDICTED_LOF");
    notes.push(`Predicted loss-of-function consequence (${input.consequence}).`);
  } else if (isMissense(input.consequence)) {
    score = 32;
    notes.push(`Missense consequence (${input.consequence}) without a ClinVar assertion.`);
  } else if (input.consequence) {
    score = 18;
    notes.push(`Consequence ${input.consequence} has limited priority on its own.`);
  } else {
    notes.push("No ClinVar assertion and no consequence.");
  }

  const af =
    input.populationAf === null || input.populationAf === undefined || input.populationAf === ""
      ? null
      : Number(input.populationAf);
  const inheritance = input.inheritance || "UNKNOWN";
  const protectedCall = classified === "pathogenic" || classified === "likely" || bucket === "pathogenic";
  const benignCall = classified === "benign" || classified === "likely_benign" || bucket === "benign";
  if (af === null || !Number.isFinite(af)) {
    flags.push("FREQUENCY_UNKNOWN");
    notes.push("Population frequency is unknown.");
  } else if (af >= FREQUENCY_THRESHOLDS.recessiveCommon) {
    flags.push("COMMON_VARIANT");
    if (!protectedCall) score = Math.min(score, 15);
    notes.push(`Allele frequency ${af} is high for a rare disorder.`);
  } else if (inheritance !== "AR" && af >= FREQUENCY_THRESHOLDS.dominantCommon) {
    flags.push("COMMON_FOR_RARE_DOMINANT_DISEASE");
    if (!protectedCall) score = Math.min(score, 25);
    notes.push(`Allele frequency ${af} is high if the disease is dominant.`);
  } else if (af <= FREQUENCY_THRESHOLDS.rare) {
    flags.push("FREQUENCY_COMPATIBLE");
    if (!benignCall) score = Math.min(100, score + 8);
    notes.push(`Allele frequency ${af} is compatible with a rare disorder.`);
  } else {
    flags.push("FREQUENCY_COMPATIBLE");
    notes.push(`Allele frequency ${af} is not a frequency exclusion.`);
  }

  return {
    variant_evidence_score: Math.max(0, Math.min(100, Math.round(score))),
    variant_evidence_flags: flags,
    variant_evidence_explanation: notes.join(" "),
  };
}
