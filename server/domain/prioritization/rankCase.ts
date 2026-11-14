import { genesForTerms, loadHpoIndex, type HpoIndex } from "../hpoGenes";
import { loadOmimCatalog } from "../omimCatalog";
import { diseaseLabel, loadDiseaseNames, omimDiseaseName } from "./diseaseNames";
import { loadTermStrength } from "./termStrength";
import { loadMondoEquivalents } from "./mondoXref";
import {
  bestVariantScores,
  prioritizeCandidates,
  type CandidateVariant,
  type PrioritizationResult,
  type RankedHypothesis,
} from "./prioritize";
import { loadPriorityDosage, loadPriorityOntology } from "./references";

/** Rows returned to the workbench. The rest stay ranked and are not deleted. */
export const PRIORITY_ROW_LIMIT = 40;

/** Stored variants ranked in one request. Above this, the case is still listed with a warning. */
const VARIANT_LIMIT = 20_000;

export function patientHpoIds(index: HpoIndex, phenotypeText: string | null | undefined): string[] {
  const { matches } = genesForTerms(index, phenotypeText || "");
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const match of matches) {
    if (seen.has(match.id)) continue;
    seen.add(match.id);
    ids.push(match.id);
  }
  return ids;
}

export type CasePriority = PrioritizationResult & {
  patientHpoIds: string[];
  total: number;
  shown: number;
  warnings: string[];
  hypotheses: RankedHypothesis[];
  variantScores: ReturnType<typeof bestVariantScores>;
};

export async function rankStoredCase(input: {
  phenotypeText: string | null;
  variants: readonly CandidateVariant[];
}): Promise<CasePriority> {
  const hpo = await loadHpoIndex();
  if (!hpo) {
    throw new Error("The HPO gene table is not available, so this case cannot be ranked.");
  }
  const warnings: string[] = [];
  const ontology = await loadPriorityOntology();
  if (!ontology) warnings.push("The HPO parent-child file is not loaded. Exact phenotype terms still score.");
  const clingen = await loadPriorityDosage();
  if (!clingen) warnings.push("The ClinGen dosage file is not loaded. Mechanism scores stay empty.");
  const mondoEquivalents = await loadMondoEquivalents();
  if (clingen && mondoEquivalents.size === 0) {
    warnings.push("ClinGen diseases are not linked to OMIM, so the haploinsufficiency score stays off OMIM rows.");
  }
  const omim = await loadOmimCatalog();
  const diseaseNames = await loadDiseaseNames();
  if (diseaseNames.size === 0) {
    warnings.push("Disease names are not loaded. The disease column shows the identifier.");
  }
  const termStrength = await loadTermStrength();
  if (!termStrength) {
    warnings.push("Disease term frequencies are not loaded. Phenotype matches use specificity only.");
  }
  const patientTerms = patientHpoIds(hpo, input.phenotypeText);
  if (!patientTerms.length) {
    warnings.push("This case has no recognized HPO terms, so every phenotype score is 0.");
  }
  const withGene = input.variants.filter(variant => variant.gene.trim());
  const rankedVariants = withGene.slice(0, VARIANT_LIMIT);
  if (withGene.length > VARIANT_LIMIT) {
    warnings.push(`Only the first ${VARIANT_LIMIT.toLocaleString()} variants were ranked.`);
  }
  const result = prioritizeCandidates({
    patientHpoIds: patientTerms,
    hpo,
    variants: rankedVariants,
    clingen: clingen || undefined,
    ontology: ontology || undefined,
    omim,
    mondoEquivalents,
    termStrength: termStrength || undefined,
  });
  const named = result.hypotheses.map(row => ({
    ...row,
    disease: diseaseLabel(
      row.disease_id,
      diseaseNames,
      omimDiseaseName(omim, row.gene, row.disease_id)
    ),
  }));
  const hypotheses = named.slice(0, PRIORITY_ROW_LIMIT);
  return {
    disclaimer: result.disclaimer,
    algorithmVersion: result.algorithmVersion,
    patientHpoIds: patientTerms,
    total: named.length,
    shown: hypotheses.length,
    warnings,
    hypotheses,
    variantScores: bestVariantScores(named),
  };
}
