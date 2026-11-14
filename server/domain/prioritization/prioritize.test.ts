import { describe, expect, it } from "vitest";
import { indexClinGenDosage } from "./clingenDosage";
import { parseHpObo } from "./ontology";
import { indexPhenotypeToGenes } from "../hpoGenes";
import type { OmimAssociation } from "../omimCatalog";
import { PRIORITY_DISCLAIMER, bestVariantScores, prioritizeCandidates } from "./prioritize";

const HPO = [
  "hpo_id\thpo_name\tncbi_gene_id\tgene_symbol\tdisease_id",
  "HP:0001250\tSeizure\t9\tRET\tMONDO:0007723",
  "HP:0002251\tAganglionic megacolon\t9\tRET\tMONDO:0007723",
  "HP:0002668\tParaganglioma\t9\tRET\tOMIM:171400",
  "HP:0001250\tSeizure\t1\tSCN1A\tOMIM:607208",
].join("\n");

const CLINGEN = [
  "#Gene Symbol\tGene ID\tcytoBand\tGenomic Location\tHaploinsufficiency Score\tHaploinsufficiency Description\tHaploinsufficiency PMID1\tHaploinsufficiency PMID2\tHaploinsufficiency PMID3\tHaploinsufficiency PMID4\tHaploinsufficiency PMID5\tHaploinsufficiency PMID6\tTriplosensitivity Score\tTriplosensitivity Description\tTriplosensitivity PMID1\tTriplosensitivity PMID2\tTriplosensitivity PMID3\tTriplosensitivity PMID4\tTriplosensitivity PMID5\tTriplosensitivity PMID6\tDate Last Evaluated\tHaploinsufficiency Disease ID\tTriplosensitivity Disease ID",
  "RET\t5979\t10q11.21\tchr10:1-2\t3\tSufficient evidence for dosage pathogenicity\t\t\t\t\t\t\t0\tNo evidence available\t\t\t\t\t\t\t2020-08-26\tMONDO:0007723\t",
  "SCN1A\t6323\t2q24.3\tchr2:1-2\t30\tGene associated with autosomal recessive phenotype\t\t\t\t\t\t\t0\tNo evidence available\t\t\t\t\t\t\t2012-07-06\t\t",
].join("\n");

const OBO = `
[Term]
id: HP:0001250
name: Seizure

[Term]
id: HP:0011097
name: Epileptic spasm
is_a: HP:0001250 ! Seizure
`;

function omimRow(omimId: string, modes: OmimAssociation["modes"]): OmimAssociation {
  return { omimId, url: "", inheritance: modes.join("/"), modes, disease: "" };
}

describe("prioritizeCandidates", () => {
  const hpo = indexPhenotypeToGenes(HPO);
  const clingen = indexClinGenDosage(CLINGEN);
  const ontology = parseHpObo(OBO);

  it("ranks a loss-of-function variant higher on the disease ClinGen scored", () => {
    const result = prioritizeCandidates({
      patientHpoIds: ["HP:0001250"],
      hpo,
      clingen,
      variants: [{
        gene: "RET",
        hgvsC: "c.100del",
        hgvsP: "p.Ser34fs",
        consequence: "frameshift_variant",
        zygosity: "heterozygous",
        populationAf: 0,
        clinvarSignificance: null,
      }],
    });
    expect(result.disclaimer).toBe(PRIORITY_DISCLAIMER);
    const hirschsprung = result.hypotheses.find(row => row.disease_id === "MONDO:0007723");
    const men2 = result.hypotheses.find(row => row.disease_id === "OMIM:171400");
    expect(hirschsprung).toBeTruthy();
    expect(men2).toBeTruthy();
    expect(hirschsprung!.scores.mechanism).toBe(90);
    expect(hirschsprung!.scores.mechanism).toBeGreaterThan(men2!.scores.mechanism ?? 0);
    expect(men2!.scores.mechanism).toBeNull();
    expect(hirschsprung!.scores.overall_priority).toBeGreaterThan(men2!.scores.overall_priority);
    expect(hirschsprung!.flags).toContain("PREDICTED_LOF");
    expect(hirschsprung!.flags).toContain("NO_CLINGEN_VALIDITY");
    expect(result.hypotheses[0]?.rank).toBe(1);
    const scores = bestVariantScores(result.hypotheses);
    expect(scores.find(item => item.hgvsC === "c.100del")?.score).toBe(hirschsprung!.scores.overall_priority);
  });

  it("keeps a benign ClinVar variant on the list and flags it", () => {
    const result = prioritizeCandidates({
      patientHpoIds: ["HP:0001250"],
      hpo,
      clingen,
      variants: [{
        gene: "RET",
        hgvsC: "c.200A>G",
        consequence: "missense_variant",
        zygosity: "0/1",
        populationAf: 0.02,
        clinvarSignificance: "Benign",
      }],
    });
    const row = result.hypotheses.find(item => item.disease_id === "MONDO:0007723");
    expect(row).toBeTruthy();
    expect(row!.flags).toContain("BENIGN_CLINVAR");
    expect(row!.flags).toContain("COMMON_VARIANT");
    expect(row!.scores.variant_evidence).toBeLessThan(20);
  });

  it("flags one heterozygous variant in an OMIM recessive disease without dropping it", () => {
    const result = prioritizeCandidates({
      patientHpoIds: ["HP:0001250"],
      hpo,
      clingen,
      omim: new Map([["SCN1A", [omimRow("607208", ["AR"])]]]),
      variants: [{
        gene: "SCN1A",
        hgvsC: "c.1A>G",
        consequence: "missense_variant",
        zygosity: "heterozygous",
        populationAf: 0.00001,
      }],
    });
    expect(result.hypotheses).toHaveLength(1);
    expect(result.hypotheses[0]?.flags).toContain("SINGLE_VARIANT_IN_RECESSIVE_GENE");
    expect(result.hypotheses[0]?.inheritance).toBe("AR");
    expect(result.hypotheses[0]?.scores.inheritance).toBe(25);
  });

  it("counts an ontology child of a disease term", () => {
    const without = prioritizeCandidates({
      patientHpoIds: ["HP:0011097"],
      hpo,
      variants: [{
        gene: "SCN1A",
        hgvsC: "c.1A>G",
        consequence: "missense_variant",
        zygosity: "1/1",
      }],
    });
    const withOntology = prioritizeCandidates({
      patientHpoIds: ["HP:0011097"],
      hpo,
      ontology,
      variants: [{
        gene: "SCN1A",
        hgvsC: "c.1A>G",
        consequence: "missense_variant",
        zygosity: "1/1",
      }],
    });
    expect(without.hypotheses[0]?.scores.phenotype).toBe(0);
    expect(withOntology.hypotheses[0]!.scores.phenotype).toBeGreaterThan(0);
    expect(withOntology.hypotheses[0]?.explanation.phenotype).toContain("parent or child");
  });

  it("reads inheritance from the OMIM disease instead of penalizing a dominant heterozygote", () => {
    const result = prioritizeCandidates({
      patientHpoIds: ["HP:0001250"],
      hpo,
      omim: new Map([["RET", [omimRow("171400", ["AD"])]]]),
      variants: [{
        gene: "RET",
        hgvsC: "c.1A>G",
        consequence: "missense_variant",
        zygosity: "heterozygous",
      }],
    });
    const men2 = result.hypotheses.find(row => row.disease_id === "OMIM:171400");
    expect(men2?.inheritance).toBe("AD");
    expect(men2?.scores.inheritance).toBe(85);
    expect(men2?.flags).not.toContain("SINGLE_VARIANT_IN_RECESSIVE_GENE");
  });

  it("applies ClinGen loss of function to the OMIM disease Mondo links", () => {
    const linked = indexPhenotypeToGenes([
      "hpo_id\thpo_name\tncbi_gene_id\tgene_symbol\tdisease_id",
      "HP:0002251\tAganglionic megacolon\t9\tRET\tOMIM:142623",
      "HP:0002668\tParaganglioma\t9\tRET\tOMIM:171400",
    ].join("\n"));
    const result = prioritizeCandidates({
      patientHpoIds: ["HP:0002251"],
      hpo: linked,
      clingen,
      mondoEquivalents: new Map([
        ["MONDO:0007723", ["OMIM:142623"]],
        ["OMIM:142623", ["MONDO:0007723"]],
      ]),
      variants: [{
        gene: "RET",
        hgvsC: "c.100del",
        consequence: "frameshift_variant",
        zygosity: "heterozygous",
      }],
    });
    const hirschsprung = result.hypotheses.find(row => row.disease_id === "OMIM:142623");
    const men2 = result.hypotheses.find(row => row.disease_id === "OMIM:171400");
    expect(hirschsprung?.mechanism_call).toBe("LOF");
    expect(hirschsprung?.scores.mechanism).toBe(90);
    expect(men2?.mechanism_call).toBe("");
    expect(men2?.scores.mechanism).toBeNull();
  });

  it("lets a stored pathogenic classification outrank an unclassified variant", () => {
    const result = prioritizeCandidates({
      patientHpoIds: ["HP:0001250"],
      hpo,
      variants: [
        {
          gene: "RET",
          hgvsC: "c.1A>G",
          consequence: "missense_variant",
          zygosity: "heterozygous",
          classification: "Pathogenic",
        },
        {
          gene: "SCN1A",
          hgvsC: "c.2A>G",
          consequence: "missense_variant",
          zygosity: "heterozygous",
        },
      ],
    });
    const ret = result.hypotheses.find(row => row.gene === "RET");
    const scn = result.hypotheses.find(row => row.gene === "SCN1A");
    expect(ret?.flags).toContain("CLASSIFIED_PATHOGENIC");
    expect(ret!.scores.variant_evidence).toBeGreaterThan(scn!.scores.variant_evidence);
    expect(result.hypotheses[0]?.gene).toBe("RET");
  });

  it("does not treat non-canonical splice or deep intronic out-of-frame changes as loss of function", () => {
    const onHirschsprung = (variant: { hgvsC: string; consequence: string }) =>
      prioritizeCandidates({
        patientHpoIds: ["HP:0001250"],
        hpo,
        clingen,
        variants: [{ gene: "RET", ...variant, zygosity: "heterozygous" }],
      }).hypotheses.find(row => row.disease_id === "MONDO:0007723");

    const canonical = onHirschsprung({ hgvsC: "c.100+1G>A", consequence: "splice_donor_variant" });
    const region = onHirschsprung({ hgvsC: "c.100+5G>A", consequence: "splice_region_variant&intron_variant" });
    const deep = onHirschsprung({ hgvsC: "c.200-80A>G", consequence: "frameshift_variant&intron_variant" });
    expect(canonical?.scores.mechanism).toBe(90);
    expect(region?.scores.mechanism).toBe(30);
    expect(region?.flags).toContain("NONCANONICAL_SPLICE");
    expect(region?.flags).not.toContain("PREDICTED_LOF");
    expect(deep?.scores.mechanism).toBe(20);
    expect(deep?.flags).toContain("DEEP_INTRONIC");
    expect(deep?.scores.variant_evidence).toBeLessThan(30);
  });
});
