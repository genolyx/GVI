import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { hpoTablePath } from "../hpoGenes";
import type { OmimAssociation } from "../omimCatalog";

/** Same HPO release as phenotype_to_genes.txt. The name column is what the workbench shows. */
export function diseaseNamePath(): string {
  return path.join(path.dirname(hpoTablePath()), "phenotype.hpoa");
}

/** First disease_name for each database_id. Later annotation rows repeat the same name. */
export function indexDiseaseNames(text: string): Map<string, string> {
  const names = new Map<string, string>();
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end);
    start = end + 1;
    if (!line || line.charCodeAt(0) === 35) continue;
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const id = line.slice(0, tab).trim();
    if (!id || id === "database_id" || names.has(id)) continue;
    const next = line.indexOf("\t", tab + 1);
    const name = (next < 0 ? line.slice(tab + 1) : line.slice(tab + 1, next)).trim();
    if (name) names.set(id, name);
  }
  return names;
}

export function omimDiseaseName(
  catalog: Map<string, OmimAssociation[]> | undefined,
  gene: string,
  diseaseId: string
): string {
  if (!diseaseId.startsWith("OMIM:")) return "";
  const mim = diseaseId.slice("OMIM:".length);
  const rows = catalog?.get(gene.trim().toUpperCase()) ?? [];
  return rows.find(row => row.omimId === mim)?.disease || "";
}

/** HPO annotation name, then the OMIM gold-list name, then the identifier. */
export function diseaseLabel(
  diseaseId: string,
  names: ReadonlyMap<string, string> | null | undefined,
  omimName?: string | null
): string {
  const fromFile = names?.get(diseaseId)?.trim();
  if (fromFile) return fromFile;
  const fromOmim = (omimName || "").trim();
  if (fromOmim) return fromOmim;
  return diseaseId;
}

type Cache = { file: string; mtimeMs: number; names: Map<string, string> };
let cache: Cache | null = null;

export async function loadDiseaseNames(): Promise<Map<string, string>> {
  const file = diseaseNamePath();
  try {
    const info = await stat(file);
    if (cache && cache.file === file && cache.mtimeMs === info.mtimeMs) return cache.names;
    const names = indexDiseaseNames(await readFile(file, "utf8"));
    cache = { file, mtimeMs: info.mtimeMs, names };
    return names;
  } catch {
    return new Map();
  }
}
