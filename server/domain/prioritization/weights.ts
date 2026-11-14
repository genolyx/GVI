/**
 * Initial testing weights for the case prioritization score.
 *
 * The score orders gene-disease-genotype hypotheses for review. It is not an
 * ACMG classification and it is not a probability of pathogenicity.
 *
 * Change these numbers here. The ranking formula reads this object.
 */
export const PRIORITIZATION_WEIGHTS = {
  phenotype: 0.35,
  variantEvidence: 0.3,
  inheritance: 0.15,
  mechanism: 0.15,
  geneDiseaseValidity: 0.05,
} as const;

export const PRIORITIZATION_ALGORITHM_VERSION = "0.1.0";

export function weightsSumToOne(weights: {
  phenotype: number;
  variantEvidence: number;
  inheritance: number;
  mechanism: number;
  geneDiseaseValidity: number;
}): boolean {
  const total =
    weights.phenotype +
    weights.variantEvidence +
    weights.inheritance +
    weights.mechanism +
    weights.geneDiseaseValidity;
  return Math.abs(total - 1) < 1e-9;
}
