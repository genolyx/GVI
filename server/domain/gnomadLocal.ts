import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  gnomadModePath,
  gnomadGrch37Directory,
  gnomadReleaseDirectories,
  parseGnomadMode,
} from "./referenceData";

const execFileAsync = promisify(execFile);
const CHR_IN_NAME = /(?:^|[._])chr([0-9]+|[xyxm])(?:[._]|$)|\.sites\.([0-9]+|[xyxm])\./i;

export type GnomadSite = {
  chromosome: string;
  position: number;
  referenceAllele: string;
  alternateAllele: string;
};

export function bareChromosome(value: string): string {
  const bare = value.trim().replace(/^chr/i, "");
  return bare.toUpperCase() === "MT" ? "M" : bare;
}

export function gnomadSiteKey(site: GnomadSite): string {
  return [
    bareChromosome(site.chromosome).toUpperCase(),
    site.position,
    site.referenceAllele.toUpperCase(),
    site.alternateAllele.toUpperCase(),
  ].join(":");
}

/** Same preference as the classifier: non-zero exomes, then genomes, then a zero exome AF. */
export function chooseGnomadAf(exomes: number | null, genomes: number | null): number | null {
  if (exomes !== null && exomes !== 0) return exomes;
  if (genomes !== null) return genomes;
  if (exomes !== null) return exomes;
  return null;
}

/** `chr1` must not match `chr10`. One file with no chromosome token covers every chromosome. */
export function pickChromosomeFile(files: string[], chromosome: string): string | null {
  const token = bareChromosome(chromosome).toLowerCase();
  if (!token) return null;
  const matches = files.filter(file => {
    const found = path.basename(file).match(CHR_IN_NAME);
    return (found?.[1] ?? found?.[2])?.toLowerCase() === token;
  });
  if (matches.length) return matches.sort()[0] ?? null;
  return files.length === 1 && !path.basename(files[0]!).match(CHR_IN_NAME) ? files[0] ?? null : null;
}

/** bcftools query lines: chrom, pos, ref, alt, AF. ALT and AF may be comma-separated. */
export function parseAlleleFrequencyLines(text: string): Map<string, number | null> {
  const found = new Map<string, number | null>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const [chrom, posText, ref, alt, afText] = line.split("\t");
    const position = Number(posText);
    if (!chrom || !ref || !alt || !Number.isInteger(position)) continue;
    const alts = alt.split(",");
    const frequencies = (afText ?? "").split(",");
    for (let index = 0; index < alts.length; index += 1) {
      const value = frequencies[index]?.trim();
      const parsed = value && value !== "." ? Number(value) : NaN;
      const frequency = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : null;
      found.set(
        gnomadSiteKey({
          chromosome: chrom,
          position,
          referenceAllele: ref,
          alternateAllele: alts[index] ?? "",
        }),
        frequency
      );
    }
  }
  return found;
}

function expandHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
  return value;
}

async function selectedReleaseDirectory(referenceBuild: "GRCh37" | "GRCh38"): Promise<string | null> {
  if (referenceBuild === "GRCh37") {
    const v3 = expandHome((process.env.VC_GNOMAD_DIR ?? "").trim());
    const dir = expandHome((process.env.VC_GNOMAD_GRCH37_DIR ?? "").trim()) || gnomadGrch37Directory(v3);
    if (!dir) return null;
    try {
      const marker = JSON.parse(await readFile(path.join(dir, "INSTALLATION_COMPLETE.json"), "utf8"));
      if (marker.assembly !== "GRCh37" || marker.version !== "2.1.1" || marker.verifiedObjects !== 94) return null;
    } catch { return null; }
    return dir;
  }
  const dataRoot =
    (process.env.VC_DATA_ROOT ?? "").trim() || path.join(os.homedir(), "gvi-data");
  let mode = null;
  try {
    mode = parseGnomadMode(await readFile(gnomadModePath(dataRoot), "utf8"));
  } catch {
    mode = null;
  }
  if (mode === "myvariant") return null;
  const v3 = expandHome((process.env.VC_GNOMAD_DIR ?? "").trim());
  const single = expandHome((process.env.VC_GNOMAD_PATH ?? "").trim());
  if (!v3 && !single) return null;
  if (mode === "v4.1" && v3) {
    return gnomadReleaseDirectories(v3).find(release => release.release === "v4.1")?.dir ?? null;
  }
  return v3 || path.dirname(single);
}

async function indexFiles(directory: string, cohort: "genomes" | "exomes"): Promise<string[]> {
  const indexDir = path.join(directory, "af-index");
  let names: string[] = [];
  try {
    names = await readdir(indexDir);
  } catch {
    return [];
  }
  const present = new Set(names);
  return names
    .filter(name => {
      if (!name.endsWith(".af.tsv.gz")) return false;
      if (!name.includes(`.${cohort}.`) && !name.includes(`${cohort}.v`)) return false;
      return present.has(`${name}.tbi`);
    })
    .map(name => path.join(indexDir, name))
    .sort();
}

async function cohortFiles(directory: string, cohort: "genomes" | "exomes"): Promise<string[]> {
  let names: string[] = [];
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  return names
    .filter(name => {
      if (!name.includes(`.${cohort}.`) && !name.includes(`${cohort}.v`)) return false;
      if (!/\.(?:bgz|vcf\.gz)$/.test(name)) return false;
      return /gnomad/i.test(name) && /sites/i.test(name);
    })
    .map(name => path.join(directory, name))
    .sort();
}

function regionBody(file: string, sites: GnomadSite[], bed: boolean, contigs?: ReadonlySet<string>): string {
  const contigPrefix = /(?:^|[._])chr/i.test(path.basename(file));
  return sites
    .map(site => {
      const chrom = bareChromosome(site.chromosome);
      const name = contigs?.has(chrom) ? chrom : contigs?.has(`chr${chrom}`) ? `chr${chrom}` : contigPrefix ? `chr${chrom}` : chrom;
      const start = bed ? Math.max(0, site.position - 1) : site.position;
      return `${name}\t${start}\t${site.position}`;
    })
    .join("\n");
}

/** Sites VCF query. A null result means this chromosome file was not read. */
async function queryFile(
  file: string,
  sites: GnomadSite[]
): Promise<Map<string, number | null> | null> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gvi-gnomad-"));
  const regions = path.join(directory, "regions.txt");
  try {
    const { stdout: contigText } = await execFileAsync("tabix", ["-l", file], { timeout: 60_000, maxBuffer: 1024 * 1024 });
    const contigs = new Set(contigText.trim().split(/\r?\n/));
    if (sites.some(site => !contigs.has(bareChromosome(site.chromosome)) && !contigs.has(`chr${bareChromosome(site.chromosome)}`))) return null;
    await writeFile(regions, `${regionBody(file, sites, false, contigs)}\n`);
    const { stdout } = await execFileAsync(
      "bcftools",
      ["query", "-R", regions, "-f", "%CHROM\t%POS\t%REF\t%ALT\t%INFO/AF\n", file],
      { timeout: 60_000, maxBuffer: 64 * 1024 * 1024 }
    );
    return parseAlleleFrequencyLines(stdout);
  } catch {
    return null;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Compact AF index. Coordinates in the region file are BED, 0-based start. */
async function queryIndexFile(
  file: string,
  sites: GnomadSite[]
): Promise<Map<string, number | null> | null> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gvi-gnomad-"));
  const regions = path.join(directory, "regions.bed");
  try {
    const { stdout: contigText } = await execFileAsync("tabix", ["-l", file], { timeout: 60_000, maxBuffer: 1024 * 1024 });
    const contigs = new Set(contigText.trim().split(/\r?\n/));
    if (sites.some(site => !contigs.has(bareChromosome(site.chromosome)) && !contigs.has(`chr${bareChromosome(site.chromosome)}`))) return null;
    await writeFile(regions, `${regionBody(file, sites, true, contigs)}\n`);
    const { stdout } = await execFileAsync("tabix", ["-R", regions, file], {
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return parseAlleleFrequencyLines(stdout);
  } catch {
    return null;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Population frequency from a local catalog matching the input assembly.
 * Zero means an explicit AF=0 or an allele absent from successfully read cohorts.
 * Missing keys remain unknown (unreadable chromosome/cohort or explicit missing AF).
 * A null result means no verified compatible local catalog is available.
 */
export async function lookupLocalGnomad(
  sites: GnomadSite[],
  referenceBuild: "GRCh37" | "GRCh38" = "GRCh38"
): Promise<Map<string, number> | null> {
  if (!sites.length) return new Map();
  const directory = await selectedReleaseDirectory(referenceBuild);
  if (!directory) return null;
  const [genomes, exomes, genomeIndex, exomeIndex] = await Promise.all([
    cohortFiles(directory, "genomes"),
    cohortFiles(directory, "exomes"),
    indexFiles(directory, "genomes"),
    indexFiles(directory, "exomes"),
  ]);
  if (!genomes.length && !exomes.length && !genomeIndex.length && !exomeIndex.length) return null;

  const byChrom = new Map<string, GnomadSite[]>();
  for (const site of sites) {
    const chrom = bareChromosome(site.chromosome).toUpperCase();
    const group = byChrom.get(chrom) ?? [];
    group.push(site);
    byChrom.set(chrom, group);
  }

  const genomeHits = new Map<string, number | null>();
  const exomeHits = new Map<string, number | null>();
  const genomesRead = new Set<string>();
  const exomesRead = new Set<string>();
  const failedChromosomes = new Set<string>();

  await Promise.all(
    Array.from(byChrom.entries()).map(async ([chrom, group]) => {
      const genomeIndexFile = pickChromosomeFile(genomeIndex, chrom);
      const exomeIndexFile = pickChromosomeFile(exomeIndex, chrom);
      const genomeFile = genomeIndexFile ?? pickChromosomeFile(genomes, chrom);
      const exomeFile = exomeIndexFile ?? pickChromosomeFile(exomes, chrom);
      const [genomeResult, exomeResult] = await Promise.all([
        genomeFile
          ? (genomeIndexFile ? queryIndexFile : queryFile)(genomeFile, group)
          : Promise.resolve(null),
        exomeFile
          ? (exomeIndexFile ? queryIndexFile : queryFile)(exomeFile, group)
          : Promise.resolve(null),
      ]);
      if ((genomeFile && !genomeResult) || (exomeFile && !exomeResult)) failedChromosomes.add(chrom);
      if (genomeResult) {
        genomesRead.add(chrom);
        for (const [key, frequency] of genomeResult) genomeHits.set(key, frequency);
      }
      if (exomeResult) {
        exomesRead.add(chrom);
        for (const [key, frequency] of exomeResult) exomeHits.set(key, frequency);
      }
    })
  );

  const frequencies = new Map<string, number>();
  for (const site of sites) {
    const chrom = bareChromosome(site.chromosome).toUpperCase();
    if (!genomesRead.has(chrom) && !exomesRead.has(chrom)) continue;
    const key = gnomadSiteKey(site);
    const chosen = chooseGnomadAf(
      exomesRead.has(chrom) ? (exomeHits.get(key) ?? null) : null,
      genomesRead.has(chrom) ? (genomeHits.get(key) ?? null) : null
    );
    if (chosen !== null) frequencies.set(key, chosen);
    else if (!failedChromosomes.has(chrom) && !exomeHits.has(key) && !genomeHits.has(key)) frequencies.set(key, 0);
    // An existing record with missing AF, or an unreadable cohort, stays unknown.
  }
  return frequencies;
}
