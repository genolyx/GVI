"""Sequence map drawing and curated-frame allelic filter."""

from vc_engine.analyze import _filter_alleles_to_curated_transcript_frame
from vc_engine.sequence_map import build_plp_markers, build_sequence_map_viz
from vc_engine.splice import (
    _build_junction_align_payload,
    _ensure_cds_seq,
    _splice_viz_focus_window,
)


def _exons(*spans):
    return [
        {"anatomical_rank": rank, "start_cds": start, "end_cds": end, "chr": "1", "start": start, "end": end}
        for rank, start, end in spans
    ]


def test_tonsl_acceptor_snv_shows_intron_ag_and_skips_partial_codon(monkeypatch):
    monkeypatch.setattr(
        "vc_engine.splice._junction_align_acceptor_intron_flank",
        lambda parsed, cx, win: ("AG", "TTTTTT"),
    )
    # c.25-27 is CAA (Gln). The window opens at c.26, so those two bases are not an amino acid.
    cds = ("A" * 24) + "CAA" + ("GGG" * 12)
    viz = build_sequence_map_viz({
        "c_dot": "c.26-1G>T",
        "hgvs_p": "",
        "cds_seq": cds,
        "coding_exons": _exons((1, 1, 24), (2, 25, 60)),
    })
    assert viz["eligible"] is True
    assert viz["kind"] == "intronic_snv"
    assert any(base["kind"] == "intron" for base in viz["bases"])
    assert any(base["kind"] == "exon" for base in viz["bases"])
    mutated = next(base for base in viz["bases"] if base["hgvs"] == "c.26-1")
    assert mutated["kind"] == "splice_ag"
    assert mutated["nt"] == "T"
    assert mutated["changed"] is True
    assert all(item["complete"] is True and len(item["codon"]) == 3 for item in viz["aa"])
    assert all(item["aa"] != "Q" for item in viz["aa"])
    ref = next(base for base in viz["ref_bases"] if base["hgvs"] == "c.26-1")
    alt = next(base for base in viz["alt_bases"] if base["hgvs"] == "c.26-1")
    assert ref["kind"] == "splice_ag" and ref["nt"] == "G"
    assert alt["kind"] == "variant" and alt["nt"] == "T"
    assert viz["layout"] == "intron_exon_junction"
    assert all(item["aa1"] != "Q" for item in viz["ref_aa"])
    assert "opens in its own window" in viz["launcher_hint"]
    assert viz["gene_strip"]["variant_exon"] == 2


def test_utr_donor_draws_the_exon_before_the_mutated_gt(monkeypatch):
    seen = {}

    def flank(parsed, cx, win):
        seen["locus"] = (cx["start"], cx["end"])
        return ("GT", "GAGTCTGG")

    monkeypatch.setattr("vc_engine.splice._junction_align_donor_intron_flank", flank)
    monkeypatch.setattr(
        "vc_engine.splice._junction_align_exon_edge",
        lambda parsed, cx, n, edge: "ACGTACGTACGT",
    )
    viz = build_sequence_map_viz({
        "c_dot": "c.-451+1G>A",
        "hgvs_p": "",
        "cds_seq": "A" * 30,
        "variant_exon": 4,
        "transcript_chrom": "1",
        "transcript_strand": -1,
        "coding_exons": _exons((8, 1, 30)),
        "mrna_exons": [{"rank": 4, "len_bp": 178, "utr": True, "chr": "1", "start": 5000, "end": 5177}],
    })
    assert seen["locus"] == (5000, 5177)
    assert viz["bases"][0]["kind"] == "exon"
    assert viz["bases"][0]["hgvs"] == "c.-462"
    exon_end = next(base for base in viz["bases"] if base["hgvs"] == "c.-451")
    assert exon_end["kind"] == "exon"
    mutated = next(base for base in viz["bases"] if base["hgvs"] == "c.-451+1")
    assert mutated["nt"] == "A" and mutated["changed"] is True and mutated["kind"] == "splice_gt"
    assert viz["aa"] == []


def test_utr_donor_junction_map_uses_the_utr_exon(monkeypatch):
    seen = {}

    def flank(parsed, cx, win):
        seen["locus"] = (cx["start"], cx["end"])
        return ("GT", "GAGTCTGG")

    monkeypatch.setattr("vc_engine.splice._junction_align_donor_intron_flank", flank)
    monkeypatch.setattr(
        "vc_engine.splice._junction_align_exon_edge",
        lambda parsed, cx, n, edge: "ACGTACGTACGTAC",
    )
    payload = _build_junction_align_payload({
        "gene": "AHDC1",
        "c_dot": "c.-451+1G>A",
        "pre_atg_splice_donor": True,
        "variant_exon": 4,
        "first_coding_exon_rank": 8,
        "transcript_chrom": "1",
        "transcript_strand": -1,
        "cds_seq": "ATG" + ("A" * 30),
        "coding_exons": [{"anatomical_rank": 8, "start_cds": 1, "end_cds": 33, "chr": "1", "start": 100, "end": 132}],
        "mrna_exons": [{"rank": 4, "len_bp": 178, "utr": True, "chr": "1", "start": 5000, "end": 5177}],
    })
    assert payload["eligible"] is True
    assert seen["locus"] == (5000, 5177)
    assert payload["junction_exon"] == 4
    reference = payload["tracks"][0]["bases"]
    assert reference[0]["hgvs"] == "c.-464"
    assert any(base["hgvs"] == "c.-451" and base["kind"] == "exon" for base in reference)
    mutant = payload["tracks"][1]["bases"]
    painted = next(base for base in mutant if base["hgvs"] == "c.-451+1")
    assert painted["nt"] == "A"
    loss = payload["tracks"][1]["markers"][0]
    assert loss["kind"] == "splice_loss"
    assert mutant[loss["index"]]["hgvs"] == "c.-451+1"


def test_splice_window_keeps_the_start_codon_exon():
    exons = [{"rank": rank, "len_bp": 100, "w": 0.1} for rank in range(1, 12)]
    window = _splice_viz_focus_window(exons, 4, 2, include_rank=8)
    ranks = [exon["rank"] for exon in window["exons"]]
    assert ranks[0] == 2
    assert 8 in ranks


def test_acceptor_spanning_deletion_keeps_the_junction_map(monkeypatch):
    monkeypatch.setattr(
        "vc_engine.splice._junction_align_acceptor_intron_flank",
        lambda parsed, cx, win: ("AG", "T" * 40),
    )
    viz = build_sequence_map_viz({
        "c_dot": "c.5260-10_5278del",
        "hgvs_p": "p.Leu1754AlafsTer6",
        "cds_seq": "A" * 5400,
        "coding_exons": _exons((41, 5100, 5400)),
        "gene_symbol": "TSC2",
    })
    assert viz["eligible"] is True
    assert viz["kind"] == "frameshift"
    assert viz["layout"] == "intron_exon_junction"
    deleted_intron = next(base for base in viz["bases"] if base["hgvs"] == "c.5260-10")
    assert deleted_intron["kind"] == "deleted" and deleted_intron["region"] == "intron"
    acceptor = next(base for base in viz["bases"] if base["hgvs"] == "c.5260-1")
    assert acceptor["kind"] == "deleted" and acceptor["region"] == "splice_ag"
    assert next(base for base in viz["bases"] if base["hgvs"] == "c.5260-11")["kind"] == "intron"
    assert next(base for base in viz["bases"] if base["hgvs"] == "c.5278")["kind"] == "deleted"
    assert next(base for base in viz["bases"] if base["hgvs"] == "c.5279")["kind"] == "exon"
    ref = next(base for base in viz["ref_bases"] if base["hgvs"] == "c.5260-1")
    alt = next(base for base in viz["alt_bases"] if base["hgvs"] == "c.5260-1")
    assert ref["kind"] == "splice_ag" and ref["nt"] == "G" and ref["deleted"] is True
    assert alt["kind"] == "gap" and alt["nt"] == "·"
    assert "bases removed" in viz["note"]
    assert "3′ UTR" in viz["note"]
    assert "opens in its own window" in viz["launcher_hint"]
    assert viz["gene_strip"]["variant_exon"] == 41


def test_junction_frameshift_extends_past_the_native_stop(monkeypatch):
    monkeypatch.setattr(
        "vc_engine.splice._junction_align_acceptor_intron_flank",
        lambda parsed, cx, win: ("AG", "CCCCCC"),
    )
    # ATG GCT GCT GCT GCT TAA. Deleting c.7_8 leaves the native TAA out of frame.
    # The 3′ UTR finishes Lys and then TAG, so the new stop is past the native one.
    cds = "ATGGCTGCTGCTGCTTAA"
    viz = build_sequence_map_viz({
        "c_dot": "c.7-2_8del",
        "hgvs_p": "p.Ala3CysfsTer5",
        "cds_seq": cds,
        "cdna_seq": cds + "AATAG",
        "coding_exons": _exons((2, 7, 18)),
        "gene_symbol": "TSC2",
    })
    removed = next(base for base in viz["ref_bases"] if base["hgvs"] == "c.7")
    assert removed["nt"] == "G" and removed["deleted"] is True
    assert next(base for base in viz["alt_bases"] if base["hgvs"] == "c.7")["kind"] == "gap"
    assert any(base["kind"] == "utr" and base["hgvs"] == "c.*1" for base in viz["alt_bases"])
    stop = next(acid for acid in viz["alt_aa"] if acid["is_stop"])
    native = next(acid for acid in viz["ref_aa"] if acid["is_stop"])
    assert stop["aa_pos"] > native["aa_pos"]
    assert "longer" in viz["note"]


def test_acceptor_minus1_loss_mark_is_the_changed_base():
    from vc_engine.splice import _pack_junction_cryptic_align_ctx

    intron = "C" * 30
    transcript = intron + "AG" + "GCCAAGGAGTCCC"
    mutant = intron + "AA" + "GCCAAGGAGTCCC"
    junction = len(intron) + 2
    ctx = _pack_junction_cryptic_align_ctx(
        cx={"anatomical_rank": 20, "start_cds": 2281, "end_cds": 2500},
        cds_seq=("N" * 2280) + "GCCAAGGAGTCCC" + ("N" * 20),
        layout="acceptor_junction",
        transcript_seq=transcript,
        mut_seq=mutant,
        junction_t_idx=junction,
        var_idx_t=junction - 1,
        parsed_data={"c_dot": "c.2281-1G>A"},
    )
    bases = ctx["mut_bases"]
    changed = next(base for base in bases if base["hgvs"] == "c.2281-1")
    unchanged = next(base for base in bases if base["hgvs"] == "c.2281-2")
    exon = next(base for base in bases if base["hgvs"] == "c.2281")
    loss = next(marker for marker in ctx["mut_markers"] if marker["kind"] == "splice_loss")
    assert changed["nt"] == "A"
    assert bases[loss["index"]]["hgvs"] == "c.2281-1"
    assert unchanged["kind"] == "splice_ag"
    assert exon["kind"] == "exon"


def test_donor_plus2_loss_mark_is_the_changed_base():
    from vc_engine.splice import _pack_junction_cryptic_align_ctx

    exon = "A" * 20
    transcript = exon + "GC" + ("T" * 20)
    mutant = exon + "GT" + ("T" * 20)
    junction = len(exon) - 1
    ctx = _pack_junction_cryptic_align_ctx(
        cx={"anatomical_rank": 20, "end_cds": 4395, "start_cds": 4200},
        cds_seq=("N" * (4395 - len(exon))) + exon,
        layout="donor_junction",
        transcript_seq=transcript,
        mut_seq=mutant,
        junction_t_idx=junction,
        var_idx_t=junction + 2,
        parsed_data={"c_dot": "c.4395+2C>T"},
    )
    bases = ctx["mut_bases"]
    changed = next(base for base in bases if base["hgvs"] == "c.4395+2")
    unchanged = next(base for base in bases if base["hgvs"] == "c.4395+1")
    loss = next(marker for marker in ctx["mut_markers"] if marker["kind"] == "splice_loss")
    assert changed["nt"] == "T"
    assert bases[loss["index"]]["hgvs"] == "c.4395+2"
    assert unchanged["kind"] == "splice_gt"


def test_missense_marks_only_the_changed_residue():
    cds = "ATGGCCAAATTTCCC"
    viz = build_sequence_map_viz({
        "c_dot": "c.4G>T",
        "hgvs_p": "p.Ala2Ser",
        "cds_seq": cds,
        "coding_exons": _exons((1, 1, 15)),
    })
    changed = [item for item in viz["aa"] if item["changed"]]
    assert viz["fs_peptide"] == ""
    assert len(changed) == 1
    assert changed[0]["aa"] == "S"
    assert changed[0]["cds"] == 4
    assert [item["aa1"] for item in viz["alt_aa"] if item["changed"]] == ["S"]
    assert all(item["changed"] is False for item in viz["ref_aa"])
    assert viz["note"] == ""
    assert "codon-aligned" in viz["subtitle"]

    synonymous = build_sequence_map_viz({
        "c_dot": "c.6C>T",
        "hgvs_p": "p.Ala2Ala",
        "cds_seq": cds,
        "coding_exons": _exons((1, 1, 15)),
    })
    assert synonymous["fs_peptide"] == ""
    assert all(item["changed"] is False for item in synonymous["aa"])


def test_frameshift_window_reaches_the_ptc():
    viz = build_sequence_map_viz({
        "c_dot": "c.852del",
        "hgvs_p": "p.Lys284AsnfsTer10",
        "cds_seq": "A" * 1000,
        "coding_exons": _exons((4, 1, 800), (5, 801, 860), (6, 861, 1000)),
    })
    assert viz["kind"] == "frameshift"
    assert max(base["cds"] for base in viz["bases"]) >= 293 * 3
    assert viz["fs_peptide"].endswith("Ter")
    assert any(item["aa"] == "Ter" and item["stop"] for item in viz["aa"])
    assert viz["gene_strip"]["variant_exon"] == 5
    assert viz["gene_strip"]["stop_exon"] == 6
    assert any(base["kind"] == "gap" for base in viz["alt_bases"])
    assert any(item["is_stop"] and item["fs_peptide"] for item in viz["alt_aa"])


def test_mecp2_cross_isoform_collision_is_dropped_and_synonym_survives():
    collision = {"hgvs_c": "c.710G>T", "amino": "p.Gly237Val", "tag": "DM", "source": "HGMD"}
    synonym = {"hgvs_c": "c.674C>A", "amino": "p.Pro225His", "tag": "DM", "source": "HGMD"}
    kept = _filter_alleles_to_curated_transcript_frame(
        [collision, synonym],
        "c.710C>G",
        "p.Pro237Arg",
        synonym_c_dots=["c.674C>G"],
    )
    assert collision not in kept
    assert synonym in kept

    for key in (
        "hgmd_nucleotide_alternates",
        "hgmd_amino_acid_alternates",
        "alternate_alleles",
        "same_protein_position_alleles",
        "pm5_local_alleles",
    ):
        filtered = _filter_alleles_to_curated_transcript_frame(
            [collision],
            "c.710C>G",
            "p.Pro237Arg",
            synonym_c_dots=["c.674C>G"],
        )
        assert filtered == [], key


def test_plp_markers_lump_the_same_cdot_and_pin_the_mutated_base():
    viz = build_sequence_map_viz({
        "c_dot": "c.710C>G",
        "hgvs_p": "p.Pro237Arg",
        "cds_seq": "A" * 800,
        "coding_exons": _exons((1, 1, 800)),
        "hgmd_amino_acid_alternates": [
            {"hgvs_c": "c.710C>A", "amino": "p.Pro237His", "tag": "DM"},
            {"hgvs_c": "c.710G>T", "amino": "p.Gly237Val", "tag": "DM"},
        ],
        "alternate_alleles": [
            {"hgvs_c": "c.710C>A", "hgvs_p": "p.Pro237His", "significance": "Likely pathogenic", "vid": "99"},
        ],
    }, synonym_c_dots=["c.674C>G"])
    assert all("710G>T" not in marker["c"] and "Gly237Val" not in marker["protein"] for marker in viz["plp_markers"])
    lumped = next(marker for marker in viz["plp_markers"] if marker["c"] == "c.710C>A")
    assert lumped["pin_at_cds"] == 710
    assert "HGMD" in lumped["sources"] and "ClinVar" in lumped["sources"]
    assert "99" in lumped["vids"]
    assert lumped["kinds"] == ["same_nt", "same_residue"]
    assert "Pathogenic" in lumped["significances"]
    assert "HGMD DM" in lumped["significances"]


def test_missense_window_matches_the_codon_aligned_map():
    viz = build_sequence_map_viz({
        "c_dot": "c.710C>G",
        "hgvs_p": "p.P237R",
        "cds_seq": "A" * 2500,
        "coding_exons": _exons((3, 1, 2500)),
        "hgmd_nucleotide_alternates": [
            {"hgvs_c": "c.674C>T", "display_hgvs_c": "c.710C>T", "amino": "p.Pro237Leu", "tag": "DM", "source": "HGMD"},
            {"hgvs_c": "c.710delG", "tag": "DM", "source": "HGMD"},
            {"hgvs_c": "c.710dupG", "tag": "DM", "source": "HGMD"},
        ],
        "hgmd_amino_acid_alternates": [
            {"hgvs_c": "c.673C>T", "display_hgvs_c": "c.709C>T", "amino": "p.Pro237Ser", "tag": "DM", "source": "HGMD"},
        ],
        "alternate_alleles": [
            {"hgvs_c": "c.710C>T", "hgvs_p": "p.Pro237Leu", "significance": "Pathogenic", "vid": "11841"},
        ],
        "regional_hotspot": [
            {"hgvs_c": "c.703A>T", "hgvs_p": "p.Lys235*", "significance": "Pathogenic", "vid": "3066393"},
            {"hgvs_c": "c.726del", "hgvs_p": "p.Gly244fs", "significance": "Pathogenic", "vid": "418998"},
        ],
    })
    assert viz["bases"][0]["hgvs"] == "c.673"
    assert viz["bases"][-1]["hgvs"] == "c.746"
    assert viz["subtitle"] == "p.P237R · CDS window c.673–746 · codon-aligned · mRNA/cDNA sense"
    assert viz["note"] == ""
    labels = [marker["c"] for marker in viz["plp_markers"]]
    assert "c.710delG" not in labels
    assert "c.710dupG" not in labels
    leu = next(marker for marker in viz["plp_markers"] if marker["c"] == "c.710C>T")
    assert leu["kinds"] == ["same_nt", "same_residue"]
    assert leu["significances"] == ["Pathogenic", "HGMD DM"]
    ser = next(marker for marker in viz["plp_markers"] if marker["c"] == "c.709C>T")
    assert ser["kinds"] == ["same_residue"]
    nearby = [marker["c"] for marker in viz["plp_markers"] if marker["kinds"] == ["nearby"]]
    assert nearby == ["c.703A>T", "c.726del"]
    assert viz["plp_markers"][-1]["pin_at_cds"] == 726


def test_refseq_nm_without_an_enst_still_draws_the_coding_map():
    cds = ("A" * 327) + "G" + ("C" * 320)

    class _Resp:
        status_code = 200
        text = ">NM_018400.4\n" + cds + "\n"

        def json(self):
            return {}

    class _Session:
        def get(self, url, params=None, timeout=None):
            assert "efetch.fcgi" in url
            assert params["id"] == "NM_018400"
            assert params["rettype"] == "fasta_cds_na"
            return _Resp()

    parsed = {
        "c_dot": "c.328G>A",
        "hgvs_p": "p.V110I",
        "transcript": "NM_018400",
        "ensembl_transcript_id": "NM_018400",
        "gene_symbol": "SCN3B",
        "coding_exons": _exons((3, 220, 445)),
    }
    assert _ensure_cds_seq(parsed, _Session()) == cds
    viz = build_sequence_map_viz(parsed)
    assert viz["eligible"] is True
    changed = next(base for base in viz["alt_bases"] if base.get("cds_pos") == 328)
    assert changed["nt"] == "A"
    assert changed["kind"] == "variant"


def _tnrc6b():
    cds = ["A"] * 4300
    cds[4257:4260] = ["G", "G", "T"]
    return {
        "gene_symbol": "TNRC6B",
        "consequence": "missense",
        "c_dot": "c.4258G>A",
        "hgvs_p": "p.Gly1420Ser",
        "snpeff_cds_pos": 4258,
        "ref": "G",
        "alt": "A",
        "protein_length": 1600,
        "spliceai_fetched": True,
        "spliceai_ds_ag": 0.0,
        "spliceai_ds_al": 0.35,
        "spliceai_ds_dg": 0.05,
        "spliceai_ds_dl": 0.29,
        "spliceai_dp_al": -137,
        "spliceai_dp_dl": 0,
        "spliceai_dp_dg": 1,
        "cds_seq": "".join(cds),
        "coding_exons": [
            {
                "anatomical_rank": 16, "start_cds": 4121, "end_cds": 4258, "length_bp": 138,
                "chr": "22", "start": 40000000, "end": 40000137,
            },
            {
                "anatomical_rank": 17, "start_cds": 4259, "end_cds": 4300, "length_bp": 42,
                "chr": "22", "start": 40020000, "end": 40020041,
            },
        ],
    }


def test_tnrc6b_last_base_is_a_donor_edge_not_the_stronger_acceptor():
    import vc_engine.splice as sp

    parsed = _tnrc6b()
    assert sp._coding_snv_spliceai_loss_site(parsed) == "donor"
    assert sp._apply_coding_snv_loss_exon_skip(parsed) is True
    math = parsed.get("splice_frame_math") or ""
    assert "DS_DL" in math
    assert "corroborates the same exon skip" in math
    assert parsed.get("spliceai_secondary_gain_product") is not True
    plus = dict(parsed, c_dot="c.4258+1G>A", consequence="splice_donor_variant")
    minus = dict(parsed, c_dot="c.4121-1G>A", consequence="splice_acceptor_variant")
    assert sp._coding_snv_spliceai_loss_site(plus) is None
    assert sp._coding_snv_spliceai_loss_site(minus) is None


def test_tnrc6b_sequence_map_shows_the_donor_edge_and_the_spanning_codon():
    viz = build_sequence_map_viz(_tnrc6b())
    assert viz["eligible"] is True
    assert viz["kind"] == "exonic_edge_snv"
    assert viz["allele_kind"] == "exonic_edge_snv"
    assert viz["layout"] == "intron_exon_junction"
    changed = next(base for base in viz["alt_bases"] if base["hgvs"] == "c.4258")
    assert changed["nt"] == "A" and changed["kind"] == "variant"
    gt = viz["alt_bases"][viz["alt_bases"].index(changed) + 1]
    assert gt["kind"] == "splice_gt" and gt["nt"] == "G" and gt["hgvs"] == "c.4258+1"
    spanning = next(item for item in viz["alt_aa"] if item.get("junction_spanning"))
    assert spanning["aa1"] == "S" and spanning["changed"] is True
    assert spanning["aa_pos"] == 1420
    assert "Gly1420" in viz["note"]
    assert "DNA junction · exon | GT | intron" in viz["subtitle"]


def test_tnrc6b_junction_map_shows_both_losses_as_one_skip():
    import vc_engine.splice as sp

    parsed = _tnrc6b()
    sp._apply_coding_snv_loss_exon_skip(parsed)
    payload = sp._build_junction_align_payload(parsed)
    assert payload.get("eligible") is True
    tracks = payload["tracks"]
    ids = [track["id"] for track in tracks]
    assert ids[:3] == ["reference", "mutant", "cryptic_product"]
    assert "mutant_acceptor_corroborating" in ids
    assert "exon_skip_via_acceptor" in ids
    mutant = next(track for track in tracks if track["id"] == "mutant")
    changed = next(base for base in mutant["bases"] if base["hgvs"] == "c.4258")
    assert changed["nt"] == "A"
    assert mutant["bases"][mutant["bases"].index(changed) + 1]["kind"] == "splice_gt"
    loss = next(marker for marker in mutant["markers"] if marker["kind"] == "splice_loss")
    assert mutant["bases"][loss["index"]]["hgvs"] == "c.4258"
    acceptor = next(track for track in tracks if track["id"] == "mutant_acceptor_corroborating")
    assert acceptor["kind"] != "premrna"
    assert any(marker["kind"] == "splice_loss" for marker in acceptor["markers"])
    via = next(track for track in tracks if track["id"] == "exon_skip_via_acceptor")
    assert "Same product via acceptor loss" in via["title"]
    assert "DS_AL" in via["title"]


def test_equal_length_delins_rewrites_the_codon_and_keeps_the_frame():
    # Codon 474 is c.1420–1422 (CTG, Leu). delinsGG writes GG over the first two
    # bases, so the codon becomes GGG (Gly). Length is unchanged.
    cds_chars = ["A"] * 1600
    cds_chars[1413:1425] = list("AACAGCCTGGAG")
    cds = "".join(cds_chars)
    viz = build_sequence_map_viz({
        "c_dot": "c.1420_1421delinsGG",
        "hgvs_p": "p.L474G",
        "cds_seq": cds,
        "coding_exons": _exons((15, 1, len(cds))),
    })
    assert viz["kind"] == "inframe_delins"
    assert viz["layout"] == "coding"
    assert all(base["kind"] != "gap" for base in viz["alt_bases"])
    assert next(base for base in viz["alt_bases"] if base["cds_pos"] == 1420)["nt"] == "G"
    assert next(base for base in viz["alt_bases"] if base["cds_pos"] == 1421)["nt"] == "G"
    third = next(base for base in viz["alt_bases"] if base["cds_pos"] == 1422)
    assert third["nt"] == "G" and third["kind"] == "exon"
    changed = [acid for acid in viz["alt_aa"] if acid["changed"]]
    assert [(acid["aa_pos"], acid["aa1"]) for acid in changed] == [(474, "G")]
    assert next(acid for acid in viz["ref_aa"] if acid["aa_pos"] == 474)["aa1"] == "L"
    later = next(acid for acid in viz["alt_aa"] if acid["aa_pos"] == 475)
    assert later["aa1"] == "E" and later["changed"] is False
    assert "reading frame stays" in viz["note"]
    assert "p.L474G" in viz["subtitle"]

    plain = build_sequence_map_viz({
        "c_dot": "c.1420_1421del",
        "hgvs_p": "",
        "cds_seq": cds,
        "coding_exons": _exons((15, 1, len(cds))),
    })
    assert [base["cds_pos"] for base in plain["alt_bases"] if base["kind"] == "gap"] == [1420, 1421]


def test_nbea_first_exon_base_keeps_the_missense_and_states_spliceai():
    import vc_engine.splice as sp

    parsed = {
        "c_dot": "c.6704C>T",
        "consequence": "missense",
        "hgvs_p": "p.T2235I",
        "also_splice_region": True,
        "snpeff_cds_pos": 6704,
        "variant_exon": 43,
        "spliceai_ds_ag": 0.0,
        "spliceai_ds_al": 0.002,
        "spliceai_ds_dg": 0.0,
        "spliceai_ds_dl": 0.005,
        "spliceai_dp_al": 0,
        "spliceai_dp_dl": 102,
        "cds_seq": "ATG" + ("C" * 6804),
        "coding_exons": [{
            "anatomical_rank": 43,
            "start_cds": 6704,
            "end_cds": 6806,
            "chr": "13",
            "start": 35550930,
            "end": 35551032,
        }],
        "logic_explanation": "<div class='logic-evidence'><p>missense</p></div>",
    }
    assert sp._apply_exonic_edge_splice_region_note(parsed) is True
    note = parsed["splice_frame_math"]
    assert "first base of exon 43" in note
    assert "c.6704-2/c.6704-1 is unchanged" in note
    assert "splice-region" in note
    assert "DS_AL 0.00" in note
    assert "no exon-skip" in note
    assert "p.T2235I" in note
    assert "logic-evidence-label'>Splice" in parsed["logic_explanation"]
    assert "logic-evidence-body" in parsed["logic_explanation"]
    assert "first base of exon 43" in parsed["logic_explanation"]
    viz = build_sequence_map_viz(parsed)
    assert viz["kind"] == "exonic_edge_snv"
    assert viz["layout"] == "intron_exon_junction"
    assert "splice dinucleotide itself is unchanged" in viz["note"]
    assert "DS_AL 0.00" in viz["note"]
    kept = dict(parsed, splice_frame_math="existing exon skip")
    assert sp._apply_exonic_edge_splice_region_note(kept) is False
    assert kept["splice_frame_math"] == "existing exon skip"


def test_celf2_utr_donor_stays_on_the_exon_that_ends_at_c_minus_56():
    """NM_001326320.2:c.-56+1G>T is the donor after UTR exon 2, not chr10:11018035."""
    from vc_engine.analyze import _apply_vep_hgvs_locus
    from vc_engine.splice import (
        _apply_pre_atg_splice_donor_context,
        _lock_pre_atg_utr_donor_locus,
        _spliceai_variant_locus_string,
    )

    parsed = {
        "gene": "CELF2",
        "c_dot": "c.-56+1G>T",
        "consequence": "splice_donor_variant",
        "transcript": "NM_001326320",
        "transcript_hgvs_id": "NM_001326320.2",
        "target_transcript_raw": "NM_001326320.2",
        "hgvs_p": "p.Met1fs",
        "initiator_exon_skip": True,
        "snpeff_exon_rank": 4,
        "variant_exon": 4,
        "grch38_chrom": "chr10",
        "grch38_start": 11018035,
        "grch38_anchor": "gene",
        "vep_hgvs_query": "CELF2:c.-56+1G>T",
        "vep_hgvs_query_used": "CELF2:c.-56+1G>T",
        "vep_vcf_string": "10-11018035-G-T",
        "intake_genomic": {"chrom": "10", "pos": 10846157, "ref": "G", "alt": "T"},
        "cds_seq": "ATG" + ("A" * 300),
        "coding_exons": [
            {"anatomical_rank": 4, "start_cds": 1, "end_cds": 100, "length_bp": 100},
            {"anatomical_rank": 5, "start_cds": 101, "end_cds": 220, "length_bp": 120},
        ],
        "mrna_exons": [
            {"rank": 1, "len_bp": 20, "utr": True, "chr": "10", "start": 10840000, "end": 10840019},
            {"rank": 2, "len_bp": 94, "utr": True, "chr": "10", "start": 10846063, "end": 10846156},
            {"rank": 3, "len_bp": 40, "utr": True, "chr": "10", "start": 10847000, "end": 10847039},
            {"rank": 4, "len_bp": 115, "chr": "10", "start": 10850000, "end": 10850114},
            {"rank": 5, "len_bp": 120, "chr": "10", "start": 10851000, "end": 10851119},
        ],
    }
    assert _apply_vep_hgvs_locus(parsed, "CELF2:c.-56+1G>T", "10", 11018035) is True
    assert parsed["grch38_start"] == 11018035
    assert _lock_pre_atg_utr_donor_locus(parsed) is True
    assert parsed["grch38_start"] == 10846157
    assert parsed["grch38_chrom"] == "chr10"
    assert parsed["grch38_start"] != 11018035
    assert parsed["vep_hgvs_query_used"].startswith("NM_001326320.2:")
    assert not parsed["vep_hgvs_query_used"].startswith("CELF2:")
    assert parsed["pre_atg_utr_donor_exon"] == 2
    assert parsed["first_coding_exon_rank"] == 4
    assert parsed["spliceai_query_variant"] == "10-10846157-G-T"
    assert _apply_vep_hgvs_locus(parsed, "CELF2:c.-56+1G>T", "10", 11018035) is False
    assert parsed["grch38_start"] == 10846157
    locus = _spliceai_variant_locus_string(
        "chr10", parsed["grch38_start"], "G", "T", vcf_string="10-11018035-G-T",
    )
    assert locus.replace("chr", "") == "10-10846157-G-T"

    assert _apply_pre_atg_splice_donor_context(parsed, "c.-56+1G>T", "splice_donor_variant")
    assert parsed["variant_exon"] == 2
    assert parsed["pre_atg_utr_donor_exon"] == 2
    assert parsed["first_coding_exon_rank"] == 4
    assert "initiator_exon_skip" not in parsed
    assert "Met1" not in str(parsed.get("hgvs_p") or "")

    viz = build_sequence_map_viz(parsed)
    assert viz["eligible"] is True
    assert viz["layout"] == "intron_exon_junction"
    mutated = next(base for base in viz["bases"] if base.get("changed"))
    assert mutated["hgvs"] == "c.-56+1"
    assert mutated["kind"] == "splice_gt"
    assert viz["gene_strip"]["variant_exon"] == 2


def test_same_amino_acid_alias_does_not_repeat_every_transcript():
    from vc_engine.analyze import _format_hgmd_residue_plain

    wall = "; ".join(
        f"NM_0014067{n}.1:c.{900 + n}G>A / p.Arg{300 + n}Gln" for n in range(6)
    )
    line = _format_hgmd_residue_plain([{
        "hgvs_c": "c.1079G>A",
        "display_hgvs_c": "c.1079G>A",
        "display_hgvs_p": "p.Arg360Gln",
        "tag": "DM?",
        "pmids": ["22174939"],
        "alias": "also " + wall,
    }])
    assert line == ["c.1079G>A / p.Arg360Gln — DM? (HGMD; PMID 22174939)"]
    kept = _format_hgmd_residue_plain([{
        "hgvs_c": "c.632A>G",
        "display_hgvs_c": "c.722A>G",
        "display_hgvs_p": "p.Asn241Ser",
        "tag": "DM",
        "pmids": [],
        "alias": "also c.632A>G / p.Asn211Ser",
    }])
    assert "c.632A>G" in kept[0]
