import { createHash } from "node:crypto";
import { annotationFromInfo, inspectVcfAnnotation } from "./vcfAnnotation";

/** `variants.normalizedId` is varchar(255) and the re-ingest unique key. */
export const NORMALIZED_ID_MAX = 255;

/**
 * Allele identity stored on `variants.normalizedId`.
 *
 * Short alleles keep `build:chrom:pos:ref:alt`. A long ref or alt is hashed
 * so one oversized allele cannot reject the whole VCF insert. The hash covers
 * the full readable id, and the text allele columns still store every base.
 */
export function variantNormalizedId(
  referenceBuild: string,
  chromosome: string,
  position: number,
  ref: string,
  alt: string
): string {
  const readable = `${referenceBuild}:${chromosome}:${position}:${ref}:${alt}`;
  if (readable.length <= NORMALIZED_ID_MAX) return readable;
  const digest = createHash("sha256").update(readable).digest("hex");
  const compact = `${referenceBuild}:${chromosome}:${position}:sha256:${digest}`;
  return compact.length <= NORMALIZED_ID_MAX ? compact : `sha256:${digest}`;
}

type ParsedInfo = Record<string, string | true>;

export type ParsedVariant = {
  normalizedId: string;
  referenceBuild: "GRCh37" | "GRCh38";
  chromosome: string;
  position: number;
  referenceAllele: string;
  alternateAllele: string;
  gene: string | null;
  transcript: string | null;
  hgvsC: string | null;
  hgvsP: string | null;
  consequence: string | null;
  variantType: "SNV" | "INDEL" | "CNV" | "SV" | "FUSION" | "OTHER";
  zygosity: string | null;
  populationAf: string | null;
  vaf: string | null;
  readDepth: number | null;
  /** FORMAT AD reference-allele count. Null when the sample has no AD field. */
  referenceDepth: number | null;
  alternateDepth: number | null;
  impact: "HIGH" | "MODERATE" | "LOW" | "MODIFIER" | "UNKNOWN";
  clinvarSignificance: string | null;
  /** VCF QUAL column. Null when the site has no score. */
  siteQuality: number | null;
  /** Sample GQ when the FORMAT column includes it. */
  genotypeQuality: number | null;
  /** VCF FILTER column, such as PASS. */
  callFilter: string | null;
  annotation: Record<string, unknown>;
};

function parseInfo(raw: string): ParsedInfo {
  const result: ParsedInfo = {};
  for (const token of raw.split(";")) {
    if (!token) continue;
    const separator = token.indexOf("=");
    if (separator === -1) result[token] = true;
    else result[token.slice(0, separator)] = decodeURIComponent(token.slice(separator + 1));
  }
  return result;
}

function asNumber(value: string | true | undefined): number | null {
  if (typeof value !== "string") return null;
  const parsed = Number(value.split(",")[0]);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Symbolic alleles that are not a called base change. gVCF uses `<NON_REF>`. */
function isUncalledAllele(alt: string): boolean {
  return alt === "*" || alt === "<*>" || alt === "<NON_REF>";
}

function variantType(ref: string, alt: string): ParsedVariant["variantType"] {
  if (alt.startsWith("<") || alt.includes("[") || alt.includes("]")) return "SV";
  if (ref.length === 1 && alt.length === 1) return "SNV";
  if (ref.length !== alt.length) return "INDEL";
  return "OTHER";
}

function parseSnpEff(info: ParsedInfo) {
  const ann = typeof info.ANN === "string" ? info.ANN.split(",")[0]?.split("|") : null;
  return ann
    ? {
        consequence: ann[1] || null,
        impact: ann[2] || "UNKNOWN",
        gene: ann[3] || null,
        transcript: ann[6] || null,
        hgvsC: ann[9] || null,
        hgvsP: ann[10] || null,
      }
    : null;
}

export function parseVcf(
  text: string,
  referenceBuild: "GRCh37" | "GRCh38",
  maxRecords?: number
): ParsedVariant[] {
  const records: ParsedVariant[] = [];
  const annotation = inspectVcfAnnotation(text);
  const annotationSource = annotation.action === "annotate" ? null : annotation.source;
  const annotationFields = annotation.action === "annotate" ? [] : annotation.fields;
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (const line of lines) {
    if (!line || line.startsWith("#")) continue;
    const columns = line.split("\t");
    if (columns.length < 8) continue;
    const [chromRaw, posRaw, id, ref, altRaw, quality, filter, infoRaw, format, sample] = columns;
    const position = Number(posRaw);
    if (!Number.isInteger(position) || !ref || !altRaw) continue;
    const chromosome = chromRaw.replace(/^chr/i, "");
    const info = parseInfo(infoRaw);
    const snpEff = annotationSource ? null : parseSnpEff(info);
    const formatKeys = format?.split(":") || [];
    const sampleValues = sample?.split(":") || [];
    const sampleMap = Object.fromEntries(formatKeys.map((key, index) => [key, sampleValues[index]]));
    const depth = Number(sampleMap.DP || info.DP);
    const alleleDepths = sampleMap.AD?.split(",").map(Number) || [];
    const referenceDepth = Number.isFinite(alleleDepths[0]) ? alleleDepths[0] : null;
    const infoAf = asNumber(info.gnomAD_AF ?? info.POP_AF);
    const siteQuality = quality && quality !== "." ? Number(quality) : null;

    const alternateAlleles = altRaw.split(",");
    const calledAlleles = alternateAlleles.filter(alt => !isUncalledAllele(alt));
    for (let altIndex = 0; altIndex < alternateAlleles.length; altIndex += 1) {
      const alt = alternateAlleles[altIndex];
      if (isUncalledAllele(alt)) continue;
      const alternateDepth = Number.isFinite(alleleDepths[altIndex + 1])
        ? alleleDepths[altIndex + 1]
        : null;
      const sampleAf = sampleMap.AF?.split(",")[altIndex];
      const vaf = sampleAf
        ? Number(sampleAf)
        : alternateDepth !== null && Number.isFinite(depth) && depth > 0
          ? alternateDepth / depth
          : null;
      const functional = annotationSource
        ? annotationFromInfo(
            annotationSource,
            annotationFields,
            annotationSource === "vep" ? info.CSQ : info.ANN,
            ref,
            alt,
            calledAlleles.length === 1
          )
        : null;
      // A second ALT with no annotation of its own used to inherit the other
      // allele's c. name. Leave it out instead of listing it with an empty HGVS.
      if (
        calledAlleles.length > 1 &&
        functional &&
        !functional.hgvsC &&
        !functional.hgvsP &&
        !functional.consequence
      ) {
        continue;
      }
      const impactValue = String(
        functional?.impact || snpEff?.impact || info.IMPACT || "UNKNOWN"
      ).toUpperCase();
      const impact = ["HIGH", "MODERATE", "LOW", "MODIFIER"].includes(impactValue)
        ? (impactValue as ParsedVariant["impact"])
        : "UNKNOWN";
      const gene = functional?.gene || snpEff?.gene ||
        (typeof info.GENE === "string" ? info.GENE : null) ||
        (typeof info.SYMBOL === "string" ? info.SYMBOL : null);
      const populationAf = infoAf ?? functional?.populationAf ?? null;
      const genotypeQuality = Number(sampleMap.GQ);
      records.push({
        normalizedId: variantNormalizedId(referenceBuild, chromosome, position, ref, alt),
        referenceBuild,
        chromosome,
        position,
        referenceAllele: ref,
        alternateAllele: alt,
        gene,
        transcript: functional?.transcript || snpEff?.transcript ||
          (typeof info.TRANSCRIPT === "string" ? info.TRANSCRIPT : null),
        hgvsC: functional?.hgvsC || snpEff?.hgvsC ||
          (typeof info.HGVSC === "string" ? info.HGVSC : null),
        hgvsP: functional?.hgvsP || snpEff?.hgvsP ||
          (typeof info.HGVSP === "string" ? info.HGVSP : null),
        consequence: functional?.consequence || snpEff?.consequence ||
          (typeof info.CONSEQUENCE === "string" ? info.CONSEQUENCE : null),
        variantType: variantType(ref, alt),
        // Keep the sample GT as written. A diploid 1/1 on chrX stays 1/1;
        // a haploid 1 stays 1. Sex is not inferred from the chromosome.
        zygosity: sampleMap.GT || null,
        populationAf: populationAf === null ? null : String(populationAf),
        vaf: vaf === null || !Number.isFinite(vaf) ? null : String(vaf),
        readDepth: Number.isFinite(depth) ? depth : null,
        referenceDepth,
        alternateDepth,
        impact,
        clinvarSignificance:
          typeof info.CLNSIG === "string"
            ? info.CLNSIG.replaceAll("_", " ")
            : functional?.clinvar || null,
        siteQuality: siteQuality !== null && Number.isFinite(siteQuality) ? siteQuality : null,
        genotypeQuality: Number.isFinite(genotypeQuality) ? genotypeQuality : null,
        callFilter: filter && filter !== "." ? filter : null,
        annotation: { id, quality, filter, info },
      });
      if (maxRecords !== undefined && records.length >= maxRecords) return records;
    }
  }
  return records;
}
