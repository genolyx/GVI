import { describe, expect, it } from "vitest";
import {
  alignContigLengths,
  applyContigMap,
  contigAliasMap,
  isGvcf,
  repairSpreadsheetVcf,
  variantVcfFileName,
} from "./gvcf";

const GVCF = [
  "##fileformat=VCFv4.2",
  '##ALT=<ID=NON_REF,Description="Represents any possible alternative allele not already represented at this location by REF and ALT">',
  "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tSAMPLE",
  "MT\t1\t.\tG\t<NON_REF>\t.\t.\tEND=72\tGT:DP:GQ:MIN_DP:PL\t0/0:1373:99:55:0,120,1800",
  "MT\t73\t.\tA\tG,<NON_REF>\t102512.06\t.\tDP=2945\tGT:AD:DP\t0/1:100,20,5:125",
].join("\n");

describe("gVCF detection", () => {
  it("recognizes a GATK gVCF and a VEP header that still carries NON_REF", () => {
    expect(isGvcf(GVCF)).toBe(true);
    expect(isGvcf(`##VEP="v111"\n##INFO=<ID=CSQ,\n${GVCF}`)).toBe(true);
  });

  it("leaves a variant VCF alone", () => {
    const vcf = [
      "##fileformat=VCFv4.2",
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO",
      "1\t100\t.\tA\tG\t.\tPASS\t.",
    ].join("\n");
    expect(isGvcf(vcf)).toBe(false);
  });

  it("leaves a GenotypeGVCFs variant VCF alone when only the header still declares NON_REF", () => {
    const vcf = [
      "##fileformat=VCFv4.2",
      '##ALT=<ID=NON_REF,Description="Represents any possible alternative allele not already represented at this location by REF and ALT">',
      "##FORMAT=<ID=MIN_DP,Number=1,Type=Integer,Description=\"Minimum DP observed within the GVCF block\">",
      "##source=GenotypeGVCFs",
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO",
      "MT\t73\t.\tA\tG\t102512\tPASS\t.",
      "MT\t150\t.\tC\tT\t.\tPASS\t.",
    ].join("\n");
    expect(isGvcf(vcf)).toBe(false);
  });

  it("rejects a gVCF that later drops the NON_REF allele", () => {
    const mixed = [GVCF, "MT\t150\t.\tC\tT\t.\tPASS\t."].join("\n");
    expect(isGvcf(mixed)).toBe(false);
  });

  it("repairs a spreadsheet export and renames contigs to the reference", () => {
    const excel = [
      "##fileformat=VCFv4.2\t\t\t",
      '"##ALT=<ID=NON_REF,Description=""Represents any possible alternative allele"">"\t\t\t',
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tSAMPLE",
      '1\t73\t.\tA\tG,<NON_REF>\t100\t.\t"DP=10;MLEAC=2,0"\tGT\t0/1',
      "MT\t1\t.\tG\t<NON_REF>\t.\t.\tEND=72\tGT\t0/0",
    ].join("\r\n");
    const repaired = repairSpreadsheetVcf(excel);
    expect(repaired.split("\n")[0]).toBe("##fileformat=VCFv4.2");
    expect(repaired).toContain(
      '##ALT=<ID=NON_REF,Description="Represents any possible alternative allele">'
    );
    expect(repaired).toContain("1\t73\t.\tA\tG,<NON_REF>\t100\t.\tDP=10;MLEAC=2,0\tGT\t0/1");
    const reference = new Set(["chr1", "chrM"]);
    const forward = contigAliasMap(["1", "MT"], reference);
    expect(forward.get("1")).toBe("chr1");
    expect(forward.get("MT")).toBe("chrM");
    const renamed = applyContigMap(repaired, forward);
    expect(renamed).toContain("chr1\t73\t");
    expect(renamed).toContain("chrM\t1\t");
    const inverse = new Map([...forward].map(([from, to]) => [to, from]));
    expect(applyContigMap(renamed, inverse)).toContain("MT\t1\t");
    expect(contigAliasMap(["chr1"], reference).size).toBe(0);
    expect(repairSpreadsheetVcf(GVCF)).toBe(GVCF);
    const aligned = alignContigLengths(renamed, new Map([["chr1", 249250621], ["chrM", 16571]]));
    expect(aligned).toContain("##contig=<ID=chr1,length=249250621>");
    expect(aligned).toContain("##contig=<ID=chrM,length=16571>");
    expect(aligned.indexOf("##contig=<ID=chr1")).toBeLessThan(aligned.indexOf("#CHROM"));
  });

  it("names the variant VCF from the uploaded gVCF", () => {
    expect(variantVcfFileName("01811103981AA.g.vcf")).toBe("01811103981AA.vcf.gz");
    expect(variantVcfFileName("sample.g.vcf.gz")).toBe("sample.vcf.gz");
    expect(variantVcfFileName("sample.vcf")).toBe("sample.vcf.gz");
  });
});
