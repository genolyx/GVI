import { describe, expect, it } from "vitest";
import { diseaseLabel, indexDiseaseNames, omimDiseaseName } from "./diseaseNames";
import type { OmimAssociation } from "../omimCatalog";

const HPOA = [
  "#description: sample",
  "database_id\tdisease_name\tqualifier",
  "ORPHA:377\tGorlin syndrome\t\tHP:0002664",
  "ORPHA:377\tGorlin syndrome\t\tHP:0010610",
  "OMIM:155255\tMedulloblastoma\t\tHP:0001442",
].join("\n");

describe("disease names", () => {
  it("keeps the first name for each OMIM and ORPHA id", () => {
    const names = indexDiseaseNames(HPOA);
    expect(names.get("ORPHA:377")).toBe("Gorlin syndrome");
    expect(names.get("OMIM:155255")).toBe("Medulloblastoma");
    expect(names.has("database_id")).toBe(false);
    expect(names.size).toBe(2);
  });

  it("uses the OMIM gold-list name when the annotation file has no row", () => {
    const catalog = new Map<string, OmimAssociation[]>([
      ["PTCH2", [{
        omimId: "605462",
        url: "https://omim.org/entry/605462",
        inheritance: "AD",
        modes: ["AD"],
        disease: "Basal cell carcinoma, susceptibility to, 1",
      }]],
    ]);
    expect(diseaseLabel("ORPHA:377", indexDiseaseNames(HPOA))).toBe("Gorlin syndrome");
    expect(diseaseLabel(
      "OMIM:605462",
      new Map(),
      omimDiseaseName(catalog, "PTCH2", "OMIM:605462")
    )).toBe("Basal cell carcinoma, susceptibility to, 1");
    expect(diseaseLabel("ORPHA:1", new Map())).toBe("ORPHA:1");
  });
});
