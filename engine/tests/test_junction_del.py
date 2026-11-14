"""Junction-spanning deletion product, fsTer terminus, and P/LP triage."""
from vc_engine.junction_del import (
    annotate_region_plp_mechanisms,
    apply_junction_partial_exon_primary,
    classify_plp_hit,
    genomic_span_coding_hgvs,
    hydrate_junction_deleted_coords,
    junction_deleted_region_context_html,
    parse_junction_spanning_deletion,
)
from vc_engine.splice import _build_splice_variant_intro_short, _competing_isoform_summary_html


def test_parse_tsc2_acceptor_junction_deletion_counts():
    span = parse_junction_spanning_deletion("NM_000548.5:c.5260-10_5278del")
    assert span["side"] == "acceptor"
    assert span["intronic_nt"] == 10
    assert span["exonic_nt"] == 19
    assert span["total_nt"] == 29
    assert span["oof"] is True
    assert span["exonic_c_lo"] == 5260
    assert span["exonic_c_hi"] == 5278
    assert span["onset_aa"] == 1754
    assert span["label"] == "Partial exon del: 29 bp (10 intron + 19 exon) — frameshift"


def test_parse_donor_junction_and_ignore_pure_exonic():
    donor = parse_junction_spanning_deletion("c.2256_2256+4del")
    assert donor["side"] == "donor"
    assert donor["intronic_nt"] == 4
    assert donor["exonic_nt"] == 1
    assert donor["total_nt"] == 5
    assert donor["oof"] is True
    ranged = parse_junction_spanning_deletion("c.100_110+6del")
    assert ranged["exonic_nt"] == 11
    assert ranged["intronic_nt"] == 6
    assert parse_junction_spanning_deletion("c.2873_2876del") is None
    assert parse_junction_spanning_deletion("c.5260-10_5260-1del") is None


def test_junction_frameshift_reads_into_3utr_and_demotes_skip():
    cds = "ATGGCAGCAATAGCAGCAGCAGCATAA"
    utr = "GCTAA"
    parsed = {
        "c_dot": "c.10-2_11del",
        "consequence": "splice_acceptor_variant",
        "cds_seq": cds,
        "utr3_seq": utr,
        "variant_exon": 2,
        "nmd_exon_total": 2,
        "splice_frame_math": "<b>Product 1 (loss / exon skip)</b> whole-exon skip",
        "spliceai_ds_al": 0.9,
        "spliceai_ds_ag": 0.05,
        "spliceai_exon_skip_spliceai_primary": True,
        "splice_is_in_frame": False,
    }
    assert apply_junction_partial_exon_primary(parsed) is True
    assert parsed["consequence"] == "frameshift"
    assert parsed["junction_partial_exon_primary"] is True
    assert parsed["spliceai_exon_skip_spliceai_primary"] is False
    assert parsed["hgvs_p"] == "p.Ile4SerfsTer7"
    assert parsed["junction_terminus_class"] == "utr3"
    assert parsed["nmd_escape"] is True
    note = parsed["junction_terminus_note"]
    assert note == (
        "frameshift → p.Ile4SerfsTer7 (new stop past p.Ter8 / into 3′UTR; not an early ORF PTC)"
    )
    assert parsed["splice_frame_math"].startswith("<b>Product 1 (partial exon deletion):</b>")
    assert "Product 2 (loss / exon skip)" in parsed["splice_frame_math"]
    assert "Partial exon del: 4 bp (2 intron + 2 exon) — frameshift" in parsed["splice_frame_math"]
    intro = _build_splice_variant_intro_short(parsed, "GENE", parsed["c_dot"])
    assert "Partial exon del: 4 bp (2 intron + 2 exon) — frameshift" in intro
    assert "not an early ORF PTC" in intro
    assert "alternate splice product" in intro
    summary = _competing_isoform_summary_html(parsed)
    assert "Product 1:" in summary
    assert "p.Ile4SerfsTer7" in summary
    assert "into 3′UTR" in summary
    assert "Product 2: whole-exon skip — alternate (AL 0.90)" in summary


def test_tsc2_style_triage_keeps_span_fs_and_hides_same_exon_outside():
    parsed = {
        "c_dot": "NM_000548.5:c.5260-10_5278del",
        "consequence": "splice_acceptor_variant",
        "protein_length": 1807,
        "junction_terminus_class": "utr3",
        "variant_exon": 42,
        "nmd_exon_total": 42,
        "splice_frame_math": "Product 1 whole-exon skip",
        "skipped_exon_pathogenic_hits": [
            {"label": "c.5262del (Pathogenic)", "clinvar_vid": "1"},
            {"label": "c.5266del (Pathogenic)", "clinvar_vid": "2"},
            {"label": "c.5275del (Likely pathogenic)", "clinvar_vid": "3"},
            {"label": "c.5242_5282del (Pathogenic)", "clinvar_vid": "4"},
            {"label": "c.5264A>G (p.Ile1755Val) (Pathogenic)", "clinvar_vid": "5"},
            {"label": "c.5260-5G>A (Pathogenic)", "clinvar_vid": "6"},
            {"label": "c.5377dup (Pathogenic)", "clinvar_vid": "7"},
            {"label": "c.5270C>T (p.Arg1757Ter) (Pathogenic)", "clinvar_vid": "8"},
        ],
    }
    assert apply_junction_partial_exon_primary(parsed) is True
    assert parsed["junction_partial_exon_label"].startswith("Partial exon del: 29 bp")
    annotate_region_plp_mechanisms(parsed)
    shown = parsed["junction_span_plp_hits"]
    labels = [hit["label"] for hit in shown]
    assert "c.5377dup (Pathogenic)" not in labels
    strong = [hit["label"] for hit in shown if hit["mechanism_tier"] == "strong"]
    assert strong == [
        "c.5242_5282del (Pathogenic)",
        "c.5262del (Pathogenic)",
        "c.5266del (Pathogenic)",
        "c.5275del (Likely pathogenic)",
    ]
    weak = [hit["label"] for hit in shown if hit["mechanism_tier"] == "weak"]
    assert "c.5264A>G (p.Ile1755Val) (Pathogenic)" in weak
    assert "c.5260-5G>A (Pathogenic)" in weak
    overlap = [hit["label"] for hit in shown if hit["mechanism_tier"] == "overlap"]
    assert "c.5270C>T (p.Arg1757Ter) (Pathogenic)" in overlap
    assert all(hit["mechanism_badge"] for hit in shown)
    assert parsed["has_pathogenic_in_deleted_exon"] is False
    assert parsed["junction_span_plp_strong_count"] == 4


def test_tsc2_deleted_region_keeps_genomic_dels_inside_the_span():
    parsed = {
        "c_dot": "NM_000548.5:c.5260-10_5278del",
        "consequence": "frameshift",
        "junction_partial_exon_primary": True,
        "junction_span": parse_junction_spanning_deletion("c.5260-10_5278del"),
        "transcript_strand": 1,
        "transcript_chrom": "16",
        "cds_genomic_start": 2048616,
        "cds_genomic_end": 2088610,
        "protein_length": 1807,
        "junction_terminus_class": "utr3",
        "coding_exons": [
            {
                "chr": "16",
                "start": 2088290,
                "end": 2088420,
                "start_cds": 5129,
                "end_cds": 5259,
                "anatomical_rank": 41,
            },
            {
                "chr": "16",
                "start": 2088446,
                "end": 2089491,
                "start_cds": 5260,
                "end_cds": 5424,
                "anatomical_rank": 42,
            },
        ],
    }
    assert hydrate_junction_deleted_coords(parsed) is True
    assert parsed["junction_deleted_coords"] == {"chr": "16", "start": 2088436, "end": 2088464}
    assert genomic_span_coding_hgvs(parsed, 2088448, 2088448) == "c.5262del"
    assert genomic_span_coding_hgvs(parsed, 2088452, 2088452) == "c.5266del"
    assert genomic_span_coding_hgvs(parsed, 2088436, 2088464) == "c.5260-10_5278del"
    parsed["junction_deleted_plp_checked"] = True
    parsed["junction_deleted_search_link"] = "https://www.ncbi.nlm.nih.gov/clinvar/?term=example"
    parsed["junction_deleted_span_hits"] = [
        {"label": "g.2088448del (Pathogenic)", "genomic_hgvs": "g.2088448del", "source": "clinvar"},
        {"label": "g.2088452del (Pathogenic)", "genomic_hgvs": "g.2088452del", "source": "clinvar"},
        {"label": "g.2088308_2088468del (Likely Pathogenic)", "genomic_hgvs": "g.2088308_2088468del", "source": "clinvar"},
        {"label": "g.2088475del (Pathogenic)", "genomic_hgvs": "g.2088475del", "source": "clinvar"},
        {"label": "c.5266G>A (p.Ala1756Thr) (Pathogenic)", "source": "hgmd"},
        {"label": "c.5377dup (Pathogenic)", "source": "clinvar"},
    ]
    annotate_region_plp_mechanisms(parsed)
    labels = [hit["label"] for hit in parsed["junction_span_plp_hits"]]
    assert "c.5262del (Pathogenic)" in labels
    assert "c.5266del (Pathogenic)" in labels
    assert "c.5147_5282del (Likely Pathogenic)" in labels
    assert all("g." not in label for label in labels)
    assert "c.5377dup (Pathogenic)" not in labels
    strong = [hit["label"] for hit in parsed["junction_span_plp_hits"] if hit["mechanism_tier"] == "strong"]
    assert "c.5262del (Pathogenic)" in strong
    assert "c.5266G>A (p.Ala1756Thr) (Pathogenic)" in [
        hit["label"] for hit in parsed["junction_span_plp_hits"] if hit["mechanism_tier"] == "weak"
    ]
    html = junction_deleted_region_context_html(parsed)
    assert "P/LP inside the deleted region" in html
    assert "c.5260–5278 plus 10 intronic nt" in html
    assert "3 ClinVar, 1 HGMD" in html
    assert "(ClinVar)" in html
    assert "(HGMD)" in html
    assert "c.5262del" in html
    assert "g.2088448" not in html
    assert "Matched variants" in html


def test_other_region_roles_match_mechanism():
    profile_skip = {"role": "skipped_exon", "c_lo": 100, "c_hi": 200, "terminus": "early_ptc", "protein_length": 400}
    assert classify_plp_hit({"label": "c.150del"}, profile_skip) == "strong"
    assert classify_plp_hit({"label": "c.150A>G (p.Lys50Arg)"}, profile_skip) == "weak"
    downstream_early = {"role": "downstream", "terminus": "early_ptc", "protein_length": 400}
    downstream_utr = {"role": "downstream", "terminus": "utr3", "protein_length": 400}
    assert classify_plp_hit({"label": "c.900del"}, downstream_early) == "strong"
    assert classify_plp_hit({"label": "c.900del"}, downstream_utr) == "weak"
    upstream = {"role": "upstream", "terminus": "early_ptc", "protein_length": 400}
    assert classify_plp_hit({"label": "c.40del"}, upstream) == "strong"
    assert classify_plp_hit({"label": "c.40A>G (p.Lys14Glu)"}, upstream) == "weak"
    scrambled = {
        "role": "scrambled",
        "terminus": "utr3",
        "protein_length": 500,
    }
    assert classify_plp_hit({"label": "p.Arg400GlyfsTer150"}, scrambled) == "strong"
    assert classify_plp_hit({"label": "c.1200A>G (p.Lys400Glu)"}, scrambled) == "weak"
