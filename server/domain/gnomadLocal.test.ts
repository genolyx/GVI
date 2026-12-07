import { config } from "dotenv";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
import { describe, expect, it } from "vitest";

config({ path: ".env.local", quiet: true });
import {
  chooseGnomadAf,
  gnomadSiteKey,
  lookupLocalGnomad,
  parseAlleleFrequencyLines,
  pickChromosomeFile,
} from "./gnomadLocal";

describe("local gnomAD allele choice", () => {
  it("prefers a non-zero exome frequency, then genomes, then a zero exome frequency", () => {
    expect(chooseGnomadAf(0.21884, 0.406875)).toBe(0.21884);
    expect(chooseGnomadAf(0, 0.407027)).toBe(0.407027);
    expect(chooseGnomadAf(0, null)).toBe(0);
    expect(chooseGnomadAf(null, null)).toBeNull();
  });

  it("does not treat chr10 as chr1", () => {
    const files = [
      "/data/gnomad.genomes.v4.1.sites.chr1.vcf.bgz",
      "/data/gnomad.genomes.v4.1.sites.chr10.vcf.bgz",
    ];
    expect(pickChromosomeFile(files, "1")).toContain("chr1.vcf");
    expect(pickChromosomeFile(files, "chr10")).toContain("chr10.vcf");
    expect(pickChromosomeFile(files, "2")).toBeNull();
  });

  it("selects GRCh37 chromosome names without a chr prefix", () => {
    const files = ["/data/gnomad.genomes.r2.1.1.sites.1.vcf.bgz", "/data/gnomad.genomes.r2.1.1.sites.10.vcf.bgz"];
    expect(pickChromosomeFile(files, "chr1")).toBe(files[0]);
    expect(pickChromosomeFile(files, "10")).toBe(files[1]);
    expect(pickChromosomeFile(files, "2")).toBeNull();
  });

  it("keeps the requested allele when many alleles share the position", () => {
    const found = parseAlleleFrequencyLines(
      [
        "chr8\t10610142\tG\tA\t0.000168056",
        "chr8\t10610142\tG\tC\t0.406875",
        "chr8\t10610140\tCCG\tC\t6.64125e-06",
      ].join("\n")
    );
    expect(found.get(gnomadSiteKey({
      chromosome: "8",
      position: 10610142,
      referenceAllele: "G",
      alternateAllele: "C",
    }))).toBeCloseTo(0.406875);
    expect(found.get(gnomadSiteKey({
      chromosome: "chr8",
      position: 10610142,
      referenceAllele: "g",
      alternateAllele: "a",
    }))).toBeCloseTo(0.000168056);
  });

  it("reads AF from a compact index row and ignores the homozygote column", () => {
    const found = parseAlleleFrequencyLines("chr8\t10610142\tG\tC\t0.406875\t3");
    expect(found.get("8:10610142:G:C")).toBeCloseTo(0.406875);
  });
});

describe("installed gnomAD release", () => {
  it("distinguishes known AF, absent alleles, missing AF and unavailable chromosomes in a GRCh37 VCF", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "gvi-gnomad-fixture-"));
    const previous = process.env.VC_GNOMAD_GRCH37_DIR;
    process.env.VC_GNOMAD_GRCH37_DIR = directory;
    try {
      const input = path.join(directory, "input.vcf");
      const output = path.join(directory, "gnomad.exomes.r2.1.1.sites.1.vcf.bgz");
      await writeFile(input, [
        "##fileformat=VCFv4.2", "##contig=<ID=1,length=249250621,assembly=GRCh37>",
        '##INFO=<ID=AF,Number=A,Type=Float,Description="Population frequency">',
        "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO",
        "1\t100\t.\tA\tG\t.\tPASS\tAF=0.2",
        "1\t200\t.\tA\tG\t.\tPASS\tAF=.",
        "1\t300\t.\tA\tG\t.\tPASS\tAF=0", "",
      ].join("\n"));
      const { stdout } = await execFileAsync("bgzip", ["-c", input], { encoding: "buffer" });
      await writeFile(output, stdout);
      await execFileAsync("tabix", ["-p", "vcf", output]);
      await writeFile(path.join(directory, "INSTALLATION_COMPLETE.json"), JSON.stringify({ assembly: "GRCh37", version: "2.1.1", verifiedObjects: 94 }));
      const found = await lookupLocalGnomad([100, 200, 250, 300].map(position => ({ chromosome: "chr1", position, referenceAllele: "A", alternateAllele: "G" })).concat([{ chromosome: "2", position: 100, referenceAllele: "A", alternateAllele: "G" }]), "GRCh37");
      expect(found?.get("1:100:A:G")).toBeCloseTo(0.2);
      expect(found?.has("1:200:A:G")).toBe(false);
      expect(found?.get("1:250:A:G")).toBe(0);
      expect(found?.get("1:300:A:G")).toBe(0);
      expect(found?.has("2:100:A:G")).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.VC_GNOMAD_GRCH37_DIR;
      else process.env.VC_GNOMAD_GRCH37_DIR = previous;
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not query a partial or wrong-build catalog for GRCh37", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "gvi-gnomad-build-test-"));
    const previous = process.env.VC_GNOMAD_GRCH37_DIR;
    process.env.VC_GNOMAD_GRCH37_DIR = directory;
    const site = [{ chromosome: "1", position: 100, referenceAllele: "A", alternateAllele: "G" }];
    try {
      expect(await lookupLocalGnomad(site, "GRCh37")).toBeNull();
      await writeFile(path.join(directory, "INSTALLATION_COMPLETE.json"), JSON.stringify({ assembly: "GRCh38", version: "2.1.1", verifiedObjects: 94 }));
      expect(await lookupLocalGnomad(site, "GRCh37")).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.VC_GNOMAD_GRCH37_DIR;
      else process.env.VC_GNOMAD_GRCH37_DIR = previous;
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reads the common and rare alleles at the RP1L1 site", async () => {
    if (!process.env.VC_GNOMAD_DIR && !process.env.VC_GNOMAD_PATH) return;
    const found = await lookupLocalGnomad([
      { chromosome: "8", position: 10610142, referenceAllele: "G", alternateAllele: "C" },
      { chromosome: "8", position: 10610142, referenceAllele: "G", alternateAllele: "A" },
    ]);
    expect(found).not.toBeNull();
    if (!found) return;
    const common = found.get("8:10610142:G:C");
    const rare = found.get("8:10610142:G:A");
    expect(common).toBeGreaterThan(0.2);
    expect(rare).toBeLessThan(0.01);
  }, 60_000);
});
