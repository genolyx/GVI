"""P/LP region-evidence markup builders.

Extracted from ``app_v11.py`` (Phase 3 of ``docs/ENGINE_SPLIT_PLAN.md``).
These build the upstream / downstream / skipped-exon ClinVar P/LP evidence HTML
for the analyze pipeline. They take the ``parsed_data`` dict (and hit lists) as
arguments; ClinVar URL/link builders are imported from ``vc_engine.clinvar``.
Shared by the analyze route and the splice subsystem.
"""
from __future__ import annotations

import html
import re

from vc_engine.clinvar import (
    _plp_region_clinvar_list_url,
    _plp_region_matched_clinvar_link_html,
    _clinvar_multi_vid_search_url,
)
from vc_engine.truncation import (
    is_marginal_loss,
    is_severe_loss,
    protein_extension_explanation,
    resolved_ptc_stop_aa,
)
from vc_engine.uniprot import _skipped_exon_uniprot_report_line


def _coding_aa_from_cdot(text):
    """1-based amino acid where this transcript's c. starts. UTR and genomic labels return None."""
    match = re.search(r"c\.(-?\d+)", str(text or ""), re.I)
    if not match:
        return None
    try:
        n = int(match.group(1))
    except ValueError:
        return None
    if n < 1:
        return None
    return (n - 1) // 3 + 1


def _hit_upstream_of_next_met(hit, next_met_aa):
    """Keep a P/LP row only when its own c. starts before the next methionine.

    A small protein coordinate from another transcript (c.853 stored as aa 2)
    is not upstream of the next Met.
    """
    try:
        limit = int(next_met_aa)
    except (TypeError, ValueError):
        return False
    if limit <= 1 or not isinstance(hit, dict):
        return False
    aa = _coding_aa_from_cdot(hit.get("label") or hit.get("hgvs_c") or hit.get("c_dot_norm"))
    if aa is None or aa >= limit:
        return False
    hit["position"] = aa
    return True


def _downstream_plp_anchor_aa(parsed_data):
    """
    Amino-acid index for 3′ P/LP region scans (NMD-escape protocol).
    Frameshift: strictly 3′ of the novel PTC (onset + shift when present).
    Nonsense: the stop position.
    """
    return resolved_ptc_stop_aa(parsed_data or {})


def _partial_exon_internal_cryptic(parsed_data):
    """Exon-internal cryptic product that shortens an exon. Not a whole-exon skip."""
    if not parsed_data or not parsed_data.get("splice_viz_exon_internal_cryptic"):
        return False
    cg = parsed_data.get("cryptic_gain_outcome") or {}
    if not isinstance(cg, dict) or cg.get("whole_exon_skip"):
        return False
    try:
        return int(cg.get("deleted_nt") or 0) > 0
    except (TypeError, ValueError):
        return False


def _partial_exon_internal_frameshift(parsed_data):
    """
    Out-of-frame exon-internal cryptic splice (frameshift + PTC).

    The lost tail is a frameshift, so P/LP evidence is downstream of the stop.
    It is not a skipped-exon deletion.
    """
    if not _partial_exon_internal_cryptic(parsed_data):
        return False
    cg = parsed_data.get("cryptic_gain_outcome") or {}
    if cg.get("in_frame") is False:
        return True
    return (
        parsed_data.get("is_splice_frameshift") is True
        and parsed_data.get("splice_is_in_frame") is False
    )


def _suppress_skipped_exon_scan_for_exon_internal_frameshift(parsed_data):
    """Drop skipped-exon interval fields so a frameshift product is not scanned as a deleted exon."""
    if not _partial_exon_internal_frameshift(parsed_data):
        return False
    for key in (
        "splice_deleted_coords",
        "splice_target_start_cds",
        "splice_target_end_cds",
        "splice_excised_partial",
        "skipped_exon_aa_range",
        "skipped_exon_aa_lo",
        "skipped_exon_aa_hi",
        "skipped_exon_pathogenic_hits",
        "skipped_exon_pathogenic_hit_count",
        "skipped_exon_plp_checked",
        "has_pathogenic_in_deleted_exon",
        "deleted_exon_pathogenic_string",
        "deleted_exon_pathogenic_link",
        "deleted_exon_pathogenic_vid",
    ):
        parsed_data.pop(key, None)
    return True


def _needs_downstream_clinvar_plp(parsed_data):
    """
    Whether to scan ClinVar for P/LP strictly 3′ of the PTC anchor.

    Covers a short protein extension, and structural NMD escape (last-exon /
    penultimate <50 nt) only when the removed tail is within the <10% rule.
    A last-exon PTC that removes more than 10% (MECP2 c.108_111del, ~75%)
    does not scan: the percent itself is the evidence, and the catalogue
    would list P/LP across most of the protein.
    Exon-internal out-of-frame cryptic splice uses this scan too, on the
    same <10% limit. The product is a frameshift, not a skipped exon.
    """
    if not parsed_data:
        return False
    # Junction partial-exon deletion evidence is the deleted coding span, not
    # every P/LP 3′ of a stop that already sits past the native CDS.
    if parsed_data.get("junction_partial_exon_primary"):
        return False
    # Early PTC on the next-Met pathway uses the upstream scan, not 3′ NMD-escape.
    if parsed_data.get("met_reinitiation"):
        return False
    csq = parsed_data.get("consequence", "")
    is_core_nmd_csq = csq in ("nonsense", "frameshift")
    is_extension_csq = csq in ("nonsense", "frameshift", "stop_lost")
    try:
        trunc_frac = float(parsed_data.get("nmd_escape_truncation_fraction") or 0.0)
    except (TypeError, ValueError):
        trunc_frac = 0.0
    is_protein_extension = (
        is_extension_csq
        and trunc_frac < 0.0
        and trunc_frac > -5.0
    )
    is_nmd_escape_downstream = (
        is_core_nmd_csq
        and bool(parsed_data.get("nmd_escape"))
        and is_marginal_loss(trunc_frac)
    )
    is_splice_oof_escape = (
        bool(parsed_data.get("is_splice_frameshift"))
        and bool(parsed_data.get("nmd_escape"))
        and is_marginal_loss(trunc_frac)
        and (
            "splice" in csq
            or _partial_exon_internal_frameshift(parsed_data)
        )
    )
    return bool(is_protein_extension or is_nmd_escape_downstream or is_splice_oof_escape)


def _scrambled_region_bounds(parsed_data):
    """Inclusive residues in a new reading frame before the novel stop.

    Last-exon frameshift: lo = onset + 1, hi = novel stop − 1 (SGSH 362→500
    is aa 363–499). Nonsense, and any PTC with no residues between onset and
    stop, returns (0, 0).
    """
    if not parsed_data:
        return (0, 0)
    csq = str(parsed_data.get("consequence") or "")
    if csq == "nonsense" and not parsed_data.get("is_splice_frameshift"):
        return (0, 0)
    try:
        onset = int(parsed_data.get("protein_start") or 0)
    except (TypeError, ValueError):
        onset = 0
    stop = resolved_ptc_stop_aa(parsed_data)
    if onset <= 0 or stop <= onset:
        return (0, 0)
    lo = onset + 1
    hi = stop - 1
    if lo <= 0 or hi < lo:
        return (0, 0)
    return (lo, hi)


def _needs_scrambled_region_plp(parsed_data):
    """Last-exon / NMD-escape gate, and a real scramble interval (not nonsense)."""
    if not _needs_downstream_clinvar_plp(parsed_data):
        return False
    lo, hi = _scrambled_region_bounds(parsed_data)
    return lo > 0 and hi >= lo


def _dedupe_region_plp_hits(hits):
    seen = set()
    out = []
    for hit in hits or []:
        if not isinstance(hit, dict):
            continue
        vid = str(hit.get("clinvar_vid") or "").strip()
        cnorm = str(hit.get("c_dot_norm") or "").strip().lower()
        key = ("vid", vid) if vid else (("c", cnorm) if cnorm else ("label", str(hit.get("label") or "")))
        if key in seen:
            continue
        seen.add(key)
        out.append(hit)
    return out


def _finalize_scrambled_plp_scan_metadata(parsed_data, effective_gene=None):
    """After the scramble-interval scan: flags, list link, and the nmd_math count."""
    if not _needs_scrambled_region_plp(parsed_data):
        return
    lo, hi = _scrambled_region_bounds(parsed_data)
    if lo <= 0 or hi < lo:
        return
    parsed_data["scrambled_aa_lo"] = lo
    parsed_data["scrambled_aa_hi"] = hi
    parsed_data["scrambled_plp_scan_performed"] = True
    hits = _dedupe_region_plp_hits(parsed_data.get("scrambled_pathogenic_hits") or [])
    hits.sort(key=lambda row: (int(row.get("position") or 0), str(row.get("source") or "")))
    parsed_data["scrambled_pathogenic_hits"] = hits
    parsed_data["scrambled_pathogenic_hit_count"] = len(hits)
    parsed_data["auto_scrambled_pathogenic"] = bool(hits)
    gene = (effective_gene or parsed_data.get("gene_symbol") or parsed_data.get("gene") or "").strip()
    if hits:
        list_url = _plp_region_clinvar_list_url(hits, gene=gene)
        if list_url:
            parsed_data["scrambled_pathogenic_clinvar_list_link"] = list_url
    ptc = resolved_ptc_stop_aa(parsed_data) or (hi + 1)
    if hits:
        note = (
            f"Scrambled C-terminus aa {lo}–{hi} (before novel stop {ptc}): "
            f"{len(hits)} ClinVar/HGMD P/LP"
        )
    else:
        note = f"Scrambled C-terminus aa {lo}–{hi} (before novel stop {ptc}): none"
    existing = str(parsed_data.get("nmd_math") or "")
    if note not in existing:
        parsed_data["nmd_math"] = f"{existing.rstrip()} {note}".strip()


def _finalize_plp_region_links(parsed_data, effective_gene=None):
    """Set matched-only ClinVar list URLs after upstream/downstream hits are merged."""
    gene = (effective_gene or parsed_data.get("gene_symbol") or parsed_data.get("gene") or "").strip()
    for direction in ("upstream", "downstream"):
        hits = parsed_data.get(f"{direction}_pathogenic_hits") or []
        if not hits:
            continue
        cv_hits = [h for h in hits if str(h.get("source") or "clinvar").lower() != "hgmd"]
        parsed_data[f"{direction}_pathogenic_hit_count"] = len(hits)
        parsed_data[f"{direction}_pathogenic_clinvar_count"] = len(cv_hits)
        list_url = _plp_region_clinvar_list_url(hits, gene=gene)
        if list_url:
            parsed_data[f"{direction}_pathogenic_clinvar_list_link"] = list_url
            parsed_data[f"auto_{direction}_pathogenic_link"] = list_url


def _finalize_downstream_plp_scan_metadata(parsed_data, effective_gene=None):
    """
    After the 3′ P/LP scan runs: flag completion, set exploratory ClinVar link when
    no matched hits, and populate nmd_math when structural NMD left it empty.
    """
    if not _needs_downstream_clinvar_plp(parsed_data):
        return
    anchor = _downstream_plp_anchor_aa(parsed_data)
    if anchor <= 0:
        return
    parsed_data["downstream_plp_scan_performed"] = True
    gene = (effective_gene or parsed_data.get("gene_symbol") or parsed_data.get("gene") or "").strip()
    if not parsed_data.get("downstream_pathogenic_clinvar_list_link"):
        from vc_engine.clinvar import _clinvar_gene_plp_search_url

        search_url = _clinvar_gene_plp_search_url(gene)
        if search_url:
            parsed_data["downstream_pathogenic_clinvar_search_link"] = search_url
    try:
        trunc_frac = float(parsed_data.get("nmd_escape_truncation_fraction") or 0.0)
    except (TypeError, ValueError):
        trunc_frac = 0.0
    p_len = parsed_data.get("protein_length") or "?"
    if trunc_frac < 0 and trunc_frac > -5:
        try:
            ter = int(parsed_data.get("novel_stop_aa") or anchor)
            plen_i = int(p_len)
        except (TypeError, ValueError):
            ter = anchor
            plen_i = 0
        expl = str(parsed_data.get("protein_extension_explanation") or "").strip()
        if not expl and plen_i > 0:
            kind = "stop_lost" if "stop_lost" in str(parsed_data.get("consequence") or "") else "frameshift"
            expl = protein_extension_explanation(
                ter, plen_i, str(parsed_data.get("nmd_decision_basis") or ""), kind=kind,
            )
        scan_bit = (
            f" ClinVar/HGMD scanned for P/LP strictly 3′ of aa {anchor} "
            f"(novel C-terminus past the reference stop)."
        )
        existing = str(parsed_data.get("nmd_math") or "")
        if expl and "extends the protein by" not in existing:
            parsed_data["nmd_math"] = expl
        if "3′ of aa" not in str(parsed_data.get("nmd_math") or ""):
            parsed_data["nmd_math"] = (
                f"{(parsed_data.get('nmd_math') or '').rstrip()}{scan_bit}"
            ).strip()
        if not parsed_data.get("downstream_pathogenic_hits"):
            zero_note = f" No matched ClinVar P/LP variants downstream of aa {anchor}."
            if zero_note.strip() not in str(parsed_data.get("nmd_math") or ""):
                parsed_data["nmd_math"] = (
                    f"{(parsed_data.get('nmd_math') or '').rstrip()}{zero_note}"
                )
        return
    elif trunc_frac > 0:
        pct = round(trunc_frac * 100, 1)
        if is_severe_loss(trunc_frac):
            pct_clause = f" ({pct}% of {p_len}-aa protein lost — ≥10% C-terminal truncation)"
        elif is_marginal_loss(trunc_frac):
            pct_clause = f" ({pct}% of {p_len}-aa protein lost — <10%; evaluate clinical criticality)"
        else:
            pct_clause = f" ({pct}% of {p_len}-aa protein lost)"
        scan_bit = f" ClinVar/HGMD scanned for P/LP strictly 3′ of aa {anchor}."
    else:
        pct_clause = ""
        scan_bit = f" ClinVar/HGMD scanned for P/LP strictly 3′ of aa {anchor}."
    base = f"Novel PTC at aa {anchor}{pct_clause}.{scan_bit}"
    if not (parsed_data.get("nmd_math") or "").strip():
        parsed_data["nmd_math"] = base
    elif parsed_data.get("downstream_pathogenic_hits"):
        pass
    elif "3′ of aa" not in str(parsed_data.get("nmd_math") or ""):
        parsed_data["nmd_math"] = f"{parsed_data['nmd_math'].rstrip()} {base}"
    if not parsed_data.get("downstream_pathogenic_hits"):
        zero_note = f" No matched ClinVar P/LP variants downstream of aa {anchor}."
        if zero_note.strip() not in str(parsed_data.get("nmd_math") or ""):
            parsed_data["nmd_math"] = f"{(parsed_data.get('nmd_math') or '').rstrip()}{zero_note}"


def _inframe_deleted_aa_bounds(parsed_data):
    """Inclusive residue span removed by a coding in-frame deletion. None when nothing is removed."""
    info = (parsed_data or {}).get("inframe_coding_outcome") or {}
    if not isinstance(info, dict):
        return None
    try:
        removed = int(info.get("del_aa_count") or 0)
        start = int(info.get("start_pos") or 0)
        end = int(info.get("end_pos") or start)
    except (TypeError, ValueError):
        return None
    if removed < 1 or start < 1:
        return None
    lo, hi = (start, end) if end >= start else (end, start)
    if hi < 1:
        return None
    return lo, hi


def _finalize_inframe_deleted_plp_links(parsed_data, effective_gene=None):
    """
    Matched-only ClinVar list when hits exist. A completed empty scan clears the
    soft MyVariant overlap flag and keeps a region search URL.
    """
    hits = parsed_data.get("inframe_deleted_pathogenic_hits") or []
    bounds = _inframe_deleted_aa_bounds(parsed_data)
    if bounds:
        parsed_data["inframe_deleted_aa_range"] = [bounds[0], bounds[1]]
    if hits:
        cv_hits = [h for h in hits if str(h.get("source") or "clinvar").lower() != "hgmd"]
        parsed_data["inframe_deleted_pathogenic_hit_count"] = len(hits)
        parsed_data["inframe_deleted_pathogenic_clinvar_count"] = len(cv_hits)
        list_url = _clinvar_multi_vid_search_url(
            [str(h.get("clinvar_vid") or "").strip() for h in cv_hits]
        )
        if list_url:
            parsed_data["inframe_deleted_pathogenic_clinvar_list_link"] = list_url
        rep = cv_hits[0] if cv_hits else hits[0]
        parsed_data["inframe_deleted_pathogenic_string"] = rep.get("label") or ""
        parsed_data["inframe_deleted_pathogenic_vid"] = rep.get("clinvar_vid") or ""
        parsed_data["inframe_overlap_pathogenic"] = True
        return
    parsed_data["inframe_deleted_pathogenic_hit_count"] = 0
    parsed_data["inframe_deleted_pathogenic_clinvar_count"] = 0
    if parsed_data.get("inframe_deleted_plp_checked"):
        parsed_data["inframe_overlap_pathogenic"] = False
    if parsed_data.get("inframe_deleted_pathogenic_clinvar_search_link"):
        return
    coords = parsed_data.get("inframe_deleted_coords") or {}
    from vc_engine.clinvar import _clinvar_gene_plp_search_url, _clinvar_region_plp_search_url

    search = ""
    if coords.get("chr") and coords.get("start") and coords.get("end"):
        search = _clinvar_region_plp_search_url(coords.get("chr"), coords.get("start"), coords.get("end"))
    if not search:
        gene = (effective_gene or parsed_data.get("gene_symbol") or parsed_data.get("gene") or "").strip()
        search = _clinvar_gene_plp_search_url(gene)
    if search:
        parsed_data["inframe_deleted_pathogenic_clinvar_search_link"] = search


def _inframe_deleted_plp_hits_markup(parsed_data):
    """Clinical-context HTML for P/LP alleles inside a coding in-frame deletion."""
    bounds = _inframe_deleted_aa_bounds(parsed_data)
    aa_lbl = ""
    if bounds:
        lo, hi = bounds
        aa_lbl = f"aa {lo}" if lo == hi else f"aa {lo}–{hi}"
    hits = parsed_data.get("inframe_deleted_pathogenic_hits") or []
    if hits:
        parts = [_plp_region_hit_item_html(h) for h in hits]
        has_hgmd = any(str(h.get("source") or "").lower() == "hgmd" for h in hits)
        label = (
            "ClinVar / HGMD P/LP variants inside the deleted region"
            if has_hgmd
            else "ClinVar P/LP variants inside the deleted region"
        )
        range_txt = f" ({aa_lbl})" if aa_lbl else ""
        list_url = parsed_data.get("inframe_deleted_pathogenic_clinvar_list_link") or ""
        head = (
            f"<b>In-frame del/indel with P/LP inside</b> the deleted region{range_txt}. "
            f'<span style="font-weight:600;">{label}</span>'
        )
        head += _plp_region_matched_clinvar_link_html(hits, list_url)
        return head + ": " + "; ".join(parts) + "."
    if not parsed_data.get("inframe_deleted_plp_checked"):
        return ""
    where = f" ({aa_lbl})" if aa_lbl else ""
    sentence = (
        f"No ClinVar/HGMD P/LP alleles found inside the deleted region{where}."
    )
    link = parsed_data.get("inframe_deleted_pathogenic_clinvar_search_link") or ""
    if link:
        sentence += (
            f' <a href="{html.escape(link, quote=True)}" target="_blank" '
            f'style="color:#5eead4;text-decoration:underline;">Search ClinVar region</a>'
        )
    return sentence


def _finalize_skipped_exon_plp_links(parsed_data):
    """Matched-only ClinVar list URL for P/LP variants inside the skipped exon."""
    hits = parsed_data.get("skipped_exon_pathogenic_hits") or []
    if not hits:
        return
    cv_hits = [h for h in hits if str(h.get("source") or "clinvar").lower() != "hgmd"]
    parsed_data["skipped_exon_pathogenic_hit_count"] = len(hits)
    parsed_data["skipped_exon_pathogenic_clinvar_count"] = len(cv_hits)
    list_url = _clinvar_multi_vid_search_url(
        [str(h.get("clinvar_vid") or "").strip() for h in cv_hits]
    )
    if list_url:
        parsed_data["skipped_exon_pathogenic_clinvar_list_link"] = list_url
        parsed_data["deleted_exon_pathogenic_link"] = list_url
    if hits:
        parsed_data["has_pathogenic_in_deleted_exon"] = True
        rep = cv_hits[0] if cv_hits else hits[0]
        parsed_data["deleted_exon_pathogenic_string"] = rep.get("label") or ""
        parsed_data["deleted_exon_pathogenic_vid"] = rep.get("clinvar_vid") or ""


def _cds_pos_to_genomic(parsed_data, cds_pos):
    """Map one 1-based CDS coordinate to genomic position on the curated transcript."""
    try:
        cds_pos = int(cds_pos)
    except (TypeError, ValueError):
        return None, None
    if cds_pos <= 0:
        return None, None
    g0 = parsed_data.get("cds_genomic_start")
    g1 = parsed_data.get("cds_genomic_end")
    if g0 is None or g1 is None:
        return None, None
    try:
        g0, g1 = int(g0), int(g1)
        strand = int(parsed_data.get("transcript_strand") or 1)
    except (TypeError, ValueError):
        return None, None
    for cx in parsed_data.get("coding_exons") or []:
        try:
            sc = int(cx.get("start_cds") or 0)
            ec = int(cx.get("end_cds") or 0)
        except (TypeError, ValueError):
            continue
        if not (sc <= cds_pos <= ec):
            continue
        ol_s = max(int(cx["start"]), g0)
        ol_e = min(int(cx["end"]), g1)
        if ol_s > ol_e:
            return None, None
        offset = cds_pos - sc
        chrom = cx.get("chr") or parsed_data.get("transcript_chrom") or parsed_data.get("grch38_chrom")
        if strand == -1:
            return chrom, ol_e - offset
        return chrom, ol_s + offset
    return None, None


def _cds_interval_to_genomic(parsed_data, cdna_lo, cdna_hi):
    """Map inclusive 1-based CDS interval → genomic interval for ClinVar VCF fetch."""
    try:
        cdna_lo = int(cdna_lo)
        cdna_hi = int(cdna_hi)
    except (TypeError, ValueError):
        return None
    if cdna_lo <= 0 or cdna_hi < cdna_lo:
        return None
    chr_lo, g_lo = _cds_pos_to_genomic(parsed_data, cdna_lo)
    chr_hi, g_hi = _cds_pos_to_genomic(parsed_data, cdna_hi)
    if not chr_lo or g_lo is None or g_hi is None:
        return None
    return {
        "chr": str(chr_lo).replace("chr", ""),
        "start": min(int(g_lo), int(g_hi)),
        "end": max(int(g_lo), int(g_hi)),
    }


def _cryptic_excised_cdna_bounds(parsed_data):
    """Return inclusive 1-based CDS bounds for a cryptic-splice excised segment, if any."""
    cg = parsed_data.get("cryptic_gain_outcome") or {}
    lo = cg.get("excised_cdna_lo")
    hi = cg.get("excised_cdna_hi")
    if lo is not None and hi is not None:
        try:
            lo_i, hi_i = int(lo), int(hi)
            if lo_i > 0 and hi_i >= lo_i:
                return lo_i, hi_i
        except (TypeError, ValueError):
            pass
    new_site = cg.get("new_site_cdna")
    ex_lo = cg.get("exon_cds_start")
    ex_hi = cg.get("exon_cds_end")
    use_donor = cg.get("use_donor_cryptic")
    try:
        new_site = int(new_site)
        ex_lo = int(ex_lo)
        ex_hi = int(ex_hi)
    except (TypeError, ValueError):
        return None
    if use_donor:
        lo_i, hi_i = new_site + 1, ex_hi
    else:
        lo_i, hi_i = ex_lo, new_site - 1
    if lo_i > 0 and hi_i >= lo_i:
        return lo_i, hi_i
    return None


def _splice_deleted_coords_complete(parsed_data):
    """True when splice_deleted_coords has usable chr/start/end for VCF fetch."""
    del_c = parsed_data.get("splice_deleted_coords") or {}
    if not isinstance(del_c, dict):
        return False
    return bool(del_c.get("chr") and del_c.get("start") and del_c.get("end"))


def _utr_donor_blocks_coding_skip(parsed_data):
    """Pre-ATG UTR donor: do not hydrate a coding-exon skip from geometry."""
    return bool(
        (parsed_data or {}).get("pre_atg_splice_donor")
        or (parsed_data or {}).get("utr_coding_skip_sop_suppressed")
    )


def _whole_exon_skip_modeled(parsed_data):
    """True when a whole-exon skip product is active but coords may still be missing."""
    # A partial exon-internal cryptic product sets splice_is_in_frame for its own
    # frame call. That is not a whole-exon skip.
    if _utr_donor_blocks_coding_skip(parsed_data):
        return False
    if _partial_exon_internal_cryptic(parsed_data):
        return False
    if _splice_deleted_coords_complete(parsed_data):
        return False
    if parsed_data.get("spliceai_exon_skip_spliceai_primary"):
        return True
    if parsed_data.get("splice_fraction_lost") is not None:
        return True
    if parsed_data.get("splice_is_in_frame") is not None:
        return True
    if parsed_data.get("exon_skip_oof_fs_ter"):
        return True
    if parsed_data.get("splice_target_start_cds") and parsed_data.get("splice_target_end_cds"):
        return True
    sfm = (parsed_data.get("splice_frame_math") or "").lower()
    return "exon" in sfm and "skip" in sfm


def _resolve_skipped_coding_exon_row(parsed_data, coding_exons):
    """Pick the coding-exon row removed by whole-exon skip when coords are not set yet."""
    if not coding_exons:
        return None
    c_dot_early = (parsed_data.get("c_dot") or "").replace(" ", "")
    m_plus_early = re.search(r"c\.(-?\d+)\s*\+", c_dot_early, re.I)
    m_minus_early = re.search(r"c\.(-?\d+)\s*-\s*", c_dot_early, re.I)
    if m_plus_early and not m_minus_early:
        try:
            if int(m_plus_early.group(1)) < 1:
                return None
        except (TypeError, ValueError):
            pass
    try:
        sc = int(parsed_data.get("splice_target_start_cds") or 0)
        ec = int(parsed_data.get("splice_target_end_cds") or 0)
        if sc > 0 and ec >= sc:
            for cx in coding_exons:
                if int(cx.get("start_cds") or 0) == sc and int(cx.get("end_cds") or 0) == ec:
                    return cx
    except (TypeError, ValueError):
        pass

    c_dot = (parsed_data.get("c_dot") or "").lower()
    m_minus = re.search(r"c\.(-?\d+)\s*-\s*", c_dot)
    m_plus = re.search(r"c\.(-?\d+)\s*\+", c_dot)
    try:
        ve = int(parsed_data.get("variant_exon") or 0)
    except (TypeError, ValueError):
        ve = 0

    if m_minus and not m_plus:
        # Acceptor c.N−k removes the exon that starts at c.N, even when variant_exon
        # still points at an upstream exon (Met / E2 when the skip is E3).
        try:
            n = int(m_minus.group(1))
        except (TypeError, ValueError):
            n = 0
        if n:
            for cx in coding_exons:
                if int(cx.get("start_cds") or 0) == n:
                    return cx
        if ve > 0:
            for cx in coding_exons:
                if int(cx.get("anatomical_rank") or 0) == ve:
                    return cx
        if n:
            c3 = [cx for cx in coding_exons if int(cx.get("start_cds") or 0) >= n]
            if c3:
                c3.sort(
                    key=lambda x: (
                        int(x.get("start_cds") or 0),
                        int(x.get("anatomical_rank") or 0),
                    )
                )
                return c3[0]
    elif m_plus and not m_minus:
        try:
            n_donor = int(m_plus.group(1))
        except (TypeError, ValueError):
            n_donor = 0
        # c.-N+ (N < 1) is a 5′ UTR intron donor. Do not snap to the nearest CDS exon.
        if n_donor < 1:
            return None
        if ve > 0:
            for cx in coding_exons:
                if int(cx.get("anatomical_rank") or 0) == ve:
                    return cx
        try:
            n = int(m_plus.group(1))
        except (TypeError, ValueError):
            n = 0
        if n:
            cands = [
                cx for cx in coding_exons
                if int(cx.get("start_cds") or 0) <= n <= int(cx.get("end_cds") or 0)
            ]
            if cands:
                cands.sort(key=lambda x: abs(int(x.get("end_cds") or 0) - n))
                return cands[0]
            ranked = sorted(
                coding_exons,
                key=lambda x: (abs(int(x.get("end_cds") or 0) - n), int(x.get("anatomical_rank") or 0)),
            )
            if ranked:
                return ranked[0]
    elif not m_minus and not m_plus:
        # Exonic c.N (no +/−): the skipped exon is the coding exon that contains N.
        m_plain = re.search(r"c\.(-?\d+)", c_dot)
        if m_plain:
            try:
                n_ex = int(m_plain.group(1))
            except (TypeError, ValueError):
                n_ex = 0
            if n_ex:
                spanning = [
                    cx for cx in coding_exons
                    if int(cx.get("start_cds") or 0) <= n_ex <= int(cx.get("end_cds") or 0)
                ]
                if spanning:
                    return spanning[0]
        if ve > 0:
            for cx in coding_exons:
                if int(cx.get("anatomical_rank") or 0) == ve:
                    return cx
    return None


def _hydrate_whole_exon_skip_deleted_coords(parsed_data):
    """
    Fill splice_deleted_coords when exon skip is modeled (SpliceAI or structural math)
    but the classic splice-frame block did not run (e.g. intron_variant + c.N± only).
    """
    if _utr_donor_blocks_coding_skip(parsed_data):
        parsed_data.pop("splice_deleted_coords", None)
        parsed_data.pop("splice_target_start_cds", None)
        parsed_data.pop("splice_target_end_cds", None)
        return False
    if _splice_deleted_coords_complete(parsed_data):
        return True
    # Drop incomplete placeholders so a later coding_exons fetch can refill.
    if parsed_data.get("splice_deleted_coords"):
        parsed_data.pop("splice_deleted_coords", None)
    if not _whole_exon_skip_modeled(parsed_data):
        return False
    coding_exons = parsed_data.get("coding_exons") or []
    cx = _resolve_skipped_coding_exon_row(parsed_data, coding_exons)
    if not cx or not cx.get("chr") or not cx.get("start") or not cx.get("end"):
        return False
    parsed_data["splice_deleted_coords"] = {
        "chr": cx.get("chr"),
        "start": cx.get("start"),
        "end": cx.get("end"),
    }
    if not parsed_data.get("splice_target_start_cds"):
        parsed_data["splice_target_start_cds"] = cx.get("start_cds")
        parsed_data["splice_target_end_cds"] = cx.get("end_cds")
    if parsed_data.get("splice_is_in_frame") is None:
        try:
            bp = int(cx.get("length_bp") or 0)
            if bp > 0:
                parsed_data["splice_is_in_frame"] = (bp % 3 == 0)
        except (TypeError, ValueError):
            pass
    return True


def _skipped_exon_plp_scan_banner_html(parsed_data):
    """Prominent skipped-exon ClinVar P/LP scan status for splice product panels."""
    region = _excised_region_noun(parsed_data)
    aa_lbl = _skipped_exon_aa_range_label(parsed_data)
    aa_bit = f" (protein {aa_lbl})" if aa_lbl else ""
    if parsed_data.get("has_pathogenic_in_deleted_exon"):
        n = len(parsed_data.get("skipped_exon_pathogenic_hits") or [])
        lbl = "1 P/LP match" if n == 1 else f"{n} P/LP matches"
        link = parsed_data.get("skipped_exon_pathogenic_clinvar_list_link") or parsed_data.get(
            "deleted_exon_pathogenic_link"
        )
        if link:
            return (
                f'<b>Skipped exon ClinVar P/LP scan:</b> <a href="{html.escape(link)}" '
                f'target="_blank" style="color:#fca5a5;text-decoration:underline;font-weight:bold;">'
                f"{lbl} in the {region}{aa_bit}</a>."
            )
        return f"<b>Skipped exon ClinVar P/LP scan:</b> {lbl} in the {region}{aa_bit}."
    if parsed_data.get("skipped_exon_plp_checked"):
        return (
            f"<b>Skipped exon ClinVar P/LP scan:</b> No P/LP variants in the {region}{aa_bit} "
            f"(local ClinVar VCF + HGMD protein-position scan)."
        )
    if parsed_data.get("skipped_exon_plp_vcf_unavailable"):
        return (
            f"<b>Skipped exon ClinVar P/LP scan:</b> "
            f"<span style=\"color:#fbbf24;\">Local ClinVar VCF not loaded on this server — "
            f"HGMD-only / manual ClinVar check may still be needed for the {region}{aa_bit}.</span>"
        )
    if _whole_exon_skip_modeled(parsed_data) or parsed_data.get("splice_deleted_coords"):
        reason = (
            "transcript exon coordinates were not available yet (Ensembl lookup)"
            if not (parsed_data.get("coding_exons") or [])
            else "could not map the skipped exon interval on this transcript"
        )
        return (
            f"<b>Skipped exon ClinVar P/LP scan:</b> "
            f"<span style=\"color:#fbbf24;\">Not run — {reason}.</span>"
        )
    return ""


def _hydrate_splice_excised_region(parsed_data):
    """Promote cryptic-splice excised CDNA into splice_deleted_coords for P/LP scan."""
    # Out-of-frame exon-internal products are frameshifts. P/LP is downstream of
    # the PTC, not a skipped-exon interval over the excised nucleotides.
    if _partial_exon_internal_frameshift(parsed_data):
        return False
    if _splice_deleted_coords_complete(parsed_data):
        return True
    if parsed_data.get("splice_deleted_coords"):
        parsed_data.pop("splice_deleted_coords", None)
    bounds = _cryptic_excised_cdna_bounds(parsed_data)
    if not bounds:
        return False
    excised_lo, excised_hi = bounds
    geo = _cds_interval_to_genomic(parsed_data, excised_lo, excised_hi)
    if not geo or not geo.get("chr") or not geo.get("start") or not geo.get("end"):
        return False
    parsed_data["splice_deleted_coords"] = geo
    parsed_data["splice_excised_partial"] = True
    parsed_data["splice_target_start_cds"] = excised_lo
    parsed_data["splice_target_end_cds"] = excised_hi
    parsed_data["skipped_exon_aa_range"] = [
        (excised_lo + 2) // 3,
        (excised_hi + 2) // 3,
    ]
    return True


def _excised_region_noun(parsed_data):
    return "excised region" if parsed_data.get("splice_excised_partial") else "skipped exon"


def _hydrate_skipped_exon_aa_bounds(parsed_data):
    """CDS bounds of the skipped exon → inclusive protein aa [lo, hi] on the curated transcript."""
    rng = parsed_data.get("skipped_exon_aa_range")
    if isinstance(rng, (list, tuple)) and len(rng) == 2:
        try:
            lo, hi = int(rng[0]), int(rng[1])
            if lo > 0 and hi > 0:
                if lo > hi:
                    lo, hi = hi, lo
                return lo, hi
        except (TypeError, ValueError):
            pass
    bounds = []
    for key in ("splice_target_start_cds", "splice_target_end_cds"):
        try:
            vi = int(parsed_data.get(key) or 0)
            if vi > 0:
                bounds.append((vi + 2) // 3)
        except (TypeError, ValueError):
            continue
    if len(bounds) != 2:
        return None
    lo, hi = min(bounds), max(bounds)
    parsed_data["skipped_exon_aa_range"] = [lo, hi]
    parsed_data["skipped_exon_aa_lo"] = lo
    parsed_data["skipped_exon_aa_hi"] = hi
    return lo, hi


def _skipped_exon_aa_range_label(parsed_data):
    """Plain 'aa lo–hi' label for skipped-exon headers."""
    bounds = _hydrate_skipped_exon_aa_bounds(parsed_data)
    if not bounds:
        return ""
    lo, hi = bounds
    return f"aa {lo}–{hi}"


def _skipped_exon_uniprot_overlap_html(parsed_data):
    """UniProt domains/motifs overlapping the skipped exon protein span."""
    line = _skipped_exon_uniprot_report_line(parsed_data)
    return f"<br>{line}" if line else ""


def _skipped_exon_region_context_html(parsed_data):
    """Skipped-exon aa span + UniProt cross-reference for review panels."""
    aa_lbl = _skipped_exon_aa_range_label(parsed_data)
    if not aa_lbl:
        return ""
    region = _excised_region_noun(parsed_data)
    if parsed_data.get("splice_excised_partial"):
        lead = f"Excised splice region maps to protein {html.escape(aa_lbl)} on the curated transcript."
    else:
        lead = f"Skipped exon maps to protein {html.escape(aa_lbl)} on the curated transcript."
    parts = [
        f'<span style="color:#94a3b8;">{lead}</span>'
    ]
    up = _skipped_exon_uniprot_overlap_html(parsed_data)
    if up:
        parts.append(up)
    return "<br>".join(parts)


def _skipped_exon_plp_hits_markup(parsed_data):
    """HTML fragment: P/LP variants inside skipped exon (local ClinVar VCF scan)."""
    hits = parsed_data.get("skipped_exon_pathogenic_hits") or []
    if not hits:
        return ""
    parts = [_plp_region_hit_item_html(h) for h in hits]
    list_url = (
        parsed_data.get("skipped_exon_pathogenic_clinvar_list_link")
        or parsed_data.get("deleted_exon_pathogenic_link")
        or _clinvar_multi_vid_search_url([h.get("clinvar_vid") for h in hits])
    )
    has_hgmd = any(str(h.get("source") or "").lower() == "hgmd" for h in hits)
    aa_lbl = _skipped_exon_aa_range_label(parsed_data)
    range_txt = f" ({aa_lbl})" if aa_lbl else ""
    region = _excised_region_noun(parsed_data)
    label_txt = (
        f"ClinVar / HGMD P/LP variants inside the {region}"
        if has_hgmd
        else f"ClinVar P/LP variants inside the {region}"
    )
    head = (
        '<br><br><span style="font-weight:600;color:#cbd5e1;">'
        f"{label_txt}{range_txt}</span>"
    )
    head += _plp_region_matched_clinvar_link_html(hits, list_url)
    head += ": "
    body = head + "; ".join(parts) + "."
    up = _skipped_exon_uniprot_overlap_html(parsed_data)
    return body + (up or "")


def _pmid_links_html(pmids, color="#fbbf24"):
    """PubMed links for PMIDs stored on a P/LP hit."""
    parts = []
    seen = set()
    for raw in pmids or []:
        s = str(raw).replace(".0", "").strip()
        if not s.isdigit() or s in seen:
            continue
        seen.add(s)
        parts.append(
            f'<a href="https://pubmed.ncbi.nlm.nih.gov/{s}/" target="_blank" rel="noopener noreferrer" '
            f'style="color:{color};text-decoration:underline;">[PMID: {html.escape(s)}]</a>'
        )
    return (" " + " ".join(parts)) if parts else ""


def _plp_region_hit_item_html(h):
    """
    One semicolon-delimited hit for upstream/downstream P/LP lists.
    ClinVar: HGVS/classification as plain text plus gold [VID: nnn] link (alternate-allele UI).
    HGMD: name and tag only. The public HGMD site does not resolve these URLs.
    """
    src = str(h.get("source") or "clinvar").lower()
    lab = html.escape(str(h.get("label") or ""))
    mech = str(h.get("mechanism_badge") or "").strip()
    if mech:
        lab += f' <span style="color:#fcd34d;font-weight:600;">{html.escape(mech)}</span>'
    lk = str(h.get("link") or "").strip()
    if "hgmd.cf.ac.uk" in lk.lower():
        lk = ""
    badge = (
        ' <span style="color:#94a3b8;font-size:0.85em;">(HGMD)</span>'
        if src == "hgmd"
        else ' <span style="color:#94a3b8;font-size:0.85em;">(ClinVar)</span>'
    )
    papers = _pmid_links_html(h.get("pmids"))
    if src == "hgmd":
        return lab + badge + papers
    vid = str(h.get("clinvar_vid") or "").strip()
    vid_html = ""
    if vid.isdigit():
        vurl = f"https://www.ncbi.nlm.nih.gov/clinvar/variation/{vid}/"
        vid_html = (
            f' <a href="{html.escape(vurl, quote=True)}" target="_blank" rel="noopener noreferrer" '
            f'style="color:#fbbf24;text-decoration:underline;">[VID: {html.escape(vid)}]</a>'
        )
    elif lk:
        vid_html = (
            f' <a href="{html.escape(lk, quote=True)}" target="_blank" rel="noopener noreferrer" '
            f'style="color:#fbbf24;text-decoration:underline;">ClinVar record</a>'
        )
    pos = h.get("position")
    pos_html = ""
    if pos is not None:
        try:
            pos_html = (
                f' <span style="color:#94a3b8;font-size:0.9em;">(aa {int(pos)})</span>'
            )
        except (TypeError, ValueError):
            pass
    return lab + pos_html + vid_html + badge + papers


def _upstream_plp_hits_markup(parsed_data, next_met_pos=None):
    """HTML fragment: upstream_pathogenic_hits with ClinVar / HGMD links (empty if none)."""
    uh = parsed_data.get("upstream_pathogenic_hits")
    if not uh:
        return ""
    parts = []
    has_hgmd = False
    has_cv = False
    for h in uh:
        src = str(h.get("source") or "clinvar").lower()
        if src == "hgmd":
            has_hgmd = True
        else:
            has_cv = True
        parts.append(_plp_region_hit_item_html(h))
    if not parts:
        return ""
    try:
        nm = int(next_met_pos)
    except (TypeError, ValueError):
        nm = 0
    if nm > 0:
        if has_cv and has_hgmd:
            head = (
                '<br><br><span style="font-weight:600;color:#cbd5e1;">ClinVar P/LP and HGMD catalogue variants upstream of the '
                f"next Met (protein position &lt; {nm})</span>: "
            )
        elif has_hgmd:
            head = (
                '<br><br><span style="font-weight:600;color:#cbd5e1;">HGMD catalogue variants upstream of the '
                f"next Met (protein position &lt; {nm})</span>: "
            )
        else:
            head = (
                '<br><br><span style="font-weight:600;color:#cbd5e1;">ClinVar P/LP variants upstream of the '
                f"next Met (protein position &lt; {nm})</span>: "
            )
    else:
        if has_cv and has_hgmd:
            head = (
                '<br><br><span style="font-weight:600;color:#cbd5e1;">'
                "ClinVar P/LP and HGMD catalogue variants (N-terminal segment)</span>: "
            )
        elif has_hgmd:
            head = (
                '<br><br><span style="font-weight:600;color:#cbd5e1;">'
                "HGMD catalogue variants (N-terminal segment)</span>: "
            )
        else:
            head = (
                '<br><br><span style="font-weight:600;color:#cbd5e1;">'
                "ClinVar P/LP variants (N-terminal segment)</span>: "
            )
    gene = (parsed_data.get("gene_symbol") or parsed_data.get("gene") or "").strip()
    list_url = (
        parsed_data.get("upstream_pathogenic_clinvar_list_link")
        or _plp_region_clinvar_list_url(uh, gene=gene)
    )
    head += _plp_region_matched_clinvar_link_html(uh, list_url)
    return head + "; ".join(parts) + "."


def _downstream_plp_hits_markup(parsed_data, variant_aa_pos=None):
    """HTML fragment: downstream_pathogenic_hits with ClinVar / HGMD links (empty if none)."""
    dh = parsed_data.get("downstream_pathogenic_hits")
    if not dh:
        return ""
    parts = []
    has_hgmd = False
    has_cv = False
    for h in dh:
        src = str(h.get("source") or "clinvar").lower()
        if src == "hgmd":
            has_hgmd = True
        else:
            has_cv = True
        parts.append(_plp_region_hit_item_html(h))
    if not parts:
        return ""
    if variant_aa_pos is not None:
        try:
            va = int(variant_aa_pos)
        except (TypeError, ValueError):
            va = 0
    else:
        va = _downstream_plp_anchor_aa(parsed_data)
    try:
        ps = int(parsed_data.get("protein_start") or 0)
    except (TypeError, ValueError):
        ps = 0
    region_label = "the novel PTC" if va > 0 and va != ps else "this variant"
    if va > 0:
        if has_cv and has_hgmd:
            head = (
                '<br><br><span style="font-weight:600;color:#cbd5e1;">ClinVar P/LP and HGMD catalogue variants downstream of '
                f"{region_label} (protein position &gt; {va})</span>: "
            )
        elif has_hgmd:
            head = (
                '<br><br><span style="font-weight:600;color:#cbd5e1;">HGMD catalogue variants downstream of '
                f"{region_label} (protein position &gt; {va})</span>: "
            )
        else:
            head = (
                '<br><br><span style="font-weight:600;color:#cbd5e1;">ClinVar P/LP variants downstream of '
                f"{region_label} (protein position &gt; {va})</span>: "
            )
    else:
        if has_cv and has_hgmd:
            head = (
                '<br><br><span style="font-weight:600;color:#cbd5e1;">'
                "ClinVar P/LP and HGMD catalogue variants (downstream / 3′)</span>: "
            )
        elif has_hgmd:
            head = (
                '<br><br><span style="font-weight:600;color:#cbd5e1;">'
                "HGMD catalogue variants (downstream / 3′)</span>: "
            )
        else:
            head = (
                '<br><br><span style="font-weight:600;color:#cbd5e1;">'
                "ClinVar P/LP variants (downstream / 3′)</span>: "
            )
    gene = (parsed_data.get("gene_symbol") or parsed_data.get("gene") or "").strip()
    list_url = (
        parsed_data.get("downstream_pathogenic_clinvar_list_link")
        or _plp_region_clinvar_list_url(dh, gene=gene)
    )
    head += _plp_region_matched_clinvar_link_html(dh, list_url)
    return head + "; ".join(parts) + "."


def _scrambled_plp_hits_markup(parsed_data):
    """HTML fragment: P/LP inside the scrambled C-terminus (empty if none)."""
    hits = parsed_data.get("scrambled_pathogenic_hits") or []
    if not hits:
        return ""
    parts = []
    has_hgmd = False
    has_cv = False
    for hit in hits:
        src = str(hit.get("source") or "clinvar").lower()
        if src == "hgmd":
            has_hgmd = True
        else:
            has_cv = True
        parts.append(_plp_region_hit_item_html(hit))
    if not parts:
        return ""
    try:
        lo = int(parsed_data.get("scrambled_aa_lo") or 0)
        hi = int(parsed_data.get("scrambled_aa_hi") or 0)
    except (TypeError, ValueError):
        lo, hi = 0, 0
    span = f" (aa {lo}–{hi})" if lo > 0 and hi >= lo else ""
    if has_cv and has_hgmd:
        title = "ClinVar P/LP and HGMD catalogue variants in the scrambled C-terminus"
    elif has_hgmd:
        title = "HGMD catalogue variants in the scrambled C-terminus"
    else:
        title = "ClinVar P/LP variants in the scrambled C-terminus"
    head = (
        f'<br><br><span style="font-weight:600;color:#cbd5e1;">{title}{span}</span>: '
    )
    gene = (parsed_data.get("gene_symbol") or parsed_data.get("gene") or "").strip()
    list_url = (
        parsed_data.get("scrambled_pathogenic_clinvar_list_link")
        or _plp_region_clinvar_list_url(hits, gene=gene)
    )
    head += _plp_region_matched_clinvar_link_html(hits, list_url)
    return head + "; ".join(parts) + "."


def _deleted_exon_analysis_evidence_html(parsed_data):
    """Skipped-exon P/LP list for logic / report prose (matched ClinVar hits only)."""
    return _skipped_exon_plp_hits_markup(parsed_data)
