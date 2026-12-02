"""Exon-internal cryptic acceptor/donor gain (MADD class).

A coding SNV can create AG/GT inside an exon. The cut is snapped on the
mutant sequence, and a non-codon-aligned tip is named from the peptide
alignment rather than as a single-residue deletion.
"""

from vc_engine.junction_del import parse_junction_spanning_deletion
from vc_engine.sequence_map import build_sequence_map_viz
from vc_engine.splice import (
    _exonic_edge_splice_role,
    _hgvs_p_from_inframe_cds_pair,
    _resolve_exon_internal_cryptic_outcome,
    _snap_exon_internal_gain_site,
)


def _madd_cds():
    # Codon 1051 is CAG (decoy AG at c.3152_3153). Codon 1052 is GAA (Glu).
    # Codon 1053 is CCT (Pro); c.3157C>G creates AG at c.3156_3157.
    return "ATG" + ("GCT" * 1049) + "CAG" + "GAA" + "CCT" + ("GCT" * 10) + "TAA"


def _madd_parsed(dp):
    cds = _madd_cds()
    return {
        "c_dot": "c.3157C>G",
        "consequence": "missense",
        "hgvs_p": "p.Pro1053Ala",
        "ref": "C",
        "alt": "G",
        "snpeff_cds_pos": 3157,
        "transcript_strand": 1,
        "variant_exon": 20,
        "protein_length": 1063,
        "cds_seq": cds,
        "spliceai_ds_ag": 0.81,
        "spliceai_ds_al": 0.01,
        "spliceai_ds_dg": 0.0,
        "spliceai_ds_dl": 0.0,
        "spliceai_dp_ag": dp,
        "coding_exons": [
            {"anatomical_rank": 19, "start_cds": 1, "end_cds": 3154, "length_bp": 3154},
            {"anatomical_rank": 20, "start_cds": 3155, "end_cds": len(cds), "length_bp": len(cds) - 3154},
        ],
    }


def test_madd_cds_layout():
    cds = _madd_cds()
    assert cds[3153:3159] == "GAACCT"
    assert cds[3150:3153] == "CAG"


def test_snap_prefers_variant_created_ag_over_codon_ag():
    cds = _madd_cds()
    mutant = cds[:3156] + "G" + cds[3157:]
    # Raw SpliceAI coordinate sits on the variant (c.3157), closer to a wrong cut.
    assert _snap_exon_internal_gain_site(
        mutant, 3157, use_donor=False, variant_index_0=3156,
    ) == 3158
    # The same coordinate on the reference has no AG at c.3156_3157 (still AC).
    wild = _snap_exon_internal_gain_site(
        cds, 3157, use_donor=False, variant_index_0=3156,
    )
    assert wild != 3158


def test_non_codon_aligned_tip_is_delins():
    cds = _madd_cds()
    mutant = cds[:3154] + cds[3157:]
    # c.3155_3157 removed: Glu1052 + Pro1053 become the Ala encoded by G + CT.
    assert mutant[3153:3156] == "GCT"
    assert _hgvs_p_from_inframe_cds_pair(cds, mutant) == "p.Glu1052_Pro1053delinsAla"


def test_madd_acceptor_gain_excises_three_nt_tip():
    parsed = _madd_parsed(0)
    assert _exonic_edge_splice_role(parsed) == "acceptor"
    _resolve_exon_internal_cryptic_outcome(None, parsed)
    gain = parsed["cryptic_gain_outcome"]
    assert gain["deleted_nt"] == 3
    assert gain["new_site_cdna"] == 3158
    assert gain["excised_cdna_lo"] == 3155
    assert gain["excised_cdna_hi"] == 3157
    assert gain["in_frame"] is True
    assert gain["hgvs_p"] == "p.Glu1052_Pro1053delinsAla"
    assert "p.Glu1052del" not in gain["hgvs_p"]

    viz = build_sequence_map_viz(parsed)
    assert viz["kind"] == "exonic_edge_snv"
    assert viz["layout"] == "intron_exon_junction"
    assert viz["subtitle"].startswith("DNA junction · intron | AG | exon")
    assert viz["cryptic_splice_product"] is True
    hatched = [base["cds_pos"] for base in viz["alt_bases"] if base["kind"] == "exon_deleted"]
    assert hatched == [3155, 3156, 3157]
    assert viz["alt_spans"][0]["kind"] == "exon_skip"


def test_donor_neighbor_snaps_variant_created_gt():
    # Same path, donor side: third-to-last base creates GT and a 3 nt 3′ tip
    # that is not codon-aligned.
    cds = "ATG" + ("GCT" * 7) + "GTCAATC" + "TAA"
    assert cds[24:31] == "GTCAATC"  # decoy GT, c.29A, c.30T
    parsed = {
        "c_dot": "c.29A>G",
        "consequence": "missense",
        "hgvs_p": "p.Ile10Val",
        "ref": "A",
        "alt": "G",
        "snpeff_cds_pos": 29,
        "transcript_strand": 1,
        "variant_exon": 2,
        "protein_length": 11,
        "cds_seq": cds,
        "spliceai_ds_ag": 0.0,
        "spliceai_ds_al": 0.0,
        "spliceai_ds_dg": 0.74,
        "spliceai_ds_dl": 0.0,
        "spliceai_dp_dg": 0,
        "coding_exons": [
            {"anatomical_rank": 1, "start_cds": 1, "end_cds": 12, "length_bp": 12},
            {"anatomical_rank": 2, "start_cds": 13, "end_cds": 31, "length_bp": 19},
        ],
    }
    assert _exonic_edge_splice_role(parsed) == "donor"
    _resolve_exon_internal_cryptic_outcome(None, parsed)
    gain = parsed["cryptic_gain_outcome"]
    assert gain["use_donor_cryptic"] is True
    assert gain["new_site_cdna"] == 28
    assert gain["deleted_nt"] == 3
    assert gain["in_frame"] is True
    assert gain["excised_cdna_lo"] == 29
    assert gain["excised_cdna_hi"] == 31
    assert "delins" in gain["hgvs_p"] or gain["hgvs_p"].endswith("del")


def test_minus_strand_allele_is_complemented_before_snap():
    from vc_engine.splice import _transcript_snv_alleles

    cds = "ATGAACTTTAA"
    ref, alt = _transcript_snv_alleles(cds, 6, "G", "C")
    assert (ref, alt) == ("C", "G")
    mutant = cds[:5] + alt + cds[6:]
    assert mutant[4:6] == "AG"
    assert _snap_exon_internal_gain_site(
        mutant, 6, use_donor=False, variant_index_0=5,
    ) == 7
    assert _snap_exon_internal_gain_site(
        cds, 6, use_donor=False, variant_index_0=5,
    ) != 7


def test_chd3_span_is_already_a_partial_exon_deletion():
    span = parse_junction_spanning_deletion("c.4357_4358+2del")
    assert span["side"] == "donor"
    assert span["exonic_c_lo"] == 4357
    assert span["exonic_c_hi"] == 4358
    assert span["exonic_nt"] == 2
    assert span["intronic_nt"] == 2
    assert span["oof"] is True
    assert parse_junction_spanning_deletion("c.4358+1_4358+2del") is None
    assert parse_junction_spanning_deletion("c.2873_2876del") is None
