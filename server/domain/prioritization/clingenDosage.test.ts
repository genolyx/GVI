import { describe, expect, it } from "vitest";
import { dosageCallForDisease, indexClinGenDosage } from "./clingenDosage";

const TABLE = [
  "#Gene Symbol\tGene ID\tcytoBand\tGenomic Location\tHaploinsufficiency Score\tHaploinsufficiency Description\tHaploinsufficiency PMID1\tHaploinsufficiency PMID2\tHaploinsufficiency PMID3\tHaploinsufficiency PMID4\tHaploinsufficiency PMID5\tHaploinsufficiency PMID6\tTriplosensitivity Score\tTriplosensitivity Description\tTriplosensitivity PMID1\tTriplosensitivity PMID2\tTriplosensitivity PMID3\tTriplosensitivity PMID4\tTriplosensitivity PMID5\tTriplosensitivity PMID6\tDate Last Evaluated\tHaploinsufficiency Disease ID\tTriplosensitivity Disease ID",
  "RET\t5979\t10q11.21\tchr10:43077069-43130351\t3\tSufficient evidence for dosage pathogenicity\t11694544\t11953745\t30970187\t\t\t\t0\tNo evidence available\t\t\t\t\t\t\t2020-08-26\tMONDO:0007723\t",
  "PMP22\t5376\t17p12\tchr17:15229779-15265326\t3\tSufficient evidence for dosage pathogenicity\t8012388\t9040737\t9712007\t\t\t\t3\tSufficient evidence for dosage pathogenicity\t\t\t\t\t\t\t2012-07-12\tMONDO:0008087\tMONDO:0007309",
  "A4GALT\t53947\t22q13.2\tchr22:42692121-42721301\t30\tGene associated with autosomal recessive phenotype\t\t\t\t\t\t\t0\tNo evidence available\t\t\t\t\t\t\t2014-12-11\t\t",
  "BPHL\t670\t6p25.2\tchr6:3118376-3153578\t40\tDosage sensitivity unlikely\t32487729\t\t\t\t\t\t0\tNo evidence available\t\t\t\t\t\t\t2021-02-02\t\t",
].join("\n");

describe("ClinGen haploinsufficiency as mechanism", () => {
  const rows = indexClinGenDosage(TABLE);

  it("uses score 3 as LOF for the disease ClinGen named", () => {
    const ret = rows.get("RET");
    expect(ret?.hiScore).toBe(3);
    const hirschsprung = dosageCallForDisease(ret!, "MONDO:0007723");
    expect(hirschsprung.mechanism).toBe("LOF");
    expect(hirschsprung.applies).toBe(true);
    const men2 = dosageCallForDisease(ret!, "OMIM:171400");
    expect(men2.mechanism).toBe("UNKNOWN");
    expect(men2.applies).toBe(false);
    expect(men2.explanation).toContain("MONDO:0007723");
    expect(men2.explanation).toContain("OMIM:171400");
  });

  it("keeps haploinsufficiency and triplosensitivity on their own diseases", () => {
    const pmp = rows.get("PMP22")!;
    expect(dosageCallForDisease(pmp, "MONDO:0008087").mechanism).toBe("LOF");
    expect(dosageCallForDisease(pmp, "MONDO:0007309").mechanism).toBe("DOSAGE");
  });

  it("uses score 30 as recessive LOF when no disease id is present", () => {
    const call = dosageCallForDisease(rows.get("A4GALT")!, "");
    expect(call.mechanism).toBe("LOF");
    expect(call.applies).toBe(true);
    expect(call.explanation).toContain("recessive");
  });

  it("applies the haploinsufficiency score to the OMIM disease Mondo links", () => {
    const equivalents = new Map<string, string[]>([
      ["MONDO:0007723", ["OMIM:142623"]],
      ["OMIM:142623", ["MONDO:0007723"]],
    ]);
    const hirschsprung = dosageCallForDisease(rows.get("RET")!, "OMIM:142623", equivalents);
    const men2 = dosageCallForDisease(rows.get("RET")!, "OMIM:171400", equivalents);
    expect(hirschsprung.mechanism).toBe("LOF");
    expect(hirschsprung.applies).toBe(true);
    expect(men2.mechanism).toBe("UNKNOWN");
    expect(men2.applies).toBe(false);
  });

  it("does not treat score 40 as a loss-of-function mechanism", () => {
    const call = dosageCallForDisease(rows.get("BPHL")!, "");
    expect(call.mechanism).toBe("UNKNOWN");
    expect(call.explanation).toContain("unlikely");
  });
});
