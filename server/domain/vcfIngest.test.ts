import { describe, expect, it } from "vitest";
import { NORMALIZED_ID_MAX, parseVcf, variantNormalizedId } from "./vcf";
import { ingestFailureMessage, variantReingestSet, variantReingestTarget } from "./vcfIngest";

describe("VCF re-ingest", () => {
  it("keys a variant by build + locus so a second upload of the same file collides", () => {
    const vcf = [
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO",
      "1\t100\t.\tA\tG\t.\tPASS\tGENE=AMT;HGVSC=c.1A>G",
    ].join("\n");
    const first = parseVcf(vcf, "GRCh38");
    const second = parseVcf(vcf, "GRCh38");
    expect(first[0].normalizedId).toBe("GRCh38:1:100:A:G");
    expect(first[0].normalizedId).toBe(second[0].normalizedId);
  });

  it("refreshes annotation columns on conflict and leaves reviewer identity alone", () => {
    expect(Object.keys(variantReingestSet)).toEqual(
      expect.arrayContaining([
        "gene",
        "hgvsC",
        "populationAf",
        "clinvarSignificance",
        "annotation",
      ])
    );
    expect(Object.keys(variantReingestSet)).not.toEqual(expect.arrayContaining(["reviewStatus", "id"]));
    expect(variantReingestTarget).toHaveLength(3);
  });

  it("keeps a 126 bp allele under the normalizedId limit and distinct from its neighbor", () => {
    const ref = "T".repeat(126);
    const alt = `C${"A".repeat(125)}`;
    const neighborAlt = `G${"A".repeat(125)}`;
    const header = "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO";
    const row = (allele: string) => `3\t75790841\t.\t${ref}\t${allele}\t.\t.\t.`;
    const parsed = parseVcf([header, row(alt)].join("\n"), "GRCh37");
    const again = parseVcf([header, row(alt)].join("\n"), "GRCh37");
    const neighbor = parseVcf([header, row(neighborAlt)].join("\n"), "GRCh37");
    const readable = `GRCh37:3:75790841:${ref}:${alt}`;

    expect(readable.length).toBeGreaterThan(NORMALIZED_ID_MAX);
    expect(parsed[0].normalizedId.length).toBeLessThanOrEqual(NORMALIZED_ID_MAX);
    expect(parsed[0].normalizedId).toBe(variantNormalizedId("GRCh37", "3", 75790841, ref, alt));
    expect(parsed[0].normalizedId).toBe(again[0].normalizedId);
    expect(parsed[0].normalizedId).not.toBe(neighbor[0].normalizedId);
    expect(parsed[0].normalizedId.startsWith("GRCh37:3:75790841:sha256:")).toBe(true);
    expect(parsed[0].referenceAllele).toBe(ref);
    expect(parsed[0].alternateAllele).toBe(alt);
    expect(parseVcf([header, "3\t75790841\t.\tA\tG\t.\t.\t."].join("\n"), "GRCh37")[0].normalizedId).toBe(
      "GRCh37:3:75790841:A:G"
    );
  });

  it("leaves an id of 255 characters readable and hashes one more base", () => {
    const prefix = "GRCh38:1:100:";
    const ref = "A".repeat(120);
    const fittingAlt = "C".repeat(NORMALIZED_ID_MAX - prefix.length - ref.length - 1);
    const overflowingAlt = `${fittingAlt}T`;
    expect(`${prefix}${ref}:${fittingAlt}`.length).toBe(NORMALIZED_ID_MAX);
    expect(variantNormalizedId("GRCh38", "1", 100, ref, fittingAlt)).toBe(
      `${prefix}${ref}:${fittingAlt}`
    );
    const hashed = variantNormalizedId("GRCh38", "1", 100, ref, overflowingAlt);
    expect(hashed.length).toBeLessThanOrEqual(NORMALIZED_ID_MAX);
    expect(hashed.startsWith("GRCh38:1:100:sha256:")).toBe(true);
  });

  it("keeps the database cause and drops the SQL dump", () => {
    const dumped = new Error("Failed query: insert into variants values ($1, $2)");
    dumped.cause = new Error("value too long for type character varying(160)");
    expect(ingestFailureMessage(dumped)).toBe(
      "value too long for type character varying(160)"
    );
    expect(ingestFailureMessage(new Error("VCF checksum mismatch"))).toBe(
      "VCF checksum mismatch"
    );
  });
});
