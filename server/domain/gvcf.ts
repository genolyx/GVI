import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { ENV } from "../_core/env";
import { VcfAnnotationFailure } from "./vepAnnotate";

const GATK = process.env.GATK_BIN || "/opt/gatk/current/gatk";

/**
 * True when every variant record carries a `<NON_REF>` allele.
 * A GenotypeGVCFs variant VCF often keeps `##ALT=<ID=NON_REF>` in the header
 * after the allele itself is gone. That header is not a gVCF.
 */
export function isGvcf(text: string): boolean {
  let sawAllele = false;
  let start = 0;
  while (start < text.length) {
    const end = text.indexOf("\n", start);
    const lineEnd = end === -1 ? text.length : end;
    const line = text.slice(start, lineEnd).replace(/\r$/, "");
    start = end === -1 ? text.length : end + 1;
    if (!line || line.startsWith("#")) continue;
    if (!altField(line).includes("<NON_REF>")) return false;
    sawAllele = true;
  }
  return sawAllele;
}

function altField(line: string): string {
  let tabs = 0;
  let altStart = 0;
  for (let i = 0; i < line.length; i++) {
    if (line.charCodeAt(i) !== 9) continue;
    tabs += 1;
    if (tabs === 4) altStart = i + 1;
    else if (tabs === 5) return line.slice(altStart, i);
  }
  return tabs >= 4 ? line.slice(altStart) : "";
}

/** Variant VCF written from an uploaded gVCF. `sample.g.vcf` becomes `sample.vcf.gz`. */
export function variantVcfFileName(sourceFileName: string): string {
  const stem = sourceFileName
    .replace(/\.g\.vcf(\.gz)?$/i, "")
    .replace(/\.vcf(\.gz)?$/i, "")
    .replace(/[/\\]/g, "_");
  return `${stem || "sample"}.vcf.gz`;
}

export function referenceFastaPath(referenceBuild: "GRCh37" | "GRCh38"): string {
  return join(ENV.gxExomeDataDir, "data/refs", `${referenceBuild}.fasta`);
}

/**
 * Undo a spreadsheet save of a VCF.
 * Excel quotes fields that contain commas and pads every row out to the same
 * number of columns, so GATK never sees a line that starts with `#CHROM`.
 */
export function repairSpreadsheetVcf(text: string): string {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return normalized
    .split("\n")
    .map(line => {
      if (!line.includes('"') && !(line.startsWith("#") && line.includes("\t"))) return line;
      const fields = parseTsvFields(line);
      while (fields.length > 1 && fields[fields.length - 1] === "") fields.pop();
      return fields.join("\t");
    })
    .join("\n");
}

function parseTsvFields(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' && current === "") {
      quoted = true;
      continue;
    }
    if (ch === "\t") {
      fields.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  fields.push(current);
  return fields;
}

export function vcfContigNames(text: string): string[] {
  const names = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line) continue;
    if (line.startsWith("#")) {
      const match = /^##contig=<ID=([^,>]+)/.exec(line);
      if (match) names.add(match[1]);
      continue;
    }
    const tab = line.indexOf("\t");
    if (tab > 0) names.add(line.slice(0, tab));
  }
  return [...names];
}

/** Map VCF contig names onto the reference, such as `1` to `chr1` and `MT` to `chrM`. */
export function contigAliasMap(names: string[], referenceContigs: Set<string>): Map<string, string> {
  const map = new Map<string, string>();
  for (const name of names) {
    if (referenceContigs.has(name)) continue;
    const aliased =
      name === "MT" || name === "M" ? "chrM" : name === "chrM" ? "MT" : name.startsWith("chr") ? name.slice(3) : `chr${name}`;
    if (aliased !== name && referenceContigs.has(aliased)) map.set(name, aliased);
  }
  return map;
}

export function applyContigMap(text: string, map: Map<string, string>): string {
  if (map.size === 0) return text;
  return text
    .split("\n")
    .map(line => {
      const contig = /^##contig=<ID=([^,>]+)/.exec(line);
      if (contig) {
        const next = map.get(contig[1]);
        return next ? `##contig=<ID=${next}${line.slice(contig[0].length)}` : line;
      }
      if (!line || line.startsWith("#")) return line;
      const tab = line.indexOf("\t");
      if (tab <= 0) return line;
      const next = map.get(line.slice(0, tab));
      return next ? next + line.slice(tab) : line;
    })
    .join("\n");
}

async function referenceContigLengths(fasta: string): Promise<Map<string, number>> {
  const fai = `${fasta}.fai`;
  if (!existsSync(fai)) return new Map();
  const text = await readFile(fai, "utf8");
  const lengths = new Map<string, number>();
  for (const line of text.split("\n")) {
    const [name, length] = line.split("\t");
    if (name && length) lengths.set(name, Number(length));
  }
  return lengths;
}

/** Give every VCF contig the reference length so GATK accepts the sequence dictionary. */
export function alignContigLengths(text: string, lengths: Map<string, number>): string {
  const lines = text.split("\n");
  const seen = new Set<string>();
  const rewritten = lines.map(line => {
    const match = /^##contig=<ID=([^,>]+),length=(\d+)/.exec(line);
    if (!match) return line;
    seen.add(match[1]);
    const length = lengths.get(match[1]);
    if (!length || String(length) === match[2]) return line;
    return line.replace(/,length=\d+/, `,length=${length}`);
  });
  const missing = vcfContigNames(text).filter(name => lengths.has(name) && !seen.has(name));
  const chrom = rewritten.findIndex(line => line.startsWith("#CHROM"));
  rewritten.splice(
    chrom >= 0 ? chrom : rewritten.length,
    0,
    ...missing.map(name => `##contig=<ID=${name},length=${lengths.get(name)}>`)
  );
  return rewritten.join("\n");
}

function run(command: string, args: string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { signal, stdio: ["ignore", "ignore", "pipe"] });
    const stderr: Buffer[] = [];
    child.stderr?.on("data", chunk => {
      stderr.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    child.on("error", error => {
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      reject(
        new VcfAnnotationFailure(
          missing ? `Command was not found: ${command}` : error.message,
          [missing ? `${command} is not on PATH.` : error.message]
        )
      );
    });
    child.on("close", code => {
      if (signal.aborted) {
        reject(new VcfAnnotationFailure("Annotation stopped.", ["Stopped by user."]));
        return;
      }
      if (code === 0) {
        resolve();
        return;
      }
      const detail = Buffer.concat(stderr).toString("utf8").trim().slice(-4000);
      const cause = detail
        .split(/\r?\n/)
        .map(line => line.trim())
        .reverse()
        .find(line => line.startsWith("Caused by:") || line.includes("USER ERROR") || line.includes("Error"));
      const brief = cause?.replace(/^Caused by:\s*/, "").slice(0, 350);
      reject(
        new VcfAnnotationFailure(
          brief
            ? `${command} failed (exit ${code ?? "unknown"}). ${brief}`
            : `${command} failed (exit ${code ?? "unknown"}).`,
          [detail || `Command exited ${code}.`]
        )
      );
    });
  });
}

/**
 * Turn one sample gVCF into a variant VCF.
 * Reference blocks and `<NON_REF>` alleles are removed by GenotypeGVCFs.
 */
export async function genotypeGvcf(input: {
  text: string;
  referenceBuild: "GRCh37" | "GRCh38";
  shouldStop: () => boolean;
}): Promise<{ text: string; gzip: Buffer }> {
  const fasta = referenceFastaPath(input.referenceBuild);
  if (!existsSync(fasta)) {
    throw new VcfAnnotationFailure(
      `Reference FASTA for ${input.referenceBuild} was not found.`,
      [`Expected ${fasta}`]
    );
  }
  const workDir = await mkdtemp(join(tmpdir(), "gvi-gvcf-"));
  const controller = new AbortController();
  const stopWatch = setInterval(() => {
    if (input.shouldStop()) controller.abort();
  }, 1000);
  try {
    const plain = join(workDir, "input.g.vcf");
    const gzipPath = join(workDir, "input.g.vcf.gz");
    const outputPath = join(workDir, "variants.vcf.gz");
    const repaired = repairSpreadsheetVcf(input.text);
    const contigs = vcfContigNames(repaired);
    const referenceLengths = await referenceContigLengths(fasta);
    const referenceContigs = new Set(referenceLengths.keys());
    const forward = contigAliasMap(contigs, referenceContigs);
    const unmapped = contigs.filter(name => !referenceContigs.has(name) && !forward.has(name));
    if (unmapped.length > 0 && referenceContigs.size > 0) {
      throw new VcfAnnotationFailure(
        `Reference ${input.referenceBuild} does not contain contig ${unmapped[0]}.`,
        [`VCF contigs missing from ${fasta}: ${unmapped.slice(0, 8).join(", ")}`]
      );
    }
    const inverse = new Map([...forward].map(([from, to]) => [to, from]));
    const forGatk = alignContigLengths(applyContigMap(repaired, forward), referenceLengths);
    await writeFile(plain, forGatk);
    await new Promise<void>((resolve, reject) => {
      const child = spawn("bgzip", ["-c", plain], { signal: controller.signal, stdio: ["ignore", "pipe", "pipe"] });
      const chunks: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout?.on("data", chunk => chunks.push(Buffer.from(chunk)));
      child.stderr?.on("data", chunk => stderr.push(Buffer.from(chunk)));
      child.on("error", reject);
      child.on("close", code => {
        if (code !== 0) {
          reject(new VcfAnnotationFailure("bgzip failed.", [Buffer.concat(stderr).toString("utf8").slice(-1000)]));
          return;
        }
        writeFile(gzipPath, Buffer.concat(chunks)).then(() => resolve(), reject);
      });
    });
    await run("tabix", ["-p", "vcf", gzipPath], controller.signal);
    const dict = join(dirname(fasta), `${basename(fasta, ".fasta")}.dict`);
    if (!existsSync(dict)) {
      await run(GATK, ["CreateSequenceDictionary", "-R", fasta, "-O", dict], controller.signal);
    }
    await run(
      GATK,
      ["--java-options", "-Xmx8g", "GenotypeGVCFs", "-R", fasta, "-V", gzipPath, "-O", outputPath],
      controller.signal
    );
    const gzip = await readFile(outputPath);
    const gatkText = gzip.length ? gunzipSync(gzip).toString("utf8") : "";
    if (!gatkText.includes("#CHROM")) {
      throw new VcfAnnotationFailure("GenotypeGVCFs wrote an empty VCF.", []);
    }
    const text = applyContigMap(gatkText, inverse);
    return { text, gzip: text === gatkText ? gzip : gzipSync(text) };
  } finally {
    clearInterval(stopWatch);
    await rm(workDir, { recursive: true, force: true });
  }
}
