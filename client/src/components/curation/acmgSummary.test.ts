import { describe, expect, it } from "vitest";
import type { CurationDocument } from "@shared/curation/document";
import { criterionEvidence } from "../../pages/workbench/acmgSummary";

function doc(patch: {
  consequence: string;
  exonRank?: number;
  exonTotal?: number;
  gnomadAf?: number | null;
  dsDl?: number | null;
  dsDg?: number | null;
  revel?: number | null;
  cadd?: number | null;
  parsed?: Record<string, unknown>;
}): CurationDocument {
  return {
    variant: {
      consequence: patch.consequence,
      hgvsC: "c.444+1G>A",
      hgvsP: null,
      exon: { rank: patch.exonRank ?? 3, total: 14, codingRank: null, codingTotal: null, mrnaTotal: patch.exonTotal ?? 15 },
    },
    scores: {
      gnomadAf: patch.gnomadAf ?? 0,
      caddPhred: patch.cadd ?? 22.7,
      revelScore: patch.revel ?? 0,
      spliceAi: { dsAg: 0.01, dsAl: 0.01, dsDg: patch.dsDg ?? 0.94, dsDl: patch.dsDl ?? 1, dpAg: null, dpAl: null, dpDg: null, dpDl: null, fetched: true, source: "broad" },
      pangolin: { dsSg: null, dsSl: null, dpSg: null, dpSl: null, fetched: false },
    },
    engine: { parsedData: patch.parsed ?? {} },
  } as CurationDocument;
}

describe("criterion evidence sentences", () => {
  it("cites the out-of-frame splice finding from the review", () => {
    const sentence = criterionEvidence(
      doc({
        consequence: "splice_donor_variant&intron_variant",
        parsed: {
          splice_is_in_frame: false,
          nmd_escape: false,
          nmd_escape_truncation_fraction: 0.7956,
          exon_skip_predicted_hgvs_p: "p.Glu107fsTer5",
          clingen_haplo_score: "3",
        },
      }),
      "PVS1",
      "Canonical splice predicted out-of-frame (presumed NMD)"
    );
    expect(sentence).toBe(
      "Out-of-frame donor splice at exon 3 of 15 (SpliceAI donor loss 1.00) predicts p.Glu107fsTer5, losing 79.6% of the protein, and NMD is expected."
    );
  });

  it("asks for a mechanism lookup only when ClinGen returns no haploinsufficiency score", () => {
    const sentence = criterionEvidence(
      doc({
        consequence: "splice_donor_variant&intron_variant",
        parsed: {
          splice_is_in_frame: false,
          nmd_escape: false,
          nmd_escape_truncation_fraction: 0.7956,
          exon_skip_predicted_hgvs_p: "p.Glu107fsTer5",
          disease_mechanism: "Unknown",
          clingen_haplo_score: "N/A",
        },
      }),
      "PVS1",
      "Canonical splice predicted out-of-frame (presumed NMD)"
    );
    expect(sentence).toContain("Mechanism unknown — look up.");
  });

  it("states PVS1 without a lookup when ClinGen returned a score", () => {
    const frameshift = {
      consequence: "frameshift_variant",
      parsed: {
        disease_mechanism: "Unknown",
        nmd_escape: false,
        nmd_escape_truncation_fraction: 0.237,
      },
    };
    const lof = criterionEvidence(doc({ ...frameshift, parsed: { ...frameshift.parsed, clingen_haplo_score: "3" } }), "PVS1", "null");
    const recessive = criterionEvidence(doc({ ...frameshift, parsed: { ...frameshift.parsed, clingen_haplo_score: "30" } }), "PVS1", "null");
    expect(lof).not.toContain("look up");
    expect(recessive).not.toContain("look up");
    expect(lof).toContain("NMD is expected");
  });

  it("cites downstream P/LP and PMIDs when an NMD-escape product removes under 10%", () => {
    const sentence = criterionEvidence(
      doc({
        consequence: "missense_variant",
        parsed: {
          nmd_escape: true,
          nmd_escape_truncation_fraction: 0.0846,
          clingen_haplo_score: "3",
          downstream_pathogenic_hits: [
            { label: "c.2051T>C (Pathogenic)", source: "clinvar", pmids: ["9712540"] },
            { label: "c.2056T>G (HGMD DM)", source: "hgmd", pmids: ["20859061", "33920672"] },
          ],
        },
      }),
      "PVS1",
      "Exon-internal cryptic splice escapes NMD; frameshift removes a C-terminal region that harbors downstream P/LP evidence"
    );
    expect(sentence).toBe(
      "NMD is not predicted and 8.5% of the protein is removed, which is under 10%. PVS1 uses 2 downstream pathogenic or likely pathogenic variants (1 ClinVar, 1 HGMD)."
    );
  });

  it("cites upstream P/LP before the next methionine for a 5′ re-initiation under 10%", () => {
    const sentence = criterionEvidence(
      doc({
        consequence: "nonsense",
        parsed: {
          consequence: "nonsense",
          met_reinitiation: true,
          nmd_escape: true,
          nmd_escape_truncation_fraction: 0.015,
          next_methionine_position: 44,
          clingen_haplo_score: "3",
          upstream_pathogenic_hits: [
            { label: "c.70C>T (Pathogenic)", source: "clinvar" },
            { label: "c.74_75del (Pathogenic)", source: "clinvar" },
            { label: "c.74_75delAA (HGMD DM)", source: "hgmd" },
            { label: "c.15A>G (HGMD DM?)", source: "hgmd" },
            { label: "c.853_859del (Pathogenic)", source: "clinvar", position: 2 },
          ],
        },
      }),
      "PVS1",
      "Start-loss truncates <10%, but bypasses upstream P/LP evidence"
    );
    expect(sentence).toBe(
      "NMD is not predicted and 1.5% of the protein is removed, which is under 10%. Before the next methionine there are 4 catalogue variants (2 ClinVar, 2 HGMD). PVS1 uses the 3 pathogenic or likely pathogenic variants (2 ClinVar, 1 HGMD); 1 HGMD row is DM?."
    );
  });

  it("does not treat a 1.5% re-initiation as PVS1 when nothing upstream qualifies", () => {
    const sentence = criterionEvidence(
      doc({
        consequence: "nonsense",
        parsed: {
          consequence: "nonsense",
          met_reinitiation: true,
          nmd_escape: true,
          nmd_escape_truncation_fraction: 0.015,
          next_methionine_position: 44,
          clingen_haplo_score: "3",
          upstream_pathogenic_hits: [{ label: "c.853_859del (Pathogenic)", source: "clinvar", position: 2 }],
        },
      }),
      "PVS1",
      "Start-loss truncates <10%, but bypasses upstream P/LP evidence"
    );
    expect(sentence).toBe("Start-loss truncates <10%, but bypasses upstream P/LP evidence");
  });

  it("uses the exon-skip fraction when an in-frame splice has no NMD truncation", () => {
    const sentence = criterionEvidence(
      doc({
        consequence: "splice_donor_variant",
        exonRank: 2,
        exonTotal: 5,
        parsed: {
          splice_is_in_frame: true,
          nmd_escape: true,
          nmd_escape_truncation_fraction: 0,
          splice_fraction_lost: 0.23411371237458195,
          skipped_exon_pathogenic_hit_count: 4,
          clingen_haplo_score: "N/A",
        },
      }),
      "PVS1_Strong",
      "In-frame splice skip removes >= 10% of the protein (23.4%). Mechanism unknown."
    );
    expect(sentence).toBe(
      "In-frame donor skip of exon 2 of 5 removes 23.4% of the protein, and the skipped exon has 4 ClinVar pathogenic or likely pathogenic variants. Mechanism unknown — look up."
    );
  });

  it("leaves a sub-threshold REVEL out of PP3 evidence", () => {
    const sentence = criterionEvidence(
      doc({
        consequence: "missense_variant",
        dsDg: 0,
        dsDl: 0.01,
        revel: 0.383,
        cadd: 27.6,
        parsed: { metadome_intolerant: true },
      }),
      "PP3",
      "Multiple lines of computational evidence support a deleterious effect"
    );
    expect(sentence).toBe(
      "CADD is 27.6, which supports a deleterious effect, and MetaDome indicates an intolerant residue."
    );
    expect(sentence).not.toContain("REVEL");
  });

  it("cites REVEL for PP3 only at the deleterious cutoff", () => {
    const sentence = criterionEvidence(
      doc({ consequence: "missense_variant", dsDg: 0, dsDl: 0.01, revel: 0.7, cadd: 10 }),
      "PP3",
      "REVEL supports a deleterious effect"
    );
    expect(sentence).toBe("REVEL is 0.700, which supports a deleterious effect.");
  });

  it("cites the gnomAD frequency for PM2", () => {
    const sentence = criterionEvidence(doc({ consequence: "splice_donor_variant", gnomadAf: 0 }), "PM2", "rare");
    expect(sentence).toBe("gnomAD allele frequency is 0, so the variant is absent or extremely rare.");
  });
});
