import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { clingenDosagePath } from "./references";

/**
 * MONDO disease ids from ClinGen, with the OMIM and ORPHA ids Mondo lists for
 * the same disease. One direction is enough to test either id.
 */
export function indexMondoXrefs(text: string): Map<string, string[]> {
  const links = new Map<string, Set<string>>();
  const add = (left: string, right: string) => {
    if (!left || !right || left === right) return;
    const bucket = links.get(left) ?? new Set<string>();
    bucket.add(right);
    links.set(left, bucket);
  };
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("mondo_id")) continue;
    const [mondoRaw, xrefRaw] = line.split("\t");
    const mondo = (mondoRaw || "").trim().toUpperCase();
    const xref = (xrefRaw || "").trim().toUpperCase();
    if (!mondo.startsWith("MONDO:") || (!xref.startsWith("OMIM:") && !xref.startsWith("ORPHA:"))) continue;
    add(mondo, xref);
    add(xref, mondo);
  }
  return new Map(Array.from(links, ([id, values]) => [id, Array.from(values)]));
}

type Cache = { file: string; mtimeMs: number; value: Map<string, string[]> };
let cache: Cache | null = null;

export function mondoXrefPath(): string {
  return path.join(path.dirname(clingenDosagePath()), "mondo_xrefs.tsv");
}

export async function loadMondoEquivalents(): Promise<Map<string, string[]>> {
  const file = mondoXrefPath();
  let mtimeMs = 0;
  try {
    mtimeMs = (await stat(file)).mtimeMs;
  } catch {
    return new Map();
  }
  if (cache && cache.file === file && cache.mtimeMs === mtimeMs) return cache.value;
  const value = indexMondoXrefs(await readFile(file, "utf8"));
  cache = { file, mtimeMs, value };
  return value;
}
