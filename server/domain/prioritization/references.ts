import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { hpoTablePath } from "../hpoGenes";
import { indexClinGenDosage, type ClinGenDosage } from "./clingenDosage";
import { parseHpObo, type HpoOntology } from "./ontology";

function expandHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
  return value;
}

function dataRoot(): string {
  return expandHome(
    (process.env.VC_DATA_ROOT || "").trim() || path.join(os.homedir(), "gvi-data")
  );
}

export function hpOboPath(): string {
  return path.join(path.dirname(hpoTablePath()), "hp.obo");
}

export function clingenDosagePath(): string {
  const override = (process.env.VC_CLINGEN_PATH || "").trim();
  if (override) return expandHome(override);
  return path.join(dataRoot(), "reference", "clingen", "ClinGen_gene_curation_list_GRCh38.tsv");
}

type Cache<T> = { file: string; mtimeMs: number; value: T };

let ontologyCache: Cache<HpoOntology> | null = null;
let dosageCache: Cache<Map<string, ClinGenDosage>> | null = null;

async function readCached<T>(
  file: string,
  cache: Cache<T> | null,
  parse: (text: string) => T
): Promise<{ cache: Cache<T> | null; value: T | null }> {
  let mtimeMs = 0;
  try {
    mtimeMs = (await stat(file)).mtimeMs;
  } catch {
    return { cache: null, value: null };
  }
  if (cache && cache.file === file && cache.mtimeMs === mtimeMs) {
    return { cache, value: cache.value };
  }
  const value = parse(await readFile(file, "utf8"));
  return { cache: { file, mtimeMs, value }, value };
}

export async function loadPriorityOntology(): Promise<HpoOntology | null> {
  const loaded = await readCached(hpOboPath(), ontologyCache, parseHpObo);
  ontologyCache = loaded.cache;
  return loaded.value;
}

export async function loadPriorityDosage(): Promise<Map<string, ClinGenDosage> | null> {
  const loaded = await readCached(clingenDosagePath(), dosageCache, indexClinGenDosage);
  dosageCache = loaded.cache;
  return loaded.value;
}
