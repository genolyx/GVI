import { describe, expect, it } from "vitest";
import { parseVcf } from "./vcf";
import { annotationFromInfo, inspectVcfAnnotation } from "./vcfAnnotation";
import {
  annotatedVcfFileName,
  buildAnnotationCommand,
  vcfFileForRun,
  VcfAnnotationFailure,
} from "./vepAnnotate";

const VEP_FORMAT =
  "Allele|Consequence|IMPACT|SYMBOL|Gene|Feature|HGVSc|HGVSp|MANE_SELECT|CANONICAL|gnomADe_AF|gnomADg_AF|CLIN_SIG";

const VEP_HEADER = `##INFO=<ID=CSQ,Number=.,Type=String,Description="Consequence annotations from Ensembl VEP. Format: ${VEP_FORMAT}">`;

const RAW = ["##fileformat=VCFv4.2", "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO", "1\t100\t.\tA\tG\t.\tPASS\t."].join(
  "\n"
);

describe("VCF annotation detection", () => {
  it("queues annotation when the header has neither CSQ nor ANN", () => {
    expect(inspectVcfAnnotation(RAW)).toEqual({ action: "annotate", source: null, fields: [] });
  });

  it("skips VEP when the required columns are present", () => {
    const decision = inspectVcfAnnotation(VEP_HEADER);
    expect(decision.action).toBe("skip");
    if (decision.action !== "skip") return;
    expect(decision.source).toBe("vep");
    expect(decision.columns).toEqual(
      expect.arrayContaining(["SYMBOL", "Consequence", "IMPACT", "gnomADe_AF", "gnomADg_AF"])
    );
  });

  it("rejects an annotated VEP file that has no gnomAD column", () => {
    const header =
      '##INFO=<ID=CSQ,Number=.,Type=String,Description="Format: Allele|Consequence|IMPACT|SYMBOL">';
    const decision = inspectVcfAnnotation(header);
    expect(decision.action).toBe("reject");
    if (decision.action !== "reject") return;
    expect(decision.missing).toContain("gnomADe_AF or gnomADg_AF");
  });

  it("skips snpEff when gene, effect, and impact columns are present", () => {
    const header =
      '##INFO=<ID=ANN,Number=.,Type=String,Description="Functional annotations. Format: Allele|Annotation|Annotation_Impact|Gene_Name|Feature_ID|HGVS.c|HGVS.p">';
    expect(inspectVcfAnnotation(header).action).toBe("skip");
  });

  it("reads the snpEff 5.2 header, which quotes the field list after Functional annotations", () => {
    const header =
      "##INFO=<ID=ANN,Number=.,Type=String,Description=\"Functional annotations: 'Allele | Annotation | Annotation_Impact | Gene_Name | Gene_ID | Feature_Type | Feature_ID | Transcript_BioType | Rank | HGVS.c | HGVS.p | cDNA.pos / cDNA.length | CDS.pos / CDS.length | AA.pos / AA.length | Distance | ERRORS / WARNINGS / INFO' \">";
    const decision = inspectVcfAnnotation(header);
    expect(decision.action).toBe("skip");
    if (decision.action !== "skip") return;
    expect(decision.source).toBe("snpeff");
    expect(decision.fields).toEqual(
      expect.arrayContaining(["Allele", "Annotation", "Annotation_Impact", "Gene_Name", "HGVS.c"])
    );
    const ann =
      "G|upstream_gene_variant|MODIFIER|TRNF|TRNF|transcript|unassigned_transcript_4623|protein_coding||c.-504A>G|||||504|WARNING_TRANSCRIPT_INCOMPLETE";
    expect(annotationFromInfo("snpeff", decision.fields, ann, "A", "G")).toMatchObject({
      gene: "TRNF",
      consequence: "upstream_gene_variant",
      impact: "MODIFIER",
      hgvsC: "c.-504A>G",
    });
  });

  it("reads gene, consequence, and the higher gnomAD frequency from CSQ", () => {
    const vcf = [
      "##fileformat=VCFv4.2",
      VEP_HEADER,
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO",
      [
        "17",
        "7675088",
        ".",
        "C",
        "T",
        "80",
        "PASS",
        "CSQ=T|missense_variant|MODERATE|OTHER|ENSG1|ENST1|c.1C>T|p.Arg1Cys||YES|0.01|0.0002|," +
          "T|missense_variant|MODERATE|TP53|ENSG2|ENST2|c.524G>A|p.Arg175His|NM_000546.6|YES|0.00001|0.0004|Pathogenic",
      ].join("\t"),
    ].join("\n");
    expect(parseVcf(vcf, "GRCh38")[0]).toMatchObject({
      gene: "TP53",
      transcript: "NM_000546.6",
      hgvsC: "c.524G>A",
      hgvsP: "p.Arg175His",
      consequence: "missense_variant",
      impact: "MODERATE",
      populationAf: "0.0004",
      clinvarSignificance: "Pathogenic",
    });
  });

  it("stores the MANE RefSeq accession and drops the Ensembl prefix from HGVSc", () => {
    const vcf = [
      "##fileformat=VCFv4.2",
      VEP_HEADER,
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO",
      [
        "6",
        "35471221",
        ".",
        "C",
        "T",
        "80",
        "PASS",
        "CSQ=T|missense_variant|MODERATE|TULP1|ENSG00000112041|ENST00000229771|ENST00000229771.11:c.1486G>A|ENSP00000229771.6:p.Val496Met|NM_003322.6|YES|0.0001|0.0002|",
      ].join("\t"),
    ].join("\n");
    expect(parseVcf(vcf, "GRCh38")[0]).toMatchObject({
      gene: "TULP1",
      transcript: "NM_003322.6",
      hgvsC: "c.1486G>A",
      hgvsP: "p.Val496Met",
    });
  });

  it("keeps the transcript the c. change belongs to when that row has no RefSeq", () => {
    const vcf = [
      "##fileformat=VCFv4.2",
      VEP_HEADER,
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO",
      [
        "8",
        "54770134",
        ".",
        "A",
        "C",
        "80",
        "PASS",
        "CSQ=C|missense_variant|MODERATE|RP1|ENSG00000104237|ENST00000637698|ENST00000637698.1:c.3418A>C|p.Asn1140His||YES|0.001|0.001|",
      ].join("\t"),
    ].join("\n");
    expect(parseVcf(vcf, "GRCh38")[0]).toMatchObject({
      gene: "RP1",
      transcript: "ENST00000637698",
      hgvsC: "c.3418A>C",
      hgvsP: "p.Asn1140His",
    });
  });

  it("keeps a 2-base duplication HGVS off a different insertion at the same site", () => {
    const vcf = [
      "##fileformat=VCFv4.2",
      VEP_HEADER,
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tSAMPLE",
      [
        "1",
        "145978340",
        ".",
        "C",
        "CTT,CTTT",
        "80",
        "PASS",
        "CSQ=TT|intron_variant|MODIFIER|POLR3GL|ENSG1|ENST00000369314|ENST00000369314.2:c.571-11_571-10dup||||YES|0.0002715|0.0002715|",
        "GT:AD",
        "1/2:0,31,77",
      ].join("\t"),
    ].join("\n");
    const rows = parseVcf(vcf, "GRCh38");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      alternateAllele: "CTT",
      gene: "POLR3GL",
      hgvsC: "c.571-11_571-10dup",
      populationAf: "0.0002715",
    });
  });

  it("drops a gVCF NON_REF block and keeps a called allele beside it", () => {
    const header = "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO";
    const onlyBlock = parseVcf([header, "1\t100\t.\tA\t<NON_REF>\t.\t.\t."].join("\n"), "GRCh37");
    const called = parseVcf([header, "1\t100\t.\tA\tG,<NON_REF>\t.\t.\t."].join("\n"), "GRCh37");
    expect(onlyBlock).toHaveLength(0);
    expect(called.map(row => row.alternateAllele)).toEqual(["G"]);
    expect(called[0].normalizedId).toBe("GRCh37:1:100:A:G");
  });

  it("drops the VCF star allele and keeps the annotated one", () => {
    const vcf = [
      "##fileformat=VCFv4.2",
      VEP_HEADER,
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO",
      ["MT", "16189", ".", "T", "C,*", "80", "PASS", "CSQ=C|missense_variant|MODERATE|MT-ND6|ENSG1|ENST1|c.100T>C|p.Phe34Leu||YES|0.001|0.001|"].join(
        "\t"
      ),
    ].join("\n");
    const rows = parseVcf(vcf, "GRCh38");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ alternateAllele: "C", hgvsC: "c.100T>C" });
  });

  it("keeps each annotated allele on a multiallelic site", () => {
    const vcf = [
      "##fileformat=VCFv4.2",
      VEP_HEADER,
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO",
      [
        "1",
        "145978340",
        ".",
        "C",
        "CTT,CTTT",
        "80",
        "PASS",
        "CSQ=TT|intron_variant|MODIFIER|POLR3GL|ENSG1|ENST1|c.571-11_571-10dup||||YES|0.0002|0.0002|,TTT|intron_variant|MODIFIER|POLR3GL|ENSG1|ENST1|c.571-12_571-10dup||||YES|0.0001|0.0001|",
      ].join("\t"),
    ].join("\n");
    const rows = parseVcf(vcf, "GRCh38");
    expect(rows.map(row => [row.alternateAllele, row.hgvsC])).toEqual([
      ["CTT", "c.571-11_571-10dup"],
      ["CTTT", "c.571-12_571-10dup"],
    ]);
  });

  it("keeps the only allele's HGVS when VEP reports a deletion as a dash", () => {
    const vcf = [
      "##fileformat=VCFv4.2",
      VEP_HEADER,
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO",
      ["1", "200", ".", "CA", "C", "80", "PASS", "CSQ=-|intron_variant|MODIFIER|UPF3B|ENSG1|ENST1|c.263+17_263+18del||||YES|0.01|0.01|"].join(
        "\t"
      ),
    ].join("\n");
    expect(parseVcf(vcf, "GRCh38")[0]).toMatchObject({
      gene: "UPF3B",
      hgvsC: "c.263+17_263+18del",
    });
  });

  it("keeps an Ensembl transcript when the record has no MANE RefSeq", () => {
    const vcf = [
      "##fileformat=VCFv4.2",
      VEP_HEADER,
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO",
      [
        "1",
        "100",
        ".",
        "A",
        "G",
        "80",
        "PASS",
        "CSQ=G|missense_variant|MODERATE|GENE1|ENSG1|ENST000001|ENST000001.1:c.2A>G|p.Met1Val||YES|0.01|0.01|",
      ].join("\t"),
    ].join("\n");
    expect(parseVcf(vcf, "GRCh38")[0]).toMatchObject({
      transcript: "ENST000001",
      hgvsC: "c.2A>G",
    });
  });
});

describe("VEP annotation command", () => {
  const paths = {
    assembly: "GRCh38" as const,
    inputPath: "/tmp/gvi-vep/input.vcf",
    outputPath: "/tmp/gvi-vep/annotated.vcf.gz",
  };

  it("calls annotate_vcf.sh with the vcf, assembly, output, and data dir", () => {
    expect(
      buildAnnotationCommand(
        {
          scriptPath: "/home/ken/gx-exome/src/annotate_vcf.sh",
          dataDir: "/home/ken/gx-exome",
        },
        paths
      )
    ).toEqual({
      command: "/home/ken/gx-exome/src/annotate_vcf.sh",
      args: [
        "--vcf",
        paths.inputPath,
        "--assembly",
        "GRCh38",
        "--out",
        paths.outputPath,
        "--data-dir",
        "/home/ken/gx-exome",
      ],
    });
  });

  it("names the saved file from the source VCF", () => {
    expect(annotatedVcfFileName("Eugenia_Molina_Alfaro_10263548.vcf")).toBe(
      "Eugenia_Molina_Alfaro_10263548.annotated.vcf.gz"
    );
    expect(annotatedVcfFileName("sample.vcf.gz")).toBe("sample.annotated.vcf.gz");
  });

  it("reads the stored annotated VCF when it matches the uploaded file", () => {
    const original = { kind: "vcf", fileName: "sample.vcf" };
    const annotated = { kind: "annotated_vcf", fileName: "sample.annotated.vcf.gz" };
    const other = { kind: "annotated_vcf", fileName: "other.annotated.vcf.gz" };
    expect(vcfFileForRun([original, other, annotated])).toBe(annotated);
    expect(vcfFileForRun([original, other])).toBe(original);
    expect(vcfFileForRun([other])).toBeUndefined();
  });

  it("refuses a raw VCF when the gx-exome script or data dir is missing", () => {
    expect(() =>
      buildAnnotationCommand({ scriptPath: "", dataDir: "/home/ken/gx-exome" }, paths)
    ).toThrow(VcfAnnotationFailure);
  });
});
