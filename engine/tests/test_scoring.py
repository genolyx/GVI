"""Unit tests for the extracted scoring module (vc_engine.scoring).

These are fast and dependency-free (no engine load, no network). They lock in
the optional institutional score-to-label helper and ACMG rules.
"""
import pytest

from vc_engine.scoring import classify_score, apply_rubric, apply_acmg, combine_acmg_criteria
from vc_engine.clinvar import clinvar_portal_url


@pytest.mark.parametrize(
    "total,label",
    [
        (6.0, "Pathogenic (P)"),
        (5.0, "Pathogenic (P)"),
        (4.5, "Likely Pathogenic (LP)"),
        (3.0, "Likely Pathogenic (LP)"),
        (2.5, "VUS Pathogenic (VUSP)"),
        (0.5, "VUS Pathogenic (VUSP)"),
        (0.0, "VUS"),
        (-0.5, "VUS Benign (VUSB)"),
        (-2.5, "VUS Benign (VUSB)"),
        (-3.0, "Likely Benign (LB)"),
        (-4.5, "Likely Benign (LB)"),
        (-5.0, "Benign (B)"),
    ],
)
def test_classify_score_boundaries(total, label):
    assert classify_score(total)["label"] == label


def test_classify_score_class_buckets():
    assert classify_score(5.0)["class"] == "pathogenic"
    assert classify_score(0.0)["class"] == "vus"
    assert classify_score(-5.0)["class"] == "benign"


def test_apply_rubric_disabled_by_default():
    out = apply_rubric({"consequence": "missense", "c_dot": "c.1A>G"})
    assert out["enabled"] is False
    assert out["total"] is None
    assert out["breakdown"] == []
    assert out["classification"] is None


def test_apply_rubric_custom_hook(monkeypatch):
    import sys
    import types

    mod = types.ModuleType("inst_score_test_mod")

    def score(_variant_data, splice_points=None, nmd_points=None):
        return {
            "total": 1.0,
            "breakdown": [{"reason": "lab rule", "points": 1.0}],
        }

    mod.score = score
    sys.modules["inst_score_test_mod"] = mod
    monkeypatch.setenv("VC_INSTITUTIONAL_SCORING", "inst_score_test_mod:score")
    out = apply_rubric({"consequence": "missense", "c_dot": "c.1A>G"})
    assert out["enabled"] is True
    assert out["total"] == 1.0
    assert out["classification"]["label"] == "VUS Pathogenic (VUSP)"


def test_apply_acmg_ba1_high_af():
    out = apply_acmg({"consequence": "missense", "gnomad_af": 0.06})
    codes = {c["code"] for c in out["criteria"]}
    assert "BA1" in codes
    assert out["classification"]["label"] == "Benign"


def test_apply_acmg_pm2_rare():
    out = apply_acmg({"consequence": "missense", "gnomad_af": 0.00005})
    codes = {c["code"] for c in out["criteria"]}
    assert "PM2" in codes


def test_apply_acmg_start_loss_over_10_percent_is_pvs1_when_mechanism_unknown():
    out = apply_acmg({
        "consequence": "start_lost",
        "disease_mechanism": "Unknown",
        "nmd_escape_truncation_fraction": 0.154,
    })
    codes = {c["code"] for c in out["criteria"]}
    assert "PVS1" in codes


def test_apply_acmg_start_loss_under_10_percent_unknown_mechanism_is_not_pvs1():
    out = apply_acmg({
        "consequence": "start_lost",
        "disease_mechanism": "Unknown",
        "nmd_escape_truncation_fraction": 0.04,
    })
    assert "PVS1" not in {c["code"] for c in out["criteria"]}


def test_apply_acmg_gof_blocks_start_loss_pvs1():
    out = apply_acmg({
        "consequence": "start_lost",
        "disease_mechanism": "GOF",
        "nmd_escape_truncation_fraction": 0.154,
    })
    assert "PVS1" not in {c["code"] for c in out["criteria"]}


def test_apply_acmg_frameshift_over_10_percent_nmd_escape_ignores_downstream():
    out = apply_acmg({
        "consequence": "frameshift",
        "nmd_escape": True,
        "nmd_escape_truncation_fraction": 0.749,
        "has_downstream_pathogenic": True,
        "auto_scrambled_pathogenic": True,
        "disease_mechanism": "LOF",
    })
    pvs1 = [c for c in out["criteria"] if c["code"] == "PVS1"]
    assert len(pvs1) == 1
    assert "removes >10%" in pvs1[0]["desc"]
    assert "downstream" not in pvs1[0]["desc"]


def test_apply_acmg_null_variant_unknown_mechanism_is_pvs1_labeled_unknown():
    out = apply_acmg({
        "consequence": "nonsense",
        "disease_mechanism": "Unknown",
        "clingen_haplo_score": "N/A",
    })
    pvs1 = [c for c in out["criteria"] if c["code"] == "PVS1"]
    assert len(pvs1) == 1
    assert "Mechanism unknown" in pvs1[0]["desc"]


def test_apply_acmg_pvs1_null_lof_gene():
    out = apply_acmg({"consequence": "nonsense", "disease_mechanism": "LOF"})
    codes = {c["code"] for c in out["criteria"]}
    assert "PVS1" in codes


def test_apply_acmg_no_pvs1_for_gof():
    out = apply_acmg({"consequence": "nonsense", "disease_mechanism": "GOF"})
    codes = {c["code"] for c in out["criteria"]}
    assert "PVS1" not in codes


def test_apply_acmg_pvs1_alone_is_vus():
    out = apply_acmg({"consequence": "nonsense", "disease_mechanism": "LOF"})
    assert {c["code"] for c in out["criteria"]} == {"PVS1"}
    assert out["classification"]["label"] == "VUS"


def test_apply_acmg_pvs1_pm2_is_likely_pathogenic():
    out = apply_acmg({"consequence": "nonsense", "disease_mechanism": "LOF", "gnomad_af": 0})
    codes = {c["code"] for c in out["criteria"]}
    assert codes == {"PVS1", "PM2"}
    assert out["classification"]["label"] == "Likely Pathogenic"


def test_apply_acmg_no_pm2_when_af_missing():
    out = apply_acmg({"consequence": "missense"})
    assert "PM2" not in {c["code"] for c in out["criteria"]}


def test_apply_acmg_bs2_when_gnomad_has_a_homozygote():
    out = apply_acmg({"consequence": "missense", "gnomad_af": 0.002, "gnomad_nhomalt": 2})
    match = next(c for c in out["criteria"] if c["code"] == "BS2")
    assert match["weight"] == "strong"
    assert "2 homozygous genotypes" in match["desc"]


def test_apply_acmg_no_bs2_without_homozygotes():
    out = apply_acmg({"consequence": "missense", "gnomad_af": 0.002, "gnomad_nhomalt": 0})
    assert "BS2" not in {c["code"] for c in out["criteria"]}


def test_apply_acmg_ba1_at_five_percent():
    out = apply_acmg({"consequence": "missense", "gnomad_af": 0.05})
    assert "BA1" in {c["code"] for c in out["criteria"]}
    assert out["classification"]["label"] == "Benign"


def test_apply_acmg_ps1_requires_identical_protein_change():
    out = apply_acmg({
        "consequence": "missense",
        "alternate_alleles": [{"vid": "1", "hgvs_c": "c.100A>C"}],
    })
    assert "PS1" not in {c["code"] for c in out["criteria"]}
    out = apply_acmg({"consequence": "missense", "identical_pathogenic": True})
    assert "PS1" in {c["code"] for c in out["criteria"]}


def test_apply_acmg_no_bp4_from_spliceai_on_nonsense():
    out = apply_acmg({
        "consequence": "nonsense",
        "disease_mechanism": "LOF",
        "spliceai_ds_ag": 0.05,
    })
    assert "BP4" not in {c["code"] for c in out["criteria"]}


def test_apply_acmg_synonymous_quiet_splice_and_low_cadd_is_bp7():
    out = apply_acmg({
        "consequence": "synonymous_variant",
        "cadd_phred": 0.188,
        "spliceai_ds_ag": 0.065,
        "gnomad_af": 0,
    })
    codes = {c["code"] for c in out["criteria"]}
    assert "BP7" in codes
    assert "PP3" not in codes
    assert out["classification"]["label"] == "VUS"


def test_apply_acmg_synonymous_splice_effect_is_pp3_not_bp7():
    out = apply_acmg({
        "consequence": "synonymous_variant",
        "cadd_phred": 0.2,
        "spliceai_ds_dg": 0.8,
    })
    codes = {c["code"] for c in out["criteria"]}
    assert "PP3" in codes
    assert "BP7" not in codes


def test_apply_acmg_synonymous_without_cadd_is_not_bp7():
    out = apply_acmg({
        "consequence": "synonymous_variant",
        "cadd_phred": 0,
        "spliceai_ds_ag": 0.05,
    })
    assert "BP7" not in {c["code"] for c in out["criteria"]}


def test_apply_acmg_inframe_deletion_is_pm4():
    out = apply_acmg({"consequence": "inframe_deletion", "gnomad_af": 0})
    codes = [c["code"] for c in out["criteria"]]
    assert codes.count("PM4") == 1
    assert "PVS1" not in codes


def test_apply_acmg_stop_loss_is_pm4():
    out = apply_acmg({"consequence": "stop_lost", "disease_mechanism": "LOF"})
    codes = {c["code"] for c in out["criteria"]}
    assert "PM4" in codes
    assert "PVS1" not in codes


def test_apply_acmg_inframe_deletion_low_spliceai_is_not_bp4():
    out = apply_acmg({
        "consequence": "inframe_deletion",
        "spliceai_ds_ag": 0,
        "spliceai_ds_al": 0.016,
        "spliceai_ds_dg": 0.003,
        "spliceai_ds_dl": 0.002,
        "cadd_phred": 0,
        "revel_score": 0,
        "gnomad_af": 0,
    })
    assert "BP4" not in {c["code"] for c in out["criteria"]}


def test_apply_acmg_no_bp4_when_spliceai_is_missing():
    out = apply_acmg({
        "consequence": "splice_region_variant",
        "spliceai_ds_ag": 0,
        "spliceai_ds_al": 0,
        "spliceai_ds_dg": 0,
        "spliceai_ds_dl": 0,
    })
    assert "BP4" not in {c["code"] for c in out["criteria"]}


def test_apply_acmg_splice_region_low_spliceai_is_bp4():
    out = apply_acmg({
        "consequence": "splice_region_variant",
        "spliceai_ds_dl": 0.05,
    })
    assert "BP4" in {c["code"] for c in out["criteria"]}


def test_apply_acmg_exon_internal_cryptic_nmd_is_not_pvs1():
    out = apply_acmg({
        "consequence": "missense_variant",
        "disease_mechanism": "LOF",
        "nmd_escape": False,
        "nmd_escape_truncation_fraction": 0.42,
        "splice_viz_exon_internal_cryptic": True,
        "splice_is_in_frame": False,
        "is_splice_frameshift": True,
        "cryptic_gain_outcome": {"deleted_nt": 19, "in_frame": False, "whole_exon_skip": False},
        "spliceai_ds_ag": 0.62,
    })
    codes = {c["code"] for c in out["criteria"]}
    assert "PVS1" not in codes
    assert "PVS1_Strong" not in codes
    assert "PP3" in codes


def test_apply_acmg_no_pp3_stacked_with_pvs1():
    out = apply_acmg({
        "consequence": "splice_donor_variant",
        "disease_mechanism": "LOF",
        "splice_is_in_frame": False,
        "spliceai_ds_dl": 0.9,
    })
    codes = {c["code"] for c in out["criteria"]}
    assert "PVS1" in codes
    assert "PP3" not in codes


def test_apply_acmg_pvs1_from_clingen_hi_when_mechanism_unknown():
    out = apply_acmg({
        "consequence": "nonsense",
        "disease_mechanism": "Unknown",
        "clingen_haplo_score": "3",
    })
    assert "PVS1" in {c["code"] for c in out["criteria"]}


def test_apply_acmg_pvs1_when_clingen_hi_3_overrides_gof():
    out = apply_acmg({
        "consequence": "nonsense",
        "disease_mechanism": "GOF",
        "clingen_haplo_score": "3",
    })
    assert "PVS1" in {c["code"] for c in out["criteria"]}


def test_truncating_plp_sets_unknown_mechanism_to_lof_when_hi_is_not_3():
    from vc_engine.scoring import apply_lof_mechanism_from_truncating_plp

    unknown = {
        "disease_mechanism": "Unknown",
        "clingen_haplo_score": "N/A",
        "clinvar_gene_truncating_plp_count": 4,
        "clinvar_gene_truncating_plp_source": "esearch",
    }
    evidence = apply_lof_mechanism_from_truncating_plp(unknown)
    assert unknown["disease_mechanism"] == "LOF"
    assert evidence["support"] == "Yes"
    assert evidence["disease_mechanism"] == "LOF"
    assert "4 other truncating" in evidence["note"]

    definitive = {
        "disease_mechanism": "Unknown",
        "clingen_haplo_score": "3",
        "clinvar_gene_truncating_plp_count": 9,
        "clinvar_gene_truncating_plp_source": "local_vcf",
    }
    hi3 = apply_lof_mechanism_from_truncating_plp(definitive)
    assert definitive["disease_mechanism"] == "Unknown"
    assert hi3["support"] == "No"
    assert "context only" in hi3["note"]

    gain = {
        "disease_mechanism": "GOF",
        "clingen_haplo_score": "1",
        "clinvar_gene_truncating_plp_count": 2,
        "clinvar_gene_truncating_plp_source": "local_vcf",
    }
    kept = apply_lof_mechanism_from_truncating_plp(gain)
    assert gain["disease_mechanism"] == "GOF"
    assert kept["support"] == "Yes"
    assert kept["disease_mechanism"] == "GOF"

    none = {
        "disease_mechanism": "Unknown",
        "clingen_haplo_score": "30",
        "clinvar_gene_truncating_plp_count": 0,
        "clinvar_gene_truncating_plp_source": "local_vcf",
    }
    quiet = apply_lof_mechanism_from_truncating_plp(none)
    assert none["disease_mechanism"] == "Unknown"
    assert quiet["support"] == "No"

    missing = {"disease_mechanism": "Unknown", "clingen_haplo_score": ""}
    unavailable = apply_lof_mechanism_from_truncating_plp(missing)
    assert missing["disease_mechanism"] == "Unknown"
    assert unavailable["truncating_plp_count"] is None
    assert unavailable["support"] == "No"

    both = {
        "disease_mechanism": "Both",
        "clingen_haplo_score": "2",
        "clinvar_gene_truncating_plp_count": 6,
        "clinvar_gene_truncating_plp_source": "esearch",
    }
    kept_both = apply_lof_mechanism_from_truncating_plp(both)
    assert both["disease_mechanism"] == "Both"
    assert kept_both["disease_mechanism"] == "Both"
    assert kept_both["support"] == "Yes"

    from vc_engine.scoring import apply_clingen_disease_mechanism
    scored = {
        "disease_mechanism": "Unknown",
        "clingen_haplo_score": "3",
        "clinvar_gene_truncating_plp_count": 9,
        "clinvar_gene_truncating_plp_source": "local_vcf",
    }
    apply_clingen_disease_mechanism(scored)
    apply_lof_mechanism_from_truncating_plp(scored)
    assert scored["disease_mechanism"] == "LOF"
    assert scored["disease_mechanism_citation"] == "ClinGen haploinsufficiency score 3"


def test_apply_clingen_disease_mechanism_sets_lof_from_score_3():
    from vc_engine.scoring import apply_clingen_disease_mechanism

    pd = {"disease_mechanism": "Unknown", "clingen_haplo_score": "3"}
    apply_clingen_disease_mechanism(pd)
    assert pd["disease_mechanism"] == "LOF"
    assert pd["disease_mechanism_citation"] == "ClinGen haploinsufficiency score 3"

    emerging = {"disease_mechanism": "Unknown", "clingen_haplo_score": "2"}
    apply_clingen_disease_mechanism(emerging)
    assert emerging["disease_mechanism"] == "Unknown"

    recessive = {"disease_mechanism": "Unknown", "clingen_haplo_score": "30"}
    apply_clingen_disease_mechanism(recessive)
    assert recessive["disease_mechanism"] == "Unknown"


def test_apply_acmg_clingen_hi_30_is_pvs1_without_lookup_caveat():
    out = apply_acmg({
        "consequence": "nonsense",
        "disease_mechanism": "Unknown",
        "clingen_haplo_score": "30",
    })
    pvs1 = [c for c in out["criteria"] if c["code"] == "PVS1"]
    assert len(pvs1) == 1
    assert "Mechanism unknown" not in pvs1[0]["desc"]


def test_apply_acmg_initiator_exon_skip_canonical_is_start_loss_pvs1():
    out = apply_acmg({
        "consequence": "splice_donor_variant",
        "c_dot": "c.210+1G>A",
        "disease_mechanism": "LOF",
        "splice_is_in_frame": True,
        "splice_fraction_lost": 0.234,
        "met_reinitiation": True,
        "initiator_exon_skip": True,
        "nmd_escape_truncation_fraction": 132 / 299,
        "nmd_escape": True,
    })
    codes = {c["code"] for c in out["criteria"]}
    assert "PVS1" in codes
    assert "PVS1_Strong" not in codes


def test_apply_acmg_initiator_exon_skip_outside_dinucleotide_is_not_pvs1():
    out = apply_acmg({
        "consequence": "splice_donor_variant",
        "c_dot": "c.210+5_210+10del",
        "disease_mechanism": "LOF",
        "splice_is_in_frame": True,
        "splice_fraction_lost": 0.234,
        "met_reinitiation": True,
        "initiator_exon_skip": True,
        "nmd_escape_truncation_fraction": 132 / 299,
        "nmd_escape": True,
        "gnomad_checked": True,
    })
    codes = {c["code"] for c in out["criteria"]}
    assert "PVS1" not in codes
    assert "PVS1_Strong" not in codes
    assert out["classification"]["label"] == "VUS"


def test_apply_acmg_noncanonical_junction_dup_is_not_pvs1():
    out = apply_acmg({
        "consequence": "splice_acceptor_variant",
        "c_dot": "c.571-11_571-10dup",
        "disease_mechanism": "LOF",
        "canonical_splice_junction": True,
        "splice_is_in_frame": True,
        "splice_fraction_lost": 0.133,
        "nmd_escape": True,
        "gnomad_checked": True,
    })
    codes = {c["code"] for c in out["criteria"]}
    assert "PVS1" not in codes
    assert "PVS1_Strong" not in codes
    assert "PM2" in codes
    assert out["classification"]["label"] == "VUS"


def test_apply_acmg_invariant_junction_dup_keeps_pvs1_strong():
    out = apply_acmg({
        "consequence": "splice_donor_variant",
        "c_dot": "c.4156+1_4156+4dup",
        "disease_mechanism": "LOF",
        "splice_is_in_frame": True,
        "splice_fraction_lost": 0.133,
    })
    assert "PVS1_Strong" in {c["code"] for c in out["criteria"]}


def test_apply_acmg_inframe_splice_with_plp_is_pvs1_strong():
    out = apply_acmg({
        "consequence": "splice_acceptor_variant",
        "disease_mechanism": "LOF",
        "splice_is_in_frame": True,
        "splice_fraction_lost": 0.04,
        "has_pathogenic_in_deleted_exon": True,
    })
    codes = {c["code"] for c in out["criteria"]}
    assert "PVS1_Strong" in codes
    assert "PVS1" not in codes


def test_combine_acmg_two_moderate_two_supporting_is_lp():
    criteria = [
        {"type": "pathogenic", "weight": "moderate"},
        {"type": "pathogenic", "weight": "moderate"},
        {"type": "pathogenic", "weight": "supporting"},
        {"type": "pathogenic", "weight": "supporting"},
    ]
    assert combine_acmg_criteria(criteria)["label"] == "Likely Pathogenic"


def test_combine_acmg_one_moderate_four_supporting_is_lp():
    criteria = [{"type": "pathogenic", "weight": "moderate"}] + [
        {"type": "pathogenic", "weight": "supporting"}
    ] * 4
    assert combine_acmg_criteria(criteria)["label"] == "Likely Pathogenic"


def test_combine_acmg_pvs1_two_supporting_is_pathogenic():
    criteria = [
        {"type": "pathogenic", "weight": "very_strong"},
        {"type": "pathogenic", "weight": "supporting"},
        {"type": "pathogenic", "weight": "supporting"},
    ]
    assert combine_acmg_criteria(criteria)["label"] == "Pathogenic"


def test_apply_acmg_tp53_hotspot_is_likely_pathogenic():
    """Classic TP53 p.Arg175His-like evidence the auto-scorer previously left as VUS/PM5."""
    out = apply_acmg({
        "consequence": "missense",
        "pm5_local_alleles": [{"hgvs_c": "c.523C>G", "hgvs_p": "p.Arg175Gly"}],
        "regional_hotspot": [
            {"hgvs_c": "c.535C>A", "significance": "Likely pathogenic"},
            {"hgvs_c": "c.536A>G", "significance": "Likely pathogenic"},
        ],
        "cadd_phred": 25.1,
        "metadome_intolerant": True,
        "gnomad_checked": True,
    })
    codes = {c["code"] for c in out["criteria"]}
    assert {"PM1", "PM5", "PM2", "PP3"} <= codes
    assert out["classification"]["label"] == "Likely Pathogenic"


def test_apply_acmg_no_pm1_without_hotspot():
    out = apply_acmg({"consequence": "missense", "cadd_phred": 28})
    assert "PM1" not in {c["code"] for c in out["criteria"]}


def test_clinvar_portal_url_numeric_vs_accession():
    assert clinvar_portal_url("12345").endswith("/variation/12345/")
    assert clinvar_portal_url("RCV000123").endswith("/clinvar/RCV000123/")
    assert clinvar_portal_url("") == ""
