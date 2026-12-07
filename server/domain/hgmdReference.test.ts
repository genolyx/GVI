import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HGMD_RELEASES, inspectHgmdReference, saveHgmdSelection } from "./hgmdReference";
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
 const root = await mkdtemp(path.join(os.tmpdir(), "gxdb-selection-")); roots.push(root);
 const dir = path.join(root, "catalog"); await mkdir(dir);
 for (const filename of Object.values(HGMD_RELEASES)) await writeFile(path.join(dir, filename), "fixture");
 return { root, dir, env: { VC_HGMD_DIR: dir, VC_HGMD_PATH: path.join(dir, HGMD_RELEASES["2025.4"]) } };
}
describe("GXDB version selection", () => {
 it("keeps the old configured release and lists both installed workbooks", async () => {
  const f = await fixture(); const c = await inspectHgmdReference(f.env, f.root);
  expect(c.selected).toBe("2025.4"); expect(c.location).toBe(f.env.VC_HGMD_PATH);
  expect(c.options.map(o => [o.value, o.ready])).toEqual([["2025.4", true], ["2026.2", true]]);
 });
 it("persists the new version and supports switching back", async () => {
  const f = await fixture(); await saveHgmdSelection(f.env, f.root, "2026.2");
  expect((await inspectHgmdReference(f.env, f.root)).location).toBe(path.join(f.dir, HGMD_RELEASES["2026.2"]));
  await saveHgmdSelection(f.env, f.root, "2025.4");
  expect((await inspectHgmdReference(f.env, f.root)).selected).toBe("2025.4");
  expect(await readFile(path.join(f.root, "hgmd-source"), "utf8")).toBe("2025.4\n");
 });
 it("rejects missing or empty files without changing the saved selection", async () => {
  const f = await fixture(); await saveHgmdSelection(f.env, f.root, "2025.4");
  await writeFile(path.join(f.dir, HGMD_RELEASES["2026.2"]), "");
  await expect(saveHgmdSelection(f.env, f.root, "2026.2")).rejects.toThrow("not installed");
  expect((await inspectHgmdReference(f.env, f.root)).selected).toBe("2025.4");
 });
 it("rejects path traversal and unsupported releases", async () => {
  const f = await fixture();
  for (const value of ["../../other", "2027.1", "__proto__"]) await expect(saveHgmdSelection(f.env, f.root, value)).rejects.toThrow("Unsupported");
 });
 it("does not silently fall back when the saved version is invalid", async () => {
  const f = await fixture(); await writeFile(path.join(f.root, "hgmd-source"), "bad\n");
  await expect(inspectHgmdReference(f.env, f.root)).rejects.toThrow("Invalid");
 });
});
