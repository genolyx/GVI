import type { DiseasePhenotype, HpoIndex } from "../hpoGenes";
import type { HpoOntology } from "./ontology";
import { ancestorDistance } from "./ontology";
import { termDiseaseStrength, type TermStrengthTable } from "./termStrength";

export type PhenotypeTerm = {
  id: string;
  name: string;
  /** -log2 share of gene-disease profiles that list this term. Higher is more specific. */
  information: number;
};

export type RelatedPhenotypeMatch = {
  patient: PhenotypeTerm;
  diseaseTerm: PhenotypeTerm;
  /** Parent-child from hp.obo, or a shared word when the ontology has no link. */
  relation: "parent" | "name";
};

export type PhenotypeSimilarity = {
  gene: string;
  diseaseId: string;
  phenotype_score: number;
  exact: PhenotypeTerm[];
  related: RelatedPhenotypeMatch[];
  highlyInformative: PhenotypeTerm[];
  unmatchedPatient: PhenotypeTerm[];
  unreportedDisease: PhenotypeTerm[];
  explanation: string;
};

const NAME_WEIGHT = 0.5;
const PARENT_WEIGHT = 0.75;
const UNREPORTED_LIMIT = 8;
/**
 * A full phenotype score needs this much matched evidence, measured in
 * disease-private terms. One shared term such as Seizure cannot fill it.
 */
export const PHENOTYPE_TERMS_FOR_FULL_SCORE = 3;

function informationContent(index: HpoIndex, termId: string): number {
  const profiles = index.diseaseProfileCount;
  const listed = index.termDiseaseCount.get(termId) ?? 0;
  if (profiles <= 0 || listed <= 0) return 1;
  return -Math.log2(listed / profiles);
}

function termOf(index: HpoIndex, id: string, name: string): PhenotypeTerm {
  return { id, name: name || id, information: round3(informationContent(index, id)) };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function normalizeLabel(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** One label contains the other as a whole word. This is not an HPO parent-child link. */
export function labelsAreRelated(left: string, right: string): boolean {
  const a = normalizeLabel(left);
  const b = normalizeLabel(right);
  if (!a || !b || a === b) return false;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length < 4) return false;
  const escaped = shorter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^| )${escaped}(?: |$)`).test(longer);
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function listTerms(terms: PhenotypeTerm[]): string {
  if (!terms.length) return "none";
  return terms.map(term => `${term.name} (${term.id})`).join("; ");
}

/** Information content of a term listed on one disease profile. */
function privateTermInformation(profileCount: number): number {
  if (profileCount <= 1) return 1;
  return Math.log2(profileCount);
}

/**
 * Compare one patient HPO set with one gene-disease profile from phenotype_to_genes.
 *
 * The score is the specificity of the matched patient terms, scaled by how often
 * the disease has each term. A term listed on many diseases adds little, so one
 * shared panel term cannot score 100. A hallmark frequency adds more than an
 * occasional finding of the same specificity. Each additional match adds its
 * own weight until three disease-private hallmark terms would reach 100.
 *
 * Exact HPO ids carry full information content. A parent or child in hp.obo
 * counts at three quarters. A name that contains the other as a whole word
 * counts at half weight, and only when the ontology did not already link them.
 * A patient term already covered by an exact parent or child adds no further
 * weight. Disease terms the patient did not report are listed and do not
 * lower the score.
 */
export function scoreDiseasePhenotype(
  index: HpoIndex,
  profile: DiseasePhenotype,
  patientTermIds: readonly string[],
  ontology?: HpoOntology,
  termStrength?: TermStrengthTable
): PhenotypeSimilarity {
  const patientIds = Array.from(
    new Set(patientTermIds.map(id => id.trim().toUpperCase()).filter(id => id.startsWith("HP:")))
  );
  const patient = patientIds.map(id => {
    const name = index.labels.find(label => label.id === id)?.name || id;
    return termOf(index, id, name);
  });
  const diseaseTerms = profile.terms.map(term => termOf(index, term.id, term.name));
  const diseaseById = new Map(diseaseTerms.map(term => [term.id, term]));

  const exact = patient.filter(term => diseaseById.has(term.id));
  const exactIds = new Set(exact.map(term => term.id));
  const usedDisease = new Set(exactIds);
  const related: RelatedPhenotypeMatch[] = [];

  for (const term of patient) {
    if (exactIds.has(term.id)) continue;
    const covered = exact.some(hit =>
      ontology ? ancestorDistance(ontology, term.id, hit.id) !== null : false
    );
    if (covered) continue;
    let best: { term: PhenotypeTerm; relation: "parent" | "name" } | null = null;
    for (const diseaseTerm of diseaseTerms) {
      if (usedDisease.has(diseaseTerm.id)) continue;
      const linked = ontology ? ancestorDistance(ontology, term.id, diseaseTerm.id) !== null : false;
      const named = labelsAreRelated(term.name, diseaseTerm.name);
      if (!linked && !named) continue;
      const relation = linked ? "parent" : "name";
      if (
        !best ||
        (relation === "parent" && best.relation === "name") ||
        (relation === best.relation && diseaseTerm.information > best.term.information)
      ) {
        best = { term: diseaseTerm, relation };
      }
    }
    if (!best) continue;
    usedDisease.add(best.term.id);
    related.push({ patient: term, diseaseTerm: best.term, relation: best.relation });
  }

  const matchedIds = new Set([
    ...exactIds,
    ...related.map(match => match.patient.id),
  ]);
  const unmatchedPatient = patient.filter(term => !matchedIds.has(term.id));
  const matchedInformation =
    exact.reduce(
      (sum, term) => sum + term.information * termDiseaseStrength(termStrength, profile.diseaseId, term.id),
      0
    ) +
    related.reduce(
      (sum, match) =>
        sum +
        (match.relation === "parent" ? PARENT_WEIGHT : NAME_WEIGHT) *
          match.patient.information *
          termDiseaseStrength(termStrength, profile.diseaseId, match.diseaseTerm.id),
      0
    );
  const fullScoreInformation = PHENOTYPE_TERMS_FOR_FULL_SCORE * privateTermInformation(index.diseaseProfileCount);
  const phenotype_score =
    patient.length === 0 || matchedInformation <= 0 || fullScoreInformation <= 0
      ? 0
      : Math.max(0, Math.min(100, Math.round((100 * matchedInformation) / fullScoreInformation)));

  const informativeCut = median(patient.map(term => term.information));
  const highlyInformative = exact.filter(term => term.information >= informativeCut && patient.length > 1);
  const unreportedDisease = diseaseTerms
    .filter(term => !usedDisease.has(term.id))
    .sort((a, b) => b.information - a.information || a.name.localeCompare(b.name))
    .slice(0, UNREPORTED_LIMIT);

  const diseaseLabel = profile.diseaseId || "disease id not in the HPO table";
  const explanation = [
    `${profile.gene} ${diseaseLabel}: phenotype score ${phenotype_score}.`,
    `Exact matches: ${listTerms(exact)}.`,
    `Related matches: ${
      related.length
        ? related
            .map(match =>
              match.relation === "parent"
                ? `${match.patient.name} is a parent or child of ${match.diseaseTerm.name}`
                : `${match.patient.name} ~ ${match.diseaseTerm.name} (not ontology parents)`
            )
            .join("; ")
        : "none"
    }.`,
    `Highly informative exact matches: ${listTerms(highlyInformative)}.`,
    `Patient terms not matched: ${listTerms(unmatchedPatient)}.`,
    `Disease terms not reported, not used as a penalty: ${listTerms(unreportedDisease)}.`,
  ].join(" ");

  return {
    gene: profile.gene,
    diseaseId: profile.diseaseId,
    phenotype_score,
    exact,
    related,
    highlyInformative,
    unmatchedPatient,
    unreportedDisease,
    explanation,
  };
}

/** Score every disease profile for the genes that survived HPO filtering. */
export function scoreDiseasesForGenes(
  index: HpoIndex,
  genes: Iterable<string>,
  patientTermIds: readonly string[],
  ontology?: HpoOntology,
  termStrength?: TermStrengthTable
): PhenotypeSimilarity[] {
  const scored: PhenotypeSimilarity[] = [];
  for (const gene of genes) {
    const profiles = index.diseasesByGene.get(gene.toUpperCase()) || [];
    for (const profile of profiles) {
      scored.push(scoreDiseasePhenotype(index, profile, patientTermIds, ontology, termStrength));
    }
  }
  scored.sort(
    (a, b) =>
      b.phenotype_score - a.phenotype_score ||
      a.gene.localeCompare(b.gene) ||
      a.diseaseId.localeCompare(b.diseaseId)
  );
  return scored;
}
