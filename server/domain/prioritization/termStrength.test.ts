import { describe, expect, it } from "vitest";
import { frequencyToStrength, indexTermStrength, termDiseaseStrength, UNSTATED_TERM_STRENGTH } from "./termStrength";

const HPOA = [
  "#description: sample",
  "database_id\tdisease_name\tqualifier\thpo_id\treference\tevidence\tonset\tfrequency\tsex\tmodifier\taspect\tbiocuration",
  "OMIM:162200\tNeurofibromatosis, type 1\t\tHP:0007565\tPMID:1\tPCS\t\t677/781\t\t\tP\tHPO:1",
  "OMIM:162200\tNeurofibromatosis, type 1\t\tHP:0009737\tPMID:1\tPCS\t\tHP:0040282\t\t\tP\tHPO:1",
  "OMIM:162200\tNeurofibromatosis, type 1\t\tHP:0009734\tPMID:1\tPCS\t\tHP:0040284\t\t\tP\tHPO:1",
  "OMIM:162200\tNeurofibromatosis, type 1\t\tHP:0009734\tPMID:2\tPCS\t\t64/476\t\t\tP\tHPO:2",
  "OMIM:1\tExample\tNOT\tHP:0001250\tPMID:1\tPCS\t\tHP:0040281\t\t\tP\tHPO:1",
  "OMIM:1\tExample\t\tHP:0001250\tPMID:2\tPCS\t\t\t\t\tP\tHPO:2",
].join("\n");

describe("disease term strength", () => {
  it("reads fractions, frequency bands, and percentages", () => {
    expect(frequencyToStrength("677/781")).toBeCloseTo(677 / 781, 5);
    expect(frequencyToStrength("HP:0040281")).toBe(0.895);
    expect(frequencyToStrength("HP:0040285")).toBe(0);
    expect(frequencyToStrength("80%")).toBeCloseTo(0.8, 5);
    expect(frequencyToStrength("")).toBeNull();
  });

  it("keeps the highest frequency and does not let an excluded row erase it", () => {
    const table = indexTermStrength(HPOA);
    expect(table.get("OMIM:162200")?.get("HP:0007565")).toBeCloseTo(677 / 781, 5);
    expect(table.get("OMIM:162200")?.get("HP:0009737")).toBe(0.545);
    expect(table.get("OMIM:162200")?.get("HP:0009734")).toBeCloseTo(64 / 476, 5);
    expect(table.get("OMIM:1")?.get("HP:0001250")).toBe(0);
    expect(termDiseaseStrength(table, "OMIM:162200", "HP:0000001")).toBe(UNSTATED_TERM_STRENGTH);
    expect(termDiseaseStrength(undefined, "OMIM:162200", "HP:0007565")).toBe(1);
  });
});
