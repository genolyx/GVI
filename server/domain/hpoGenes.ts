import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type DiseasePhenotype = {
  gene: string;
  /** OMIM or ORPHA id from phenotype_to_genes.txt. Empty when the row has none. */
  diseaseId: string;
  terms: { id: string; name: string }[];
};

export type HpoIndex = {
  byId: Map<string, Set<string>>;
  labelToId: Map<string, string>;
  labels: { id: string; name: string }[];
  /** Gene-disease profiles. One gene can have several diseases. */
  diseasesByGene: Map<string, DiseasePhenotype[]>;
  /** Gene-disease profiles that list this HPO id. Used as a specificity weight. */
  termDiseaseCount: Map<string, number>;
  diseaseProfileCount: number;
};

export type HpoMatch = {
  query: string;
  id: string;
  label: string;
  genes: string[];
};

const cache = new Map<string, { mtimeMs: number; index: HpoIndex }>();

function expandHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
  return value;
}

export function hpoTablePath(): string {
  const override = (process.env.VC_HPO_PATH || "").trim();
  if (override) return expandHome(override);
  const root = expandHome(
    (process.env.VC_DATA_ROOT || "").trim() ||
      path.join(os.homedir(), "gvi-data")
  );
  return path.join(root, "reference", "hpo", "phenotype_to_genes.txt");
}

export function indexPhenotypeToGenes(text: string): HpoIndex {
  const byId = new Map<string, Set<string>>();
  const labelToId = new Map<string, string>();
  const labels: { id: string; name: string }[] = [];
  const buckets = new Map<string, { gene: string; diseaseId: string; terms: Map<string, string> }>();
  const diseasesForTerm = new Map<string, Set<string>>();
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#") || line.startsWith("hpo_id\t")) continue;
    const cols = line.split("\t");
    const id = (cols[0] || "").trim().toUpperCase();
    const name = (cols[1] || "").trim();
    const symbol = (cols[3] || "").trim().toUpperCase();
    const diseaseId = (cols[4] || "").trim();
    if (!id.startsWith("HP:") || !symbol) continue;
    let genes = byId.get(id);
    if (!genes) {
      genes = new Set();
      byId.set(id, genes);
      if (name) {
        labelToId.set(normalizeLabel(name), id);
        labels.push({ id, name });
      }
    }
    genes.add(symbol);
    const bucketKey = `${symbol}|${diseaseId}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = { gene: symbol, diseaseId, terms: new Map() };
      buckets.set(bucketKey, bucket);
    }
    if (!bucket.terms.has(id)) bucket.terms.set(id, name || id);
    let listed = diseasesForTerm.get(id);
    if (!listed) {
      listed = new Set();
      diseasesForTerm.set(id, listed);
    }
    listed.add(bucketKey);
  }
  const diseasesByGene = new Map<string, DiseasePhenotype[]>();
  for (const bucket of buckets.values()) {
    const profile: DiseasePhenotype = {
      gene: bucket.gene,
      diseaseId: bucket.diseaseId,
      terms: Array.from(bucket.terms, ([termId, termName]) => ({ id: termId, name: termName })),
    };
    const list = diseasesByGene.get(bucket.gene);
    if (list) list.push(profile);
    else diseasesByGene.set(bucket.gene, [profile]);
  }
  const termDiseaseCount = new Map<string, number>();
  for (const [termId, diseases] of diseasesForTerm) termDiseaseCount.set(termId, diseases.size);
  return {
    byId,
    labelToId,
    labels,
    diseasesByGene,
    termDiseaseCount,
    diseaseProfileCount: buckets.size,
  };
}

function normalizeLabel(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function loadHpoIndex(): Promise<HpoIndex | null> {
  const file = hpoTablePath();
  let mtimeMs = 0;
  try {
    mtimeMs = (await stat(file)).mtimeMs;
  } catch {
    return null;
  }
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.index;
  const index = indexPhenotypeToGenes(await readFile(file, "utf8"));
  cache.set(file, { mtimeMs, index });
  return index;
}

export function genesForTerms(
  index: HpoIndex,
  raw: string
): { matches: HpoMatch[]; unmatched: string[] } {
  const matches: HpoMatch[] = [];
  const unmatched: string[] = [];
  const seen = new Set<string>();
  for (const token of raw.split(/[\n,;]+/)) {
    const query = token.trim();
    if (!query || seen.has(query.toLowerCase())) continue;
    seen.add(query.toLowerCase());
    const idQuery = query.toUpperCase().replace(/\s+/g, "");
    const directId = /^HP:\d+$/.test(idQuery) ? idQuery : null;
    const exactId =
      directId && index.byId.has(directId)
        ? directId
        : index.labelToId.get(normalizeLabel(query)) || null;
    const ids = new Set<string>();
    if (exactId) ids.add(exactId);
    if (!directId && normalizeLabel(query).length >= 4) {
      const needle = normalizeLabel(query);
      const pattern = new RegExp(
        `(?:^| )${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?: |$)`
      );
      for (const label of index.labels) {
        if (pattern.test(normalizeLabel(label.name))) ids.add(label.id);
      }
    }
    if (ids.size === 0) {
      unmatched.push(query);
      continue;
    }
    for (const id of Array.from(ids)) {
      const label = index.labels.find(item => item.id === id)?.name || id;
      matches.push({
        query,
        id,
        label,
        genes: Array.from(index.byId.get(id) || []).sort(),
      });
    }
  }
  return { matches, unmatched };
}

export type HpoSuggestion = {
  id: string;
  name: string;
  geneCount: number;
};

function wordsCover(query: string, name: string): boolean {
  const words = query.split(" ").filter(word => word.length >= 2);
  if (words.length < 2) return false;
  const nameWords = name.split(" ");
  return words.every(word => nameWords.some(part => part.startsWith(word)));
}

function editDistance(left: string, right: string, max: number): number {
  if (Math.abs(left.length - right.length) > max) return max + 1;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      const value = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + cost
      );
      current.push(value);
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    previous = current;
  }
  return previous[right.length] ?? max + 1;
}

/** Rank HPO labels by how close they are to what the user has typed. */
export function searchHpoTerms(
  index: HpoIndex,
  raw: string,
  limit = 8
): HpoSuggestion[] {
  const pieces = raw
    .split(/[\n,;]+/)
    .map(piece => piece.trim())
    .filter(Boolean);
  if (pieces.length > 1) {
    const seen = new Set<string>();
    const merged: HpoSuggestion[] = [];
    for (const piece of pieces) {
      for (const hit of searchHpoTerms(index, piece, 1)) {
        if (seen.has(hit.id)) continue;
        seen.add(hit.id);
        merged.push(hit);
      }
    }
    return merged;
  }

  const query = normalizeLabel(raw);
  const compact = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  const idDigits = compact.startsWith("HP")
    ? compact.slice(2)
    : /^\d+$/.test(compact)
      ? compact
      : "";
  if (query.length < 2 && idDigits.length < 3) return [];

  const ranked: { id: string; name: string; score: number }[] = [];
  for (const label of index.labels) {
    const name = normalizeLabel(label.name);
    const digits = label.id.slice(3);
    let score = 100;
    if (idDigits && digits === idDigits) score = 0;
    else if (idDigits.length >= 3 && digits.startsWith(idDigits)) score = 1;
    else if (query.length >= 2 && name === query) score = 2;
    else if (query.length >= 2 && name.startsWith(query)) score = 3;
    else if (
      query.length >= 2 &&
      wordsCover(query, name)
    )
      score = 4;
    else if (
      query.length >= 2 &&
      name.split(" ").some(word => word.startsWith(query))
    )
      score = 4;
    else if (query.length >= 4 && name.includes(query)) score = 5;
    else if (query.length >= 5) {
      const max = query.length >= 6 ? 2 : 1;
      let best = max + 1;
      for (const word of name.split(" "))
        best = Math.min(best, editDistance(query, word, max));
      if (Math.abs(name.length - query.length) <= max)
        best = Math.min(best, editDistance(query, name, max));
      if (best <= max) score = 10 + best;
    }
    if (score < 100) ranked.push({ id: label.id, name: label.name, score });
  }
  ranked.sort(
    (left, right) =>
      left.score - right.score ||
      left.name.length - right.name.length ||
      left.name.localeCompare(right.name)
  );
  return ranked.slice(0, limit).map(item => ({
    id: item.id,
    name: item.name,
    geneCount: index.byId.get(item.id)?.size ?? 0,
  }));
}

export type HpoGeneGroup = {
  query: string;
  id: string;
  label: string;
  genes: string[];
};

/** Genes grouped by the HPO phenotype that contributed them, in the order the terms were entered. */
export async function hpoGeneGroupsForText(raw: string): Promise<HpoGeneGroup[]> {
  if (!raw.trim()) return [];
  const index = await loadHpoIndex();
  if (!index) return [];
  return genesForTerms(index, raw).matches.map(match => ({
    query: match.query,
    id: match.id,
    label: match.label,
    genes: [...match.genes].sort((left, right) => left.localeCompare(right)),
  }));
}

export function geneSetFromMatches(matches: HpoMatch[]): Set<string> {
  const genes = new Set<string>();
  for (const match of matches) {
    for (const gene of match.genes) genes.add(gene);
  }
  return genes;
}
