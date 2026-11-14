import type { DiseasePhenotype, HpoIndex } from "../hpoGenes";
import type { OmimAssociation, OmimMode } from "../omimCatalog";
import type { ClinGenDosage } from "./clingenDosage";
import { scoreMechanism, type MechanismResult } from "./mechanism";
import type { HpoOntology } from "./ontology";
import { scoreDiseasePhenotype } from "./phenotype";
import type { TermStrengthTable } from "./termStrength";
import { scoreVariantEvidence } from "./variantEvidence";
import { PRIORITIZATION_ALGORITHM_VERSION, PRIORITIZATION_WEIGHTS } from "./weights";

export const PRIORITY_DISCLAIMER =
  "Priority score is intended to assist variant review and does not represent an ACMG classification or probability of pathogenicity.";

export type CandidateVariant = {
  gene: string;
  hgvsC?: string | null;
  hgvsP?: string | null;
  consequence?: string | null;
  zygosity?: string | null;
  populationAf?: number | string | null;
  clinvarSignificance?: string | null;
  classification?: string | null;
  chromosome?: string | null;
};

export type RankedHypothesis = {
  rank: number;
  gene: string;
  disease: string;
  disease_id: string;
  inheritance: string;
  mechanism_call: string;
  candidate_genotype: {
    variants: { hgvs_c: string; hgvs_p: string; zygosity: string; consequence: string }[];
  };
  scores: {
    phenotype: number;
    variant_evidence: number;
    inheritance: number;
    mechanism: number | null;
    gene_disease_validity: number | null;
    overall_priority: number;
  };
  flags: string[];
  explanation: {
    phenotype: string;
    variant: string;
    inheritance: string;
    mechanism: string;
    gene_disease_validity: string;
  };
};

export type PrioritizationResult = {
  disclaimer: string;
  algorithmVersion: string;
  hypotheses: RankedHypothesis[];
};

type Weights = typeof PRIORITIZATION_WEIGHTS;

function zygosityKind(raw: string | null | undefined): "het" | "hom" | "hemi" | "unknown" {
  const value = (raw || "").trim().toLowerCase();
  if (!value || value === "." || value === "./." || value === ".|.") return "unknown";
  if (value.includes("hemi")) return "hemi";
  if (value.includes("homo") || value === "1/1" || value === "1|1") return "hom";
  if (value.includes("hetero") || value === "0/1" || value === "0|1" || value === "1/0" || value === "1|0") return "het";
  return "unknown";
}

type InheritanceKind = "recessive" | "dominant" | "mixed" | "xlinked" | "unknown";

function inheritancePlan(modes: readonly OmimMode[], diseaseId: string): {
  label: string;
  kind: InheritanceKind;
  source: string;
  evidence: "AD" | "AR" | "UNKNOWN";
} {
  const named = diseaseId || "this disease";
  const dominant = modes.includes("AD") || modes.includes("XLD");
  const recessive = modes.includes("AR") || modes.includes("XLR");
  if (dominant && recessive) {
    return {
      label: "AD/AR",
      kind: "mixed",
      source: `OMIM lists both dominant and recessive inheritance for ${named}.`,
      evidence: "AD",
    };
  }
  if (modes.includes("XLR")) {
    return {
      label: "X-linked recessive",
      kind: "recessive",
      source: `OMIM lists X-linked recessive inheritance for ${named}.`,
      evidence: "AR",
    };
  }
  if (modes.includes("AR")) {
    return {
      label: "AR",
      kind: "recessive",
      source: `OMIM lists autosomal recessive inheritance for ${named}.`,
      evidence: "AR",
    };
  }
  if (modes.includes("XLD")) {
    return {
      label: "X-linked dominant",
      kind: "dominant",
      source: `OMIM lists X-linked dominant inheritance for ${named}.`,
      evidence: "AD",
    };
  }
  if (modes.includes("AD")) {
    return {
      label: "AD",
      kind: "dominant",
      source: `OMIM lists autosomal dominant inheritance for ${named}.`,
      evidence: "AD",
    };
  }
  if (modes.includes("XL")) {
    return {
      label: "X-linked",
      kind: "xlinked",
      source: `OMIM lists X-linked inheritance for ${named}.`,
      evidence: "AD",
    };
  }
  return {
    label: "unknown",
    kind: "unknown",
    source: `OMIM does not list inheritance for ${named}.`,
    evidence: "UNKNOWN",
  };
}

function modesForDisease(
  catalog: Map<string, OmimAssociation[]> | undefined,
  gene: string,
  diseaseId: string,
  equivalents?: ReadonlyMap<string, readonly string[]>
): OmimMode[] {
  if (!catalog) return [];
  const asked = diseaseId.toUpperCase();
  const omimIds = new Set<string>();
  if (asked.startsWith("OMIM:")) omimIds.add(asked.slice(5));
  for (const linked of equivalents?.get(asked) || []) {
    if (linked.startsWith("OMIM:")) omimIds.add(linked.slice(5));
  }
  if (!omimIds.size) return [];
  const modes: OmimMode[] = [];
  for (const row of catalog.get(gene) || []) {
    if (!omimIds.has(row.omimId)) continue;
    for (const mode of row.modes) {
      if (!modes.includes(mode)) modes.push(mode);
    }
  }
  return modes;
}

function round(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function overallScore(
  scores: { phenotype: number; variant: number; inheritance: number; mechanism: number | null; validity: number | null },
  weights: Weights
): number {
  const parts: { weight: number; score: number }[] = [
    { weight: weights.phenotype, score: scores.phenotype },
    { weight: weights.variantEvidence, score: scores.variant },
    { weight: weights.inheritance, score: scores.inheritance },
  ];
  if (scores.mechanism !== null) parts.push({ weight: weights.mechanism, score: scores.mechanism });
  if (scores.validity !== null) parts.push({ weight: weights.geneDiseaseValidity, score: scores.validity });
  const denom = parts.reduce((sum, part) => sum + part.weight, 0);
  if (denom <= 0) return 0;
  return round(parts.reduce((sum, part) => sum + part.weight * part.score, 0) / denom);
}

function shownVariant(variant: CandidateVariant) {
  return {
    hgvs_c: variant.hgvsC || "",
    hgvs_p: variant.hgvsP || "",
    zygosity: variant.zygosity || "",
    consequence: variant.consequence || "",
  };
}

type Genotype = {
  variants: CandidateVariant[];
  inheritance: string;
  inheritanceScore: number;
  inheritanceFlags: string[];
  inheritanceExplanation: string;
};

function genotypesFor(variants: CandidateVariant[], plan: ReturnType<typeof inheritancePlan>): Genotype[] {
  const hets = variants.filter(variant => zygosityKind(variant.zygosity) === "het");
  const homs = variants.filter(variant => {
    const kind = zygosityKind(variant.zygosity);
    return kind === "hom" || kind === "hemi";
  });
  if (plan.kind === "dominant") {
    return [{
      variants,
      inheritance: plan.label,
      inheritanceScore: 85,
      inheritanceFlags: [],
      inheritanceExplanation: `${plan.source} A heterozygous variant is compatible.`,
    }];
  }
  if (plan.kind === "mixed") {
    return [{
      variants,
      inheritance: plan.label,
      inheritanceScore: 75,
      inheritanceFlags: ["MIXED_INHERITANCE"],
      inheritanceExplanation: `${plan.source} A heterozygous variant stays compatible with the dominant listing.`,
    }];
  }
  if (plan.kind === "xlinked") {
    return [{
      variants,
      inheritance: plan.label,
      inheritanceScore: homs.length ? 90 : 70,
      inheritanceFlags: [],
      inheritanceExplanation: `${plan.source} The VCF does not show whether a heterozygous variant is the affected genotype.`,
    }];
  }
  if (plan.kind === "recessive") {
    const built: Genotype[] = [];
    if (homs.length) {
      built.push({
        variants: homs,
        inheritance: plan.label,
        inheritanceScore: 90,
        inheritanceFlags: [],
        inheritanceExplanation: `${plan.source} Homozygous or hemizygous genotype is compatible.`,
      });
    }
    if (hets.length >= 2) {
      built.push({
        variants: hets,
        inheritance: plan.label,
        inheritanceScore: 60,
        inheritanceFlags: ["PHASE_UNKNOWN"],
        inheritanceExplanation: `${plan.source} Two heterozygous variants could be compound heterozygous. Phase is unknown, so they are not treated as in trans.`,
      });
    } else if (hets.length === 1 && !homs.length) {
      built.push({
        variants: hets,
        inheritance: plan.label,
        inheritanceScore: 25,
        inheritanceFlags: ["SINGLE_VARIANT_IN_RECESSIVE_GENE"],
        inheritanceExplanation: `${plan.source} One heterozygous variant does not complete a recessive genotype. It stays on the list.`,
      });
    }
    if (built.length) return built;
  }
  const flags = ["INHERITANCE_UNKNOWN"];
  if (hets.length >= 2) flags.push("PHASE_UNKNOWN");
  return [{
    variants,
    inheritance: "unknown",
    inheritanceScore: 50,
    inheritanceFlags: flags,
    inheritanceExplanation: hets.length >= 2
      ? `${plan.source} The heterozygous variants are listed together and phase is unknown.`
      : `${plan.source} A heterozygous variant is allowed, and an inherited variant is not penalized.`,
  }];
}

function mean(values: number[]): number {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function bestMechanism(results: MechanismResult[]): MechanismResult {
  const empty: MechanismResult = {
    mechanism_score: null,
    mechanism_status: "UNKNOWN",
    mechanism_call: "",
    mechanism_explanation: "No ClinGen dosage row for this gene.",
    flags: [],
  };
  return results.reduce((best, item) => {
    if ((item.mechanism_score ?? -1) > (best.mechanism_score ?? -1)) return item;
    return best;
  }, results[0] ?? empty);
}

export function prioritizeCandidates(input: {
  patientHpoIds: readonly string[];
  hpo: HpoIndex;
  variants: readonly CandidateVariant[];
  clingen?: Map<string, ClinGenDosage>;
  ontology?: HpoOntology;
  weights?: Weights;
  omim?: Map<string, OmimAssociation[]>;
  mondoEquivalents?: ReadonlyMap<string, readonly string[]>;
  termStrength?: TermStrengthTable;
}): PrioritizationResult {
  const weights = input.weights || PRIORITIZATION_WEIGHTS;
  const byGene = new Map<string, CandidateVariant[]>();
  for (const variant of input.variants) {
    const gene = variant.gene.trim().toUpperCase();
    if (!gene) continue;
    const list = byGene.get(gene);
    if (list) list.push(variant);
    else byGene.set(gene, [variant]);
  }

  const drafts: Omit<RankedHypothesis, "rank">[] = [];
  for (const [gene, variants] of byGene) {
    const profiles = input.hpo.diseasesByGene.get(gene) || [
      { gene, diseaseId: "", terms: [] } satisfies DiseasePhenotype,
    ];
    for (const profile of profiles) {
      const dosage = input.clingen?.get(gene);
      const plan = inheritancePlan(
        modesForDisease(input.omim, gene, profile.diseaseId, input.mondoEquivalents),
        profile.diseaseId
      );
      const phenotype = scoreDiseasePhenotype(
        input.hpo,
        profile,
        input.patientHpoIds,
        input.ontology,
        input.termStrength
      );
      for (const genotype of genotypesFor(variants, plan)) {
        const evidence = genotype.variants.map(variant =>
          scoreVariantEvidence({
            consequence: variant.consequence,
            clinvarSignificance: variant.clinvarSignificance,
            populationAf: variant.populationAf,
            inheritance: plan.evidence,
            classification: variant.classification,
            hgvsC: variant.hgvsC,
          })
        );
        const evidenceScores = evidence.map(item => item.variant_evidence_score);
        const benign = evidence.some(item =>
          item.variant_evidence_flags.some(flag =>
            flag === "BENIGN_CLINVAR" || flag === "CLASSIFIED_BENIGN" || flag === "CLASSIFIED_LIKELY_BENIGN"
          )
        );
        const variantScore = round(benign ? Math.min(...evidenceScores) : mean(evidenceScores));
        const mechanism = bestMechanism(
          genotype.variants.map(variant =>
            scoreMechanism(
              dosage,
              profile.diseaseId,
              variant.consequence,
              input.mondoEquivalents,
              variant.hgvsC
            )
          )
        );
        const flags = Array.from(new Set([
          ...genotype.inheritanceFlags,
          ...evidence.flatMap(item => item.variant_evidence_flags),
          ...mechanism.flags,
          "NO_CLINGEN_VALIDITY",
        ])).sort();
        const scores = {
          phenotype: phenotype.phenotype_score,
          variant: variantScore,
          inheritance: genotype.inheritanceScore,
          mechanism: mechanism.mechanism_score,
          validity: null,
        };
        drafts.push({
          gene,
          disease: profile.diseaseId || "",
          disease_id: profile.diseaseId || "",
          inheritance: genotype.inheritance,
          mechanism_call: mechanism.mechanism_call,
          candidate_genotype: { variants: genotype.variants.map(shownVariant) },
          scores: {
            phenotype: scores.phenotype,
            variant_evidence: scores.variant,
            inheritance: scores.inheritance,
            mechanism: scores.mechanism,
            gene_disease_validity: scores.validity,
            overall_priority: overallScore(scores, weights),
          },
          flags,
          explanation: {
            phenotype: phenotype.explanation,
            variant: evidence.map(item => item.variant_evidence_explanation).join(" "),
            inheritance: genotype.inheritanceExplanation,
            mechanism: mechanism.mechanism_explanation,
            gene_disease_validity: "No ClinGen gene-disease validity file is loaded. Limited genes are not removed.",
          },
        });
      }
    }
  }

  drafts.sort(
    (a, b) =>
      b.scores.overall_priority - a.scores.overall_priority ||
      b.scores.phenotype - a.scores.phenotype ||
      a.gene.localeCompare(b.gene) ||
      a.disease_id.localeCompare(b.disease_id)
  );
  return {
    disclaimer: PRIORITY_DISCLAIMER,
    algorithmVersion: PRIORITIZATION_ALGORITHM_VERSION,
    hypotheses: drafts.map((row, index) => ({ ...row, rank: index + 1 })),
  };
}

export function variantScoreKey(gene: string, hgvsC?: string | null, hgvsP?: string | null): string {
  return `${gene.trim().toUpperCase()}|${(hgvsC || "").trim()}|${(hgvsP || "").trim()}`;
}

/** Highest overall priority for each variant. Hypotheses are already ranked high to low. */
export function bestVariantScores(hypotheses: readonly RankedHypothesis[]): {
  gene: string;
  hgvsC: string;
  hgvsP: string;
  score: number;
  diseaseId: string;
  disease: string;
}[] {
  const best = new Map<string, {
    gene: string;
    hgvsC: string;
    hgvsP: string;
    score: number;
    diseaseId: string;
    disease: string;
  }>();
  for (const row of hypotheses) {
    for (const variant of row.candidate_genotype.variants) {
      const key = variantScoreKey(row.gene, variant.hgvs_c, variant.hgvs_p);
      if (best.has(key)) continue;
      best.set(key, {
        gene: row.gene,
        hgvsC: variant.hgvs_c,
        hgvsP: variant.hgvs_p,
        score: row.scores.overall_priority,
        diseaseId: row.disease_id,
        disease: row.disease || row.disease_id,
      });
    }
  }
  return Array.from(best.values());
}
