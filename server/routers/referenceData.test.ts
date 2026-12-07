import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ set: vi.fn(), inspect: vi.fn() }));
vi.mock("../domain/referenceData", () => ({ setHgmdSource: mocks.set, inspectReferenceData: mocks.inspect, listSavedLiterature: vi.fn(), setClinvarSource: vi.fn(), setGnomadSource: vi.fn() }));
import { referenceDataRouter } from "./referenceData";
const caller = (role: string | null) => referenceDataRouter.createCaller({ user: role ? { id: 1, role } as any : null, req: {} as any, res: {} as any });
beforeEach(() => { vi.resetAllMocks(); mocks.inspect.mockResolvedValue({ sources: [] }); });
describe("GXDB source API", () => {
 it("lets a platform admin select each supported release", async () => {
  for (const version of ["2025.4", "2026.2"] as const) await caller("admin").setHgmdSource({ version });
  expect(mocks.set.mock.calls).toEqual([["2025.4"], ["2026.2"]]);
 });
 it("rejects anonymous and non-admin requests", async () => {
  for (const role of [null, "user"]) await expect(caller(role).setHgmdSource({ version: "2026.2" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(mocks.set).not.toHaveBeenCalled();
 });
 it("rejects arbitrary paths before calling the setter", async () => {
  await expect(caller("admin").setHgmdSource({ version: "../../other" as any })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(mocks.set).not.toHaveBeenCalled();
 });
 it("surfaces an unavailable version as a request error", async () => {
  mocks.set.mockRejectedValue(new Error("GXDB 2026.2 file is not installed."));
  await expect(caller("admin").setHgmdSource({ version: "2026.2" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
 });
});
