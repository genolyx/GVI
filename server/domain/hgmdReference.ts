import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";

export const HGMD_RELEASES = {
  "2025.4": "HGMD_2025_V4_hg38.xltx",
  "2026.2": "HGMD_2026_V2_hg38.xltx",
} as const;
export type HgmdSelection = keyof typeof HGMD_RELEASES;
type Env = Record<string, string | undefined>;
const expand = (p: string) => p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
export function parseHgmdSelection(value: string): HgmdSelection | null {
  const v = value.trim();
  return Object.prototype.hasOwnProperty.call(HGMD_RELEASES, v) ? v as HgmdSelection : null;
}
export function hgmdDirectory(env: Env, dataRoot: string): string {
  return expand((env.VC_HGMD_DIR || "").trim()) || path.join(dataRoot, "reference", "hgmd");
}
async function available(file: string) {
  try { const s = await stat(file); return s.isFile() && s.size > 0; } catch { return false; }
}
export async function inspectHgmdReference(env: Env, dataRoot: string) {
  const dir = hgmdDirectory(env, dataRoot);
  const options = await Promise.all(Object.entries(HGMD_RELEASES).map(async ([value, filename]) => ({
    value: value as HgmdSelection, label: `${value} · GRCh38`, location: path.join(dir, filename), ready: await available(path.join(dir, filename)),
  })));
  let selected: HgmdSelection | null = null;
  try {
    selected = parseHgmdSelection(await readFile(path.join(dataRoot, "hgmd-source"), "utf8"));
    if (!selected) throw new Error("Invalid saved GXDB version.");
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  const explicit = expand((env.VC_HGMD_PATH || "").trim());
  const location = selected ? path.join(dir, HGMD_RELEASES[selected]) : explicit || path.join(dir, HGMD_RELEASES["2025.4"]);
  const inferred = Object.entries(HGMD_RELEASES).find(([, filename]) => filename.toLowerCase() === path.basename(location).toLowerCase())?.[0] as HgmdSelection | undefined;
  return { options, location, selected: selected ?? inferred ?? null, ready: await available(location) };
}
export async function saveHgmdSelection(env: Env, dataRoot: string, value: string) {
  const version = parseHgmdSelection(value);
  if (!version) throw new Error("Unsupported GXDB version.");
  const file = path.join(hgmdDirectory(env, dataRoot), HGMD_RELEASES[version]);
  if (!(await available(file))) throw new Error(`GXDB ${version} file is not installed.`);
  await mkdir(dataRoot, { recursive: true });
  const temp = path.join(dataRoot, `hgmd-source.${randomUUID()}.tmp`);
  await writeFile(temp, `${version}\n`, { encoding: "utf8", mode: 0o640 });
  await rename(temp, path.join(dataRoot, "hgmd-source"));
  return { version, location: file };
}
