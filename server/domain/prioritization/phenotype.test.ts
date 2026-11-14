import { describe, expect, it } from "vitest";
import { indexPhenotypeToGenes } from "../hpoGenes";
import { PRIORITIZATION_WEIGHTS, weightsSumToOne } from "./weights";
import { labelsAreRelated, scoreDiseasePhenotype, scoreDiseasesForGenes } from "./phenotype";

const TABLE = [
  "hpo_id\thpo_name\tncbi_gene_id\tgene_symbol\tdisease_id",
  "HP:0001250\tSeizure\t1\tSCN1A\tOMIM:607208",
  "HP:0002123\tGeneralized myoclonic seizure\t1\tSCN1A\tOMIM:607208",
  "HP:0001250\tSeizure\t2\tSCN2A\tOMIM:613721",
  "HP:0009830\tPeripheral neuropathy\t3\tPMP22\tOMIM:118220",
  "HP:0009830\tPeripheral neuropathy\t8\tMPZ\tOMIM:118200",
  "HP:0001250\tSeizure\t9\tRET\tOMIM:142623",
  "HP:0002251\tAganglionic megacolon\t9\tRET\tOMIM:142623",
  "HP:0002668\tParaganglioma\t9\tRET\tOMIM:171400",
].join("\n");

describe("disease phenotype similarity", () => {
  const index = indexPhenotypeToGenes(TABLE);

  it("keeps separate disease profiles for one gene", () => {
    const ret = index.diseasesByGene.get("RET") || [];
    expect(ret.map(profile => profile.diseaseId).sort()).toEqual(["OMIM:142623", "OMIM:171400"]);
    expect(index.diseasesByGene.get("SCN1A")?.[0]?.terms.map(term => term.id).sort()).toEqual([
      "HP:0001250",
      "HP:0002123",
    ]);
  });

  it("keeps a shared term below a full score for every gene that lists it", () => {
    const scn1a = index.diseasesByGene.get("SCN1A")?.[0];
    const scn2a = index.diseasesByGene.get("SCN2A")?.[0];
    expect(scn1a).toBeTruthy();
    expect(scn2a).toBeTruthy();
    const first = scoreDiseasePhenotype(index, scn1a!, ["HP:0001250"]);
    const second = scoreDiseasePhenotype(index, scn2a!, ["HP:0001250"]);
    expect(first.phenotype_score).toBe(second.phenotype_score);
    expect(first.phenotype_score).toBeGreaterThan(0);
    expect(first.phenotype_score).toBeLessThan(40);
    expect(first.exact.map(term => term.id)).toEqual(["HP:0001250"]);
    expect(first.unreportedDisease.map(term => term.id)).toEqual(["HP:0002123"]);
    expect(first.explanation).toContain("not used as a penalty");
  });

  it("raises the score when more specific terms match the same disease", () => {
    const profile = index.diseasesByGene.get("SCN1A")?.[0];
    const seizure = scoreDiseasePhenotype(index, profile!, ["HP:0001250"]);
    const both = scoreDiseasePhenotype(index, profile!, ["HP:0001250", "HP:0002123"]);
    expect(both.phenotype_score).toBeGreaterThan(seizure.phenotype_score);
    expect(both.phenotype_score).toBeLessThan(100);
    expect(both.related).toEqual([]);
    expect(both.unmatchedPatient).toEqual([]);
  });

  it("weights a specific matched term above a term shared by more diseases", () => {
    const scored = scoreDiseasesForGenes(index, ["SCN1A", "PMP22"], ["HP:0002123", "HP:0009830"]);
    const scn1a = scored.find(row => row.gene === "SCN1A");
    const pmp22 = scored.find(row => row.gene === "PMP22");
    expect(scn1a?.phenotype_score).toBeGreaterThan(pmp22?.phenotype_score ?? 0);
    expect(scn1a?.phenotype_score).toBeLessThan(100);
    expect(pmp22?.phenotype_score).toBeLessThan(100);
    expect(scn1a!.exact[0]!.information).toBeGreaterThan(pmp22!.exact[0]!.information);
  });

  it("counts a whole-word name overlap once, and not as an ontology parent", () => {
    expect(labelsAreRelated("Seizure", "Generalized myoclonic seizure")).toBe(true);
    const onlyChild = {
      gene: "SCN1A",
      diseaseId: "OMIM:607208",
      terms: [{ id: "HP:0002123", name: "Generalized myoclonic seizure" }],
    };
    const exact = scoreDiseasePhenotype(index, index.diseasesByGene.get("SCN1A")![0]!, ["HP:0001250"]);
    const scored = scoreDiseasePhenotype(index, onlyChild, ["HP:0001250"]);
    expect(scored.exact).toEqual([]);
    expect(scored.related).toHaveLength(1);
    expect(scored.phenotype_score).toBeGreaterThan(0);
    expect(scored.phenotype_score).toBeLessThan(exact.phenotype_score);
    expect(scored.explanation).toContain("not ontology parents");
  });

  it("does not double-count an exact term as a related term", () => {
    const profile = index.diseasesByGene.get("SCN1A")?.[0];
    const scored = scoreDiseasePhenotype(index, profile!, ["HP:0001250", "HP:0002123"]);
    expect(scored.related).toEqual([]);
    expect(scored.exact.map(term => term.id).sort()).toEqual(["HP:0001250", "HP:0002123"]);
  });

  it("reaches 100 when three disease-private terms match", () => {
    const text = [
      "hpo_id\thpo_name\tncbi_gene_id\tgene_symbol\tdisease_id",
      "HP:0000001\tAlpha\t1\tGENE\tOMIM:1",
      "HP:0000002\tBeta\t1\tGENE\tOMIM:1",
      "HP:0000003\tGamma\t1\tGENE\tOMIM:1",
      "HP:0000004\tDelta\t2\tOTHER\tOMIM:2",
    ].join("\n");
    const local = indexPhenotypeToGenes(text);
    const profile = local.diseasesByGene.get("GENE")?.[0];
    const one = scoreDiseasePhenotype(local, profile!, ["HP:0000001"]);
    const three = scoreDiseasePhenotype(local, profile!, ["HP:0000001", "HP:0000002", "HP:0000003"]);
    expect(one.phenotype_score).toBe(33);
    expect(three.phenotype_score).toBe(100);
  });

  it("gives a hallmark frequency more weight than an occasional finding", () => {
    const text = [
      "hpo_id\thpo_name\tncbi_gene_id\tgene_symbol\tdisease_id",
      "HP:0000001\tAlpha\t1\tGENE\tOMIM:1",
      "HP:0000004\tDelta\t2\tOTHER\tOMIM:2",
    ].join("\n");
    const local = indexPhenotypeToGenes(text);
    const profile = local.diseasesByGene.get("GENE")![0]!;
    const hallmark = new Map([["OMIM:1", new Map([["HP:0000001", 0.895]])]]);
    const occasional = new Map([["OMIM:1", new Map([["HP:0000001", 0.17]])]]);
    const high = scoreDiseasePhenotype(local, profile, ["HP:0000001"], undefined, hallmark);
    const low = scoreDiseasePhenotype(local, profile, ["HP:0000001"], undefined, occasional);
    expect(high.phenotype_score).toBeGreaterThan(low.phenotype_score);
    expect(low.phenotype_score).toBeGreaterThan(0);
  });
});

describe("prioritization weights", () => {
  it("keeps the initial testing weights at 100%", () => {
    expect(weightsSumToOne(PRIORITIZATION_WEIGHTS)).toBe(true);
  });
});
