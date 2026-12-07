import { access } from "node:fs/promises";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { parseGeneList } from "@shared/geneList";
import {
  FREQUENCY_TRACKS,
  INTRON_FLANK_BP,
  UTR_START_FLANK_BP,
  type FrequencyTrack,
} from "@shared/germlineFrequency";
import { geneSetFromMatches, genesForTerms, loadHpoIndex } from "./hpoGenes";
import { combinedInheritance } from "./frequencyPolicy";
import { loadOmimCatalog } from "./omimCatalog";
import { parseVcf, type ParsedVariant } from "./vcf";
import type { GermlinePanelContent } from "./germlinePanel";
import { gnomadSiteKey, lookupLocalGnomad, type GnomadSite } from "./gnomadLocal";
import { clinvarSignificanceForSites } from "./clinvarAllele";
import { loadMajorLabBenignSites, submissionSummaryPath } from "./clinvarLabs";
import { applyVcfFilters, type FilterReason, type VcfFilters } from "./vcfFilter";

export const vcfFilterSchema = z.object({
  hpo: z.string().max(4000).default(""),
  genes: z.string().max(200_000).default(""),
  maxAf: z.number().min(0).max(1).nullable(),
  minQual: z.number().min(0).max(1_000_000).nullable(),
  minGenotypeQuality: z.number().min(0).max(100).nullable(),
  minDepth: z.number().int().min(0).max(100_000).nullable(),
  passOnly: z.boolean(),
  codingOnly: z.boolean(),
  excludeClinvarBenign: z.boolean().default(false),
  excludeClinvarVus: z.boolean().default(false),
  track: z.enum(FREQUENCY_TRACKS).optional(),
  secondaryFindings: z.boolean().optional(),
});

export function withFrequencyTrack(
  filters: VcfFilterInput,
  track: FrequencyTrack
): VcfFilterInput {
  return {
    ...filters,
    track,
    codingOnly: false,
    excludeClinvarBenign: false,
    excludeClinvarVus: false,
  };
}

export type VcfFilterInput = z.infer<typeof vcfFilterSchema>;

function applyClinvarAlleles(
  variants: ParsedVariant[],
  bySite: ReadonlyMap<string, string>
) {
  for (const variant of variants) {
    variant.clinvarSignificance = bySite.get(gnomadSiteKey(variant)) ?? null;
  }
}

export async function selectVcfRecords(
  text: string,
  referenceBuild: "GRCh37" | "GRCh38",
  filters: VcfFilterInput,
  panel?: GermlinePanelContent | null,
  lookup: (sites: GnomadSite[], referenceBuild?: "GRCh37" | "GRCh38") => Promise<Map<string, number> | null> = lookupLocalGnomad,
  majorLabBenign?: ReadonlySet<string>,
  /** Null leaves the VEP clinical significance in place. Omit to read the local ClinVar VCF. */
  clinvarBySite?: ReadonlyMap<string, string> | null
) {
  const parsed = parseVcf(text, referenceBuild);
  let clinvarNote: string | null = null;
  if (clinvarBySite === null) {
    // Caller asked to keep the significance already written on the variant.
  } else if (clinvarBySite) {
    applyClinvarAlleles(parsed, clinvarBySite);
  } else {
    const wanted = new Set(parsed.map(variant => gnomadSiteKey(variant)));
    const matched = await clinvarSignificanceForSites(wanted, referenceBuild);
    if (matched) applyClinvarAlleles(parsed, matched);
    else {
      clinvarNote = `ClinVar classifications were left as VEP wrote them. The local ${referenceBuild} ClinVar VCF is not installed.`;
    }
  }
  let genes: VcfFilters["genes"] = null;
  let matches: { id: string; label: string; geneCount: number }[] = [];
  let unmatched: string[] = [];
  if (filters.hpo.trim()) {
    const index = await loadHpoIndex();
    if (!index) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "The HPO gene table is not installed, so phenotype terms cannot limit the VCF.",
      });
    }
    const found = genesForTerms(index, filters.hpo);
    matches = found.matches.map(match => ({ id: match.id, label: match.label, geneCount: match.genes.length }));
    unmatched = found.unmatched;
    genes = geneSetFromMatches(found.matches);
  }
  const listed = parseGeneList(filters.genes);
  const catalog = panel?.genes.length
    ? new Set(panel.genes.map(gene => gene.toUpperCase()))
    : null;
  let panelGenes = listed && listed.size > 0 ? listed : null;
  if (catalog) {
    panelGenes = panelGenes
      ? new Set(Array.from(panelGenes).filter(gene => catalog.has(gene)))
      : catalog;
  }
  let recordsWithoutGene = 0;
  let afFromInfoOnly = 0;
  for (const variant of parsed) {
    if (!variant.gene) recordsWithoutGene += 1;
    const info = variant.annotation.info;
    if (!info || typeof info !== "object") continue;
    const record = info as Record<string, unknown>;
    if (record.AF != null && variant.populationAf == null) {
      afFromInfoOnly += 1;
    }
  }
  const hpoGeneCount = genes?.size ?? null;
  const blocked = noGeneSymbolFailure({
    parsedCount: parsed.length,
    recordsWithoutGene,
    hpoGeneCount,
  });
  if (blocked) {
    throw new TRPCError({ code: "BAD_REQUEST", message: blocked });
  }
  const hpoGenes = hpoGenesToApply(genes, parsed.length, recordsWithoutGene);
  const inheritance = await inheritanceByGene();
  const track = filters.track ?? "carrier";
  let majorLabNote: string | null = null;
  let majorLabSites: ReadonlySet<string> = new Set();
  if (majorLabBenign) {
    majorLabSites = majorLabBenign;
  } else if (track !== "none") {
    try {
      await access(submissionSummaryPath());
      majorLabSites = await loadMajorLabBenignSites(referenceBuild);
    } catch {
      majorLabNote =
        "Major-laboratory ClinVar submissions were not applied. submission_summary.txt.gz is not next to the ClinVar VCF.";
    }
  }
  // Resolve population frequencies before any filter so the AF timeline and
  // every retained/held record use the same build-specific lookup.
  const afLookup = await fillMissingPopulationAf(parsed, filters.maxAf, referenceBuild, lookup);
  const gnomadFilled = afLookup.filled > 0;
  const selected = applyVcfFilters(parsed, {
    genes: hpoGenes,
    panelGenes,
    panelRegions: panel?.regions,
    maxAf: filters.maxAf,
    minQual: filters.minQual,
    minGenotypeQuality: filters.minGenotypeQuality,
    minDepth: filters.minDepth,
    passOnly: filters.passOnly,
    codingOnly: filters.codingOnly,
    excludeClinvarBenign: false,
    excludeClinvarVus: false,
    track,
    inheritance,
    majorLabBenign: majorLabSites,
    secondaryFindings: filters.secondaryFindings,
  });
  const notes: string[] = afLookup.note ? [afLookup.note] : [];
  if (clinvarNote) notes.push(clinvarNote);
  if (majorLabNote) notes.push(majorLabNote);
  if (genes && hpoGenes === null && parsed.length > 0) {
    notes.push(
      `HPO terms were not applied because none of the ${parsed.length.toLocaleString("en-US")} records include a gene symbol.`
    );
  }
  return {
    parsedCount: parsed.length,
    truncated: false,
    filtered: selected,
    gnomadFilled,
    matches,
    unmatched,
    geneCount: hpoGeneCount,
    panelCount: panelGenes ? panelGenes.size : null,
    recordsWithoutGene,
    afFromInfoOnly,
    notes,
    steps: filterTimelineSteps({
      total: parsed.length,
      dropped: selected.dropped,
      filters,
      hpoApplied: hpoGenes !== null,
      hpoGeneCount,
      panelApplied: Boolean(panelGenes?.size || panel?.regions?.length),
    }),
  };
}

async function inheritanceByGene(): Promise<Map<string, string>> {
  const catalog = await loadOmimCatalog();
  const inheritance = new Map<string, string>();
  for (const [gene, rows] of catalog) {
    inheritance.set(gene, combinedInheritance(rows.map(row => row.inheritance)));
  }
  return inheritance;
}

async function fillMissingPopulationAf(
  variants: ParsedVariant[],
  maxAf: number | null,
  referenceBuild: "GRCh37" | "GRCh38",
  lookup: (sites: GnomadSite[], referenceBuild?: "GRCh37" | "GRCh38") => Promise<Map<string, number> | null>
): Promise<{ filled: number; note: string | null }> {
  if (maxAf === null) return { filled: 0, note: null };
  const missing = variants.filter(variant => variant.populationAf == null || variant.populationAf === "");
  if (!missing.length) return { filled: 0, note: null };
  const frequencies = await lookup(missing, referenceBuild);
  let filled = 0;
  for (const variant of missing) {
    const frequency = frequencies?.get(gnomadSiteKey(variant));
    if (frequency === undefined || !Number.isFinite(frequency) || frequency < 0 || frequency > 1) continue;
    variant.populationAf = String(frequency);
    filled++;
  }
  const unresolved = missing.length - filled;
  const note = frequencies === null
    ? `Local gnomAD lookup (${referenceBuild}) unavailable: ${missing.length.toLocaleString("en-US")} variants have no population AF. Their frequency is unknown and they were not excluded by the AF filter; existing VCF population frequencies were still applied.`
    : `Missing frequencies were read from the local gnomAD file (${referenceBuild}): ${filled.toLocaleString("en-US")} of ${missing.length.toLocaleString("en-US")} variants resolved; ${unresolved.toLocaleString("en-US")} remain unknown. Existing VCF population frequencies were preserved. INFO AF was not used as a population frequency.`;
  return { filled, note };
}

/** Drop the HPO gene filter when it cannot match, so an unannotated VCF is not emptied. */
export function hpoGenesToApply(
  genes: ReadonlySet<string> | null,
  parsedCount: number,
  recordsWithoutGene: number
): ReadonlySet<string> | null {
  if (!genes || parsedCount === 0 || recordsWithoutGene === parsedCount) return null;
  return genes;
}

/**
 * Stop the run when every record lacks a gene symbol.
 * HPO, intron, and UTR filters read that symbol or HGVSc, so keeping the
 * variants would present an unfiltered list as ready for review.
 */
export function noGeneSymbolFailure(input: {
  parsedCount: number;
  recordsWithoutGene: number;
  hpoGeneCount: number | null;
}): string | null {
  if (input.parsedCount === 0 || !input.hpoGeneCount) return null;
  if (input.recordsWithoutGene !== input.parsedCount) return null;
  const count = input.parsedCount.toLocaleString("en-US");
  return `This VCF has no gene symbol on any of the ${count} variant records, so HPO, intron, and UTR filters cannot run. Analysis stopped.`;
}

const DROP_ORDER: FilterReason[] = [
  "filter",
  "qual",
  "gq",
  "depth",
  "af",
  "impact",
  "clinvar",
  "lab",
  "vus",
  "clinvarMix",
  "intron",
  "utr",
  "hpo",
  "panel",
];

export type FilterTimelineStep = {
  label: string;
  removed: number;
  remaining: number;
  detail: string | null;
};

/** Enabled filters in the same order as the first-fail check. gnomAD comes before HPO. */
export function filterTimelineSteps(input: {
  total: number;
  dropped: Record<FilterReason, number>;
  filters: VcfFilterInput;
  hpoApplied: boolean;
  hpoGeneCount: number | null;
  panelApplied: boolean;
}): FilterTimelineStep[] {
  const enabled: Array<{ reason: FilterReason; label: string; detail: string | null }> = [];
  if (input.filters.passOnly) {
    enabled.push({ reason: "filter", label: "FILTER is PASS", detail: null });
  }
  if (input.filters.minQual !== null) {
    enabled.push({
      reason: "qual",
      label: `QUAL is at least ${input.filters.minQual}`,
      detail: null,
    });
  }
  if (input.filters.minGenotypeQuality !== null) {
    enabled.push({
      reason: "gq",
      label: `Genotype quality is at least ${input.filters.minGenotypeQuality}`,
      detail: null,
    });
  }
  if (input.filters.minDepth !== null) {
    enabled.push({
      reason: "depth",
      label: `Read depth is at least ${input.filters.minDepth}`,
      detail: null,
    });
  }
  if (input.filters.maxAf !== null && input.filters.track !== "health_screen") {
    enabled.push({
      reason: "af",
      label: `gnomAD allele frequency is at most ${input.filters.maxAf}`,
      detail:
        input.filters.track === "none"
          ? "Every variant above this frequency is removed. ClinVar class and inheritance are not used. A missing frequency is read from the local gnomAD file. A site still missing there is kept."
          : "A ClinVar pathogenic or likely pathogenic call stays above this limit on the carrier, rare-disease, and hereditary-cancer tracks. A missing frequency is read from the local gnomAD file. A site still missing there is kept.",
    });
  }
  const track = input.filters.track ?? "carrier";
  if (track === "health_screen") {
    enabled.push({
      reason: "clinvar",
      label: "ClinVar pathogenic or likely pathogenic",
      detail:
        "Health screen keeps a pathogenic or likely pathogenic call at any allele frequency. A VUS, a benign call, a risk allele, and a blank ClinVar call are removed.",
    });
  }
  if (track === "carrier") {
    enabled.push({
      reason: "vus",
      label: "ClinVar VUS is removed",
      detail:
        "Carrier screening removes Uncertain significance. Rare disease and hereditary cancer keep a VUS that is under the frequency limit.",
    });
  }
  if (track !== "none" && track !== "health_screen") {
    const carrierBenign = track === "carrier";
    enabled.push({
      reason: "clinvar",
      label: carrierBenign
        ? "ClinVar benign is removed when non-coding or homozygous"
        : "ClinVar benign or likely benign is removed",
      detail: carrierBenign
        ? "A Benign or Likely benign call is removed when the site is non-coding, including intronic, or when the genotype is homozygous. A heterozygous coding benign or likely benign call stays."
        : "Rare disease and hereditary cancer set aside every Benign or Likely benign call. A VUS stays when it is under the frequency limit.",
    });
  }
  if (track !== "none" && track !== "health_screen") {
    enabled.push({
      reason: "lab",
      label: "Benign or likely benign from a major laboratory",
      detail:
        "A submission of Benign or Likely benign from GeneDx, Invitae, Labcorp, Natera, Baylor Genetics, Ambry Genetics, Blueprint Genetics, PreventionGenetics, or Fulgent Genetics removes the variant.",
    });
  }
  if (track === "carrier") {
    enabled.push({
      reason: "intron",
      label: "Intronic variant is ClinVar pathogenic or likely pathogenic",
      detail:
        "Carrier screening keeps an intronic variant only when ClinVar calls it pathogenic or likely pathogenic. A low-penetrance or risk-allele call is removed.",
    });
    enabled.push({
      reason: "utr",
      label: "UTR variant is ClinVar pathogenic or likely pathogenic",
      detail:
        "Carrier screening keeps a UTR, upstream, or downstream variant only when ClinVar calls it pathogenic or likely pathogenic.",
    });
  } else if (track !== "none" && track !== "health_screen") {
    enabled.push({
      reason: "intron",
      label: `Intronic variant is within ${INTRON_FLANK_BP} bp of the exon`,
      detail:
        "A variant farther into the intron is removed. A plain pathogenic or likely pathogenic call beyond that distance can still stay.",
    });
    enabled.push({
      reason: "utr",
      label: `5' UTR variant is within ${UTR_START_FLANK_BP} bp of the start codon`,
      detail:
        "Other 5' UTR variants, the 3' UTR, and upstream or downstream variants are removed. A change that deletes the start codon stays. A plain pathogenic or likely pathogenic call can still stay.",
    });
  }
  if (input.filters.codingOnly) {
    enabled.push({
      reason: "impact",
      label: "Consequence is HIGH or MODERATE",
      detail: null,
    });
  }
  if (input.hpoApplied) {
    enabled.push({
      reason: "hpo",
      label: `Gene is in the HPO list (${(input.hpoGeneCount ?? 0).toLocaleString("en-US")} genes)`,
      detail: null,
    });
  }
  if (input.panelApplied) {
    enabled.push({
      reason: "panel",
      label: "Gene or region is in the panel",
      detail: null,
    });
  }
  let remaining = input.total;
  return enabled.map(step => {
    const removed = input.dropped[step.reason];
    remaining -= removed;
    return { label: step.label, removed, remaining, detail: step.detail };
  });
}

function dropReason(reason: FilterReason, filters: VcfFilterInput): string {
  if (reason === "filter") return "FILTER was not PASS";
  if (reason === "qual") return `QUAL was below ${filters.minQual}`;
  if (reason === "gq") return `genotype quality was below ${filters.minGenotypeQuality}`;
  if (reason === "depth") return `read depth was below ${filters.minDepth}`;
  if (reason === "af") return `allele frequency was above ${filters.maxAf}`;
  if (reason === "impact") return "the consequence was low-impact or modifier";
  if (reason === "clinvar")
    return "ClinVar was Benign or Likely benign on a non-coding site, or the genotype was homozygous";
  if (reason === "lab")
    return "GeneDx, Invitae, Labcorp, Natera, Baylor Genetics, Ambry Genetics, Blueprint Genetics, PreventionGenetics, or Fulgent Genetics called it Benign or Likely benign";
  if (reason === "vus") return "ClinVar was Uncertain significance on a carrier screen";
  if (reason === "clinvarMix") return "ClinVar was only VUS with Benign or Likely benign";
  if (reason === "intron") return `the variant was more than ${INTRON_FLANK_BP} bp into the intron`;
  if (reason === "utr")
    return `the variant was in the UTR or outside the transcript, and not within ${UTR_START_FLANK_BP} bp of the start codon`;
  if (reason === "hpo") return "the gene was missing or outside the HPO list";
  return "the variant was outside the gene list or panel";
}

/** Detail lines for a run that kept nothing. The short status sentence stays separate. */
export function emptyVcfSelectionLog(input: {
  parsedCount: number;
  truncated: boolean;
  dropped: Record<FilterReason, number>;
  filters: VcfFilterInput;
  geneCount: number | null;
  recordsWithoutGene: number;
  afFromInfoOnly: number;
  gnomadFilled?: boolean;
}): string[] {
  const count = (value: number) => value.toLocaleString("en-US");
  const lines = [
    input.truncated
      ? `Read the first ${count(input.parsedCount)} variant records. Ingest stops at that limit.`
      : `Read ${count(input.parsedCount)} variant records.`,
  ];
  for (const reason of DROP_ORDER) {
    const removed = input.dropped[reason];
    if (!removed) continue;
    lines.push(`${count(removed)} removed because ${dropReason(reason, input.filters)}.`);
  }
  if (
    input.parsedCount > 0 &&
    input.afFromInfoOnly === input.parsedCount &&
    input.dropped.af > 0
  ) {
    lines.push(
      input.gnomadFilled
        ? "Missing frequencies were read from the local gnomAD file. INFO AF is the sample allele fraction and was not used."
        : "Allele frequency came from the VCF INFO AF field because gnomAD_AF and POP_AF were absent. INFO AF is often the sample allele fraction, not a population frequency."
    );
  }
  if (input.filters.hpo.trim() && input.parsedCount > 0 && input.recordsWithoutGene === input.parsedCount) {
    const genes = input.geneCount ?? 0;
    lines.push(
      genes > 0
        ? `None of these records include a gene symbol, so the HPO list (${count(genes)} genes) cannot match a variant. The VCF needs a gene annotation such as GENE, SYMBOL, or SnpEff ANN.`
        : "The HPO terms did not match any genes."
    );
  }
  lines.push("Nothing was kept.");
  return lines;
}

/** Columns the variants table accepts. Quality fields stay off the row. */
export function variantInsertRow(variant: ParsedVariant) {
  const { siteQuality: _siteQuality, genotypeQuality: _genotypeQuality, callFilter: _callFilter, ...row } = variant;
  return row;
}
