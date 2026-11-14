import { describe, expect, it } from "vitest";
import { indexPhenotypeToGenes } from "../hpoGenes";
import { patientHpoIds } from "./rankCase";

const HPO = [
  "hpo_id\thpo_name\tncbi_gene_id\tgene_symbol\tdisease_id",
  "HP:0001250\tSeizure\t9\tRET\tMONDO:0007723",
  "HP:0002251\tAganglionic megacolon\t9\tRET\tMONDO:0007723",
].join("\n");

describe("patientHpoIds", () => {
  const index = indexPhenotypeToGenes(HPO);

  it("keeps each entered HPO id once", () => {
    expect(patientHpoIds(index, "HP:0001250, Seizure")).toEqual(["HP:0001250"]);
  });

  it("returns nothing when the case has no phenotype text", () => {
    expect(patientHpoIds(index, "")).toEqual([]);
  });
});
