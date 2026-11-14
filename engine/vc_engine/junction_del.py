"""Junction-spanning genomic deletions (intron↔exon).

Primary product is the partial-exon deletion (Alamut-style base counts).
A SpliceAI whole-exon skip is an alternate, not the lead product.
Out-of-frame coding span is a frameshift; the novel stop is resolved on the
mutant CDS and, when that ORF does not close, on cDNA plus the 3′ UTR.
"""
from __future__ import annotations

import re

from vc_engine.hgvs import _AA_ONE_TO_THREE
from vc_engine.truncation import formalize_frameshift_ptc, parse_frameshift_hgvs

_TX_PREFIX = re.compile(r"^(?:NM_|NR_|ENST)\d+(?:\.\d+)?:", re.I)
_ACCEPTOR_DEL = re.compile(
    r"c\.(\d+)-(\d+)_(\d+)del(?:[ACGT]+|\d+)?",
    re.I,
)
_DONOR_DEL = re.compile(
    r"c\.(\d+)_(\d+)\+(\d+)del(?:[ACGT]+|\d+)?",
    re.I,
)
_HIT_FS_TER = re.compile(
    r"p\.(?:[A-Z][a-z]{2}|[A-Z])(\d+)(?:[A-Z][a-z]{2}|[A-Z])?fs(?:Ter|\*)(\d+)",
    re.I,
)
_MECH_BADGE = {
    "strong": "[mechanism match]",
    "weak": "[weak / different mechanism]",
    "overlap": "[overlap only]",
}
_SPLICEAI_STRONG = 0.2


def _cdot_body(c_dot: str) -> str:
    text = re.sub(r"\s+", "", str(c_dot or ""))
    return _TX_PREFIX.sub("", text)


def parse_junction_spanning_deletion(c_dot: str):
    """Parse acceptor ``c.N-k_Mdel`` and donor ``c.N_M+kdel`` / ``c.N_N+kdel``.

    Returns None for pure-exonic or pure-intronic alleles. Counts:
    ``intronic_nt`` = k, ``exonic_nt`` = M − N + 1, ``total_nt`` = sum.
    """
    body = _cdot_body(c_dot)
    match = _ACCEPTOR_DEL.search(body)
    if match:
        exon_start = int(match.group(1))
        intronic = int(match.group(2))
        exonic_end = int(match.group(3))
        if intronic < 1 or exonic_end < exon_start:
            return None
        exonic = exonic_end - exon_start + 1
        return _span_record(
            side="acceptor",
            exon_anchor_c=exon_start,
            exonic_c_lo=exon_start,
            exonic_c_hi=exonic_end,
            intronic_nt=intronic,
            exonic_nt=exonic,
        )
    match = _DONOR_DEL.search(body)
    if match:
        exonic_lo = int(match.group(1))
        exonic_hi = int(match.group(2))
        intronic = int(match.group(3))
        if intronic < 1 or exonic_hi < exonic_lo:
            return None
        exonic = exonic_hi - exonic_lo + 1
        return _span_record(
            side="donor",
            exon_anchor_c=exonic_lo,
            exonic_c_lo=exonic_lo,
            exonic_c_hi=exonic_hi,
            intronic_nt=intronic,
            exonic_nt=exonic,
        )
    return None


def _span_record(*, side, exon_anchor_c, exonic_c_lo, exonic_c_hi, intronic_nt, exonic_nt):
    total = intronic_nt + exonic_nt
    oof = exonic_nt % 3 != 0
    onset = (exonic_c_lo + 2) // 3
    frame = "frameshift" if oof else "in-frame"
    label = (
        f"Partial exon del: {total} bp ({intronic_nt} intron + {exonic_nt} exon) — {frame}"
    )
    return {
        "side": side,
        "exon_anchor_c": exon_anchor_c,
        "exonic_c_lo": exonic_c_lo,
        "exonic_c_hi": exonic_c_hi,
        "intronic_nt": intronic_nt,
        "exonic_nt": exonic_nt,
        "total_nt": total,
        "oof": oof,
        "onset_aa": onset,
        "aa_lo": (exonic_c_lo + 2) // 3,
        "aa_hi": (exonic_c_hi + 2) // 3,
        "label": label,
    }


def junction_partial_exon_label(span) -> str:
    return str((span or {}).get("label") or "")


def _codon_table():
    from vc_engine.splice import _CODON_TABLE_FULL
    return _CODON_TABLE_FULL


def _translate_until_stop(seq: str):
    table = _codon_table()
    clean = re.sub(r"[^ACGT]", "", str(seq or "").upper())
    aas = []
    for index in range(0, len(clean) - 2, 3):
        amino = table.get(clean[index:index + 3], "X")
        aas.append(amino)
        if amino == "*":
            break
    return aas


def _delete_exonic_span(cds: str, c_lo: int, c_hi: int) -> str:
    seq = re.sub(r"[^ACGT]", "", str(cds or "").upper())
    if not seq or c_lo < 1 or c_hi < c_lo or c_hi > len(seq):
        return ""
    return seq[: c_lo - 1] + seq[c_hi:]


def _cds_and_utr(parsed_data, http_session):
    cds = parsed_data.get("cds_seq") or ""
    utr = parsed_data.get("utr3_seq") or ""
    if cds and utr:
        return cds, utr
    if cds and not http_session:
        return cds, utr
    from vc_engine.splice import _stop_lost_cds_and_utr
    return _stop_lost_cds_and_utr(parsed_data, http_session)


def resolve_junction_frameshift(parsed_data, span, http_session=None):
    """Translate the mutant CDS after the exonic deletion.

    When the shifted ORF has no stop inside the CDS, keep reading frame 0
    into the 3′ UTR. Writes ``hgvs_p`` when the first changed residue and the
    stop are both known.
    """
    if not span or not span.get("oof"):
        return False
    cds, utr = _cds_and_utr(parsed_data, http_session)
    mutant_cds = _delete_exonic_span(cds, span["exonic_c_lo"], span["exonic_c_hi"])
    if not mutant_cds:
        parsed_data["junction_onset_aa"] = span["onset_aa"]
        return False
    transcript = mutant_cds + re.sub(r"[^ACGT]", "", str(utr or "").upper())
    ref_aas = _translate_until_stop(cds)
    mut_aas = _translate_until_stop(transcript)
    if not ref_aas or not mut_aas or "*" not in ref_aas or "*" not in mut_aas:
        parsed_data["junction_onset_aa"] = span["onset_aa"]
        return False
    onset = None
    for index, (ref_aa, mut_aa) in enumerate(zip(ref_aas, mut_aas)):
        if ref_aa != mut_aa:
            onset = index + 1
            break
    if onset is None:
        parsed_data["junction_onset_aa"] = span["onset_aa"]
        return False
    stop_index = mut_aas.index("*") + 1
    if stop_index < onset:
        return False
    plen = ref_aas.index("*")
    ref_aa = ref_aas[onset - 1]
    alt_aa = mut_aas[onset - 1]
    ref3 = _AA_ONE_TO_THREE.get(ref_aa, "Xaa")
    if alt_aa == "*":
        hgvs = f"p.{ref3}{onset}Ter"
    else:
        alt3 = _AA_ONE_TO_THREE.get(alt_aa, "Xaa")
        ter_n = stop_index - onset + 1
        hgvs = f"p.{ref3}{onset}{alt3}fsTer{ter_n}"
    stop_base0 = (stop_index - 1) * 3
    in_utr = stop_base0 >= len(mutant_cds)
    past_native = stop_index > plen
    if past_native:
        terminus = "utr3"
        where = "into 3′UTR" if in_utr else "past the native stop"
        note = (
            f"frameshift → {hgvs} (new stop past p.Ter{plen} / {where}; "
            "not an early ORF PTC)"
        )
    else:
        terminus = "early_ptc"
        note = (
            f"frameshift → {hgvs} (early ORF PTC at p.Ter{stop_index}; "
            f"native stop p.Ter{plen})"
        )
    parsed_data["hgvs_p"] = hgvs
    parsed_data["frameshift_hgvs_from_cds"] = True
    parsed_data["protein_length"] = plen
    parsed_data["junction_onset_aa"] = onset
    parsed_data["junction_stop_aa"] = stop_index
    parsed_data["junction_terminus_class"] = terminus
    parsed_data["junction_terminus_in_utr3"] = bool(in_utr or past_native)
    parsed_data["junction_terminus_note"] = note
    formalize_frameshift_ptc(parsed_data, onset, stop_index, plen, force=True)
    return True


def _variant_is_last_exon(parsed_data) -> bool:
    try:
        rank = int(parsed_data.get("variant_exon") or parsed_data.get("snpeff_exon_rank") or 0)
    except (TypeError, ValueError):
        rank = 0
    try:
        total = int(parsed_data.get("nmd_exon_total") or parsed_data.get("snpeff_exon_total") or 0)
    except (TypeError, ValueError):
        total = 0
    if rank > 0 and total > 0 and rank == total:
        return True
    exons = parsed_data.get("coding_exons") or []
    if rank > 0 and exons:
        last = 0
        for row in exons:
            try:
                last = max(last, int(row.get("anatomical_rank") or 0))
            except (TypeError, ValueError):
                continue
        if last and rank == last:
            return True
    return False


def _score(parsed_data, key):
    try:
        return float(parsed_data.get(key) or 0)
    except (TypeError, ValueError):
        return 0.0


def junction_isoform_lines(parsed_data):
    """Product 1 is the genomic partial-exon deletion. Skip is alternate."""
    if not parsed_data or not parsed_data.get("junction_partial_exon_primary"):
        return []
    label = str(parsed_data.get("junction_partial_exon_label") or "").strip()
    note = str(parsed_data.get("junction_terminus_note") or "").strip()
    lead = label
    if note:
        lead = f"{label}. {note}" if label else note
    lines = [f"Product 1: {lead}"] if lead else []
    span = parsed_data.get("junction_span") or {}
    side = span.get("side")
    loss_key = "spliceai_ds_al" if side == "acceptor" else "spliceai_ds_dl"
    loss_tag = "AL" if side == "acceptor" else "DL"
    loss = _score(parsed_data, loss_key)
    if loss >= _SPLICEAI_STRONG:
        lines.append(
            f"Product 2: whole-exon skip — alternate ({loss_tag} {loss:.2f})"
        )
    gain_key = "spliceai_ds_ag" if side == "acceptor" else "spliceai_ds_dg"
    gain_tag = "AG" if side == "acceptor" else "DG"
    gain = _score(parsed_data, gain_key)
    if gain >= _SPLICEAI_STRONG:
        product_n = len(lines) + 1
        lines.append(
            f"Product {product_n}: cryptic splice — optional ({gain_tag} {gain:.2f})"
        )
    return lines


def junction_intro_sentence(parsed_data, gene, c_dot) -> str:
    label = str(parsed_data.get("junction_partial_exon_label") or "Partial exon deletion").strip()
    note = str(parsed_data.get("junction_terminus_note") or "").strip()
    c_dot_s = (c_dot or parsed_data.get("c_dot") or "").strip()
    body = f"{gene} {c_dot_s} → {label}."
    if note:
        body += f" {note}."
    if any("whole-exon skip" in line for line in junction_isoform_lines(parsed_data)):
        body += " Whole-exon skip is the alternate splice product."
    return body


def _demote_skip_math(parsed_data, product1_plain: str):
    """Put the partial-exon sentence in front of splice math once."""
    sfm = str(parsed_data.get("splice_frame_math") or "")
    marker = "Product 1 (partial exon deletion)"
    if marker in sfm:
        parsed_data["splice_frame_math"] = re.sub(
            rf"(<b>{re.escape(marker)}:</b> ).*?(?=<br>|$)",
            rf"\1{product1_plain}",
            sfm,
            count=1,
        )
        return
    shifted = sfm
    for src, dst in (
        ("Product 3", "Product 4"),
        ("Product 2", "Product 3"),
        ("Product 1", "Product 2"),
    ):
        shifted = shifted.replace(src, dst)
    head = f"<b>{marker}:</b> {product1_plain}"
    parsed_data["splice_frame_math"] = f"{head}<br>{shifted}" if shifted else head
    parsed_data["splice_site_overlap_secondary"] = True


def apply_junction_partial_exon_primary(parsed_data, http_session=None) -> bool:
    """After splice reconcile: genomic partial-exon deletion owns the readout.

    Out-of-frame coding span becomes the primary frameshift. Whole-exon skip
    stays in the splice math as a later product.
    """
    if not parsed_data:
        return False
    span = parse_junction_spanning_deletion(parsed_data.get("c_dot") or "")
    if not span:
        return False
    parsed_data["junction_span"] = span
    parsed_data["junction_partial_exon_primary"] = True
    parsed_data["junction_partial_exon_label"] = span["label"]
    parsed_data["junction_intronic_nt"] = span["intronic_nt"]
    parsed_data["junction_exonic_nt"] = span["exonic_nt"]
    parsed_data["junction_total_nt"] = span["total_nt"]
    parsed_data["junction_exonic_c_lo"] = span["exonic_c_lo"]
    parsed_data["junction_exonic_c_hi"] = span["exonic_c_hi"]
    parsed_data["junction_onset_aa"] = parsed_data.get("junction_onset_aa") or span["onset_aa"]
    parsed_data["spliceai_exon_skip_spliceai_primary"] = False
    if span["oof"]:
        previous = (parsed_data.get("consequence") or "").strip()
        if previous and previous != "frameshift":
            parsed_data.setdefault("original_consequence", previous)
        parsed_data["consequence"] = "frameshift"
        parsed_data["junction_frameshift_primary"] = True
        resolve_junction_frameshift(parsed_data, span, http_session)
        last_exon = _variant_is_last_exon(parsed_data)
        past = parsed_data.get("junction_terminus_class") == "utr3" or bool(
            parsed_data.get("junction_terminus_in_utr3")
        )
        if past or last_exon:
            parsed_data["nmd_escape"] = True
            basis = parsed_data.get("junction_terminus_note") or span["label"]
            if last_exon and "NMD" not in str(basis):
                basis = f"{basis} Last-exon / 3′UTR terminus escapes NMD."
            parsed_data["nmd_decision_basis"] = basis
        elif parsed_data.get("junction_terminus_class") == "early_ptc":
            parsed_data["nmd_escape"] = False
            parsed_data["nmd_decision_basis"] = parsed_data.get("junction_terminus_note") or ""
        note = str(parsed_data.get("junction_terminus_note") or "").strip()
        math_line = span["label"] if not note else f"{span['label']}. {note}"
        parsed_data["nmd_math"] = math_line
    else:
        previous = (parsed_data.get("consequence") or "").strip()
        if previous and "inframe" not in previous:
            parsed_data.setdefault("original_consequence", previous)
        parsed_data["consequence"] = "inframe_deletion"
        parsed_data["junction_frameshift_primary"] = False
        math_line = span["label"]
        parsed_data["nmd_math"] = math_line
    _demote_skip_math(parsed_data, str(parsed_data.get("nmd_math") or span["label"]))
    return True


def hydrate_junction_deleted_coords(parsed_data) -> bool:
    """Genomic interval of the deleted exonic bases plus the deleted intronic flank.

    This is the partial-exon deletion, not the rest of the exon.
    """
    if not parsed_data or not parsed_data.get("junction_partial_exon_primary"):
        return False
    span = parsed_data.get("junction_span") or parse_junction_spanning_deletion(
        parsed_data.get("c_dot") or ""
    )
    if not span:
        return False
    parsed_data["junction_span"] = span
    from vc_engine.regions import _cds_interval_to_genomic
    geo = _cds_interval_to_genomic(parsed_data, span["exonic_c_lo"], span["exonic_c_hi"])
    if not geo or not geo.get("chr") or geo.get("start") is None or geo.get("end") is None:
        return False
    try:
        start = int(geo["start"])
        end = int(geo["end"])
        intronic = int(span.get("intronic_nt") or 0)
        strand = int(parsed_data.get("transcript_strand") or 1)
    except (TypeError, ValueError):
        return False
    if intronic > 0:
        if span.get("side") == "donor":
            if strand >= 0:
                end += intronic
            else:
                start -= intronic
        else:
            if strand >= 0:
                start -= intronic
            else:
                end += intronic
    if start < 1:
        start = 1
    if end < start:
        start, end = end, start
    parsed_data["junction_deleted_coords"] = {
        "chr": str(geo.get("chr")).replace("chr", ""),
        "start": start,
        "end": end,
    }
    return True


def _coding_exons(parsed_data):
    rows = []
    for cx in (parsed_data or {}).get("coding_exons") or []:
        try:
            rows.append({
                "start": int(cx["start"]),
                "end": int(cx["end"]),
                "start_cds": int(cx["start_cds"]),
                "end_cds": int(cx["end_cds"]),
            })
        except (KeyError, TypeError, ValueError):
            continue
    rows.sort(key=lambda row: row["start"])
    try:
        strand = int((parsed_data or {}).get("transcript_strand") or 1)
    except (TypeError, ValueError):
        strand = 1
    return rows, strand


def _cdot_token_at_genomic(parsed_data, pos):
    """Transcript token for one genomic base: '5262' or '5260-10'. Empty when unmapped."""
    exons, strand = _coding_exons(parsed_data)
    try:
        pos = int(pos)
    except (TypeError, ValueError):
        return ""
    for cx in exons:
        if cx["start"] <= pos <= cx["end"]:
            if strand < 0:
                return str(cx["start_cds"] + (cx["end"] - pos))
            return str(cx["start_cds"] + (pos - cx["start"]))
    for prev, nxt in zip(exons, exons[1:]):
        if not (prev["end"] < pos < nxt["start"]):
            continue
        to_prev = pos - prev["end"]
        to_next = nxt["start"] - pos
        if to_next <= to_prev:
            return f"{nxt['start_cds']}-{to_next}"
        return f"{prev['end_cds']}+{to_prev}"
    return ""


def genomic_span_coding_hgvs(parsed_data, g_lo, g_hi):
    """c. name for a deleted genomic span on the curated transcript. Empty when unmapped."""
    try:
        lo = int(g_lo)
        hi = int(g_hi)
    except (TypeError, ValueError):
        return ""
    if hi < lo:
        lo, hi = hi, lo
    left = _cdot_token_at_genomic(parsed_data, lo)
    right = _cdot_token_at_genomic(parsed_data, hi)
    if not left or not right:
        return ""
    _, strand = _coding_exons(parsed_data)
    if strand < 0:
        left, right = right, left
    if left == right:
        return f"c.{left}del"
    return f"c.{left}_{right}del"


def _genomic_span_from_hit(hit):
    genomic = re.search(
        r"g\.(\d+)(?:_(\d+))?",
        " ".join(str(hit.get(key) or "") for key in ("genomic_hgvs", "label")),
        re.I,
    )
    if not genomic:
        return None
    lo = int(genomic.group(1))
    hi = int(genomic.group(2) or lo)
    if hi < lo:
        lo, hi = hi, lo
    return lo, hi


def _classification_suffix(label):
    parts = re.findall(r"\(([^)]+)\)", str(label or ""))
    for part in reversed(parts):
        if not part.lower().startswith("p."):
            return f" ({part})"
    return ""


def apply_clinvar_coding_labels(parsed_data, hits):
    """ClinVar rows show transcript c. HGVS. Genomic g. stays off the label."""
    for hit in hits or []:
        if not isinstance(hit, dict):
            continue
        if str(hit.get("source") or "clinvar").lower() == "hgmd":
            continue
        label = str(hit.get("label") or "")
        if re.search(r"\bc\.\d", label, re.I) and not re.search(r"\bg\.\d", label, re.I):
            continue
        span = _genomic_span_from_hit(hit)
        cdot = genomic_span_coding_hgvs(parsed_data, *span) if span else ""
        sig = _classification_suffix(label)
        vid = str(hit.get("clinvar_vid") or "").strip()
        if cdot:
            hit["label"] = f"{cdot}{sig}"
            if not hit.get("c_dot_norm"):
                hit["c_dot_norm"] = cdot.lower()
        elif vid:
            hit["label"] = f"ClinVar variation {vid}{sig}"
        elif re.search(r"\bg\.\d", label, re.I):
            hit["label"] = f"ClinVar{sig}"
    return hits


def junction_deleted_region_context_html(parsed_data) -> str:
    """Logic-section sentence for P/LP alleles inside the partial-exon deletion."""
    if not parsed_data or not parsed_data.get("junction_partial_exon_primary"):
        return ""
    if not parsed_data.get("junction_deleted_plp_checked") and not parsed_data.get("junction_span_plp_hits"):
        return ""
    span = parsed_data.get("junction_span") or {}
    try:
        lo = int(span.get("exonic_c_lo") or parsed_data.get("junction_exonic_c_lo") or 0)
        hi = int(span.get("exonic_c_hi") or parsed_data.get("junction_exonic_c_hi") or 0)
        intronic = int(span.get("intronic_nt") or parsed_data.get("junction_intronic_nt") or 0)
    except (TypeError, ValueError):
        lo = hi = intronic = 0
    where = f"c.{lo}–{hi}" if lo and hi else "the deleted coding span"
    if intronic:
        where += f" plus {intronic} intronic nt"
    import html as _html
    hits = parsed_data.get("junction_span_plp_hits") or []
    link = str(parsed_data.get("junction_deleted_search_link") or "").strip()
    link_html = ""
    if link:
        link_html = (
            f' <a href="{_html.escape(link, quote=True)}" target="_blank" '
            f'style="color:#5eead4;text-decoration:underline;">Matched variants</a>'
        )
    clinvar_n = sum(
        1 for hit in hits if str(hit.get("source") or "clinvar").lower() != "hgmd"
    )
    hgmd_n = len(hits) - clinvar_n
    catalogues = f"{clinvar_n} ClinVar, {hgmd_n} HGMD"
    if not hits:
        return (
            f"No ClinVar or HGMD P/LP alleles inside the deleted region ({where})."
            f"{link_html}"
        )
    from vc_engine.regions import _plp_region_hit_item_html
    parts = [_plp_region_hit_item_html(hit) for hit in hits]
    return (
        f"<b>P/LP inside the deleted region</b> ({where}; {catalogues}): "
        + "; ".join(parts)
        + "."
        + link_html
    )


def expand_junction_intron_flank(parsed_data) -> bool:
    """Include the deleted intronic flank in the ClinVar fetch window."""
    if not parsed_data or not parsed_data.get("junction_partial_exon_primary"):
        return False
    if parsed_data.get("junction_intron_flank_applied"):
        return False
    span = parsed_data.get("junction_span") or {}
    coords = parsed_data.get("splice_deleted_coords") or {}
    try:
        start = int(coords.get("start"))
        end = int(coords.get("end"))
        intronic = int(span.get("intronic_nt") or 0)
        strand = int(parsed_data.get("transcript_strand") or 1)
    except (TypeError, ValueError):
        return False
    if intronic < 1 or end < start:
        return False
    if span.get("side") == "donor":
        if strand >= 0:
            end += intronic
        else:
            start -= intronic
    else:
        if strand >= 0:
            start -= intronic
        else:
            end += intronic
    if start < 1:
        start = 1
    updated = dict(coords)
    updated["start"] = start
    updated["end"] = end
    parsed_data["splice_deleted_coords"] = updated
    parsed_data["junction_intron_flank_applied"] = True
    return True


def _hit_text(hit) -> str:
    if not isinstance(hit, dict):
        return ""
    return " ".join(
        str(hit.get(key) or "")
        for key in ("c_dot_norm", "label", "hgvs_c", "hgvs_p", "genomic_hgvs")
    )


def parse_hit_change(text: str):
    """Classify a catalogue allele as frameshift, nonsense, splice, missense, or other."""
    body = _cdot_body(text)
    lowered = body.lower()
    fs_ter = _HIT_FS_TER.search(body)
    acceptor = _ACCEPTOR_DEL.search(body)
    if acceptor:
        lo = int(acceptor.group(1))
        hi = int(acceptor.group(3))
        length = hi - lo + 1
        return {
            "kind": "frameshift" if length % 3 else "inframe",
            "c_lo": lo,
            "c_hi": hi,
            "intron_off": int(acceptor.group(2)),
            "intron_sign": "-",
            "anchor": lo,
            "fs_ter": fs_ter,
        }
    donor = _DONOR_DEL.search(body)
    if donor:
        lo = int(donor.group(1))
        hi = int(donor.group(2))
        length = hi - lo + 1
        return {
            "kind": "frameshift" if length % 3 else "inframe",
            "c_lo": lo,
            "c_hi": hi,
            "intron_off": int(donor.group(3)),
            "intron_sign": "+",
            "anchor": hi,
            "fs_ter": fs_ter,
        }
    ranged = re.search(r"c\.(\d+)_(\d+)(del|dup|ins|delins)", body, re.I)
    if ranged:
        lo = int(ranged.group(1))
        hi = int(ranged.group(2))
        if hi < lo:
            lo, hi = hi, lo
        length = hi - lo + 1
        kind = "frameshift" if length % 3 or fs_ter else "inframe"
        return {"kind": kind, "c_lo": lo, "c_hi": hi, "fs_ter": fs_ter}
    single = re.search(r"c\.(\d+)(del|dup|ins)([ACGT]*)", body, re.I)
    if single and "_" not in body.lower().split(single.group(2).lower(), 1)[0]:
        lo = int(single.group(1))
        bases = single.group(3) or ""
        length = len(bases) if bases else 1
        kind = "frameshift" if length % 3 or fs_ter else "inframe"
        return {"kind": kind, "c_lo": lo, "c_hi": lo + length - 1, "fs_ter": fs_ter}
    splice = re.search(r"c\.(\d+)([+-])(\d+)[ACGT]>[ACGT]", body, re.I)
    if splice:
        return {
            "kind": "splice",
            "anchor": int(splice.group(1)),
            "intron_sign": splice.group(2),
            "intron_off": int(splice.group(3)),
            "fs_ter": None,
        }
    snv = re.search(r"c\.(\d+)[ACGT]>[ACGT]", body, re.I)
    if snv:
        synonymous = bool(
            re.search(r"p\.([A-Za-z]{3})\d+\1", body)
            or re.search(r"p\.(?:=|\(=\)|=)", lowered)
        )
        pos = int(snv.group(1))
        kind = "synonymous" if synonymous else "nonsense" if re.search(r"(?:ter|\*)", lowered) else "missense"
        if re.search(r"p\.(?:[A-Z][a-z]{2}|[A-Z])\d+(?:\*|Ter)\b", body) and not fs_ter:
            kind = "nonsense"
        return {"kind": kind, "c_lo": pos, "c_hi": pos, "fs_ter": fs_ter}
    if fs_ter or re.search(r"\bfs\b|frameshift", lowered):
        change = {"kind": "frameshift", "fs_ter": fs_ter}
    elif re.search(r"p\.(?:[A-Z][a-z]{2}|[A-Z])\d+(?:\*|Ter)\b", body):
        change = {"kind": "nonsense", "fs_ter": None}
    else:
        genomic = re.search(
            r"g\.(\d+)(?:_(\d+))?(del|dup|ins|delins)([ACGT]*)",
            body,
            re.I,
        )
        gsnv = re.search(r"g\.(\d+)[ACGT]>[ACGT]", body, re.I)
        if genomic:
            lo = int(genomic.group(1))
            hi = int(genomic.group(2) or lo)
            if hi < lo:
                lo, hi = hi, lo
            bases = genomic.group(4) or ""
            length = (hi - lo + 1) if genomic.group(2) else (len(bases) or 1)
            change = {
                "kind": "frameshift" if length % 3 else "inframe",
                "g_lo": lo,
                "g_hi": hi,
                "fs_ter": fs_ter,
            }
        elif gsnv:
            pos = int(gsnv.group(1))
            change = {"kind": "missense", "g_lo": pos, "g_hi": pos, "fs_ter": None}
        else:
            change = {"kind": "other", "fs_ter": fs_ter}
    return _attach_genomic_span(change, body)


def _attach_genomic_span(change, body):
    """Keep a g. coordinate when the label also has a c. description."""
    if not isinstance(change, dict) or change.get("g_lo") is not None:
        return change
    genomic = re.search(r"g\.(\d+)(?:_(\d+))?", str(body or ""), re.I)
    if not genomic:
        return change
    lo = int(genomic.group(1))
    hi = int(genomic.group(2) or lo)
    if hi < lo:
        lo, hi = hi, lo
    change["g_lo"] = lo
    change["g_hi"] = hi
    return change


def _intervals_overlap(change, c_lo, c_hi) -> bool:
    lo = change.get("c_lo")
    hi = change.get("c_hi")
    if lo is None or hi is None or c_lo is None or c_hi is None:
        return False
    return not (hi < c_lo or lo > c_hi)


def _genomic_interval_overlap(change, coords) -> bool:
    if not isinstance(coords, dict) or change.get("g_lo") is None:
        return False
    try:
        win_lo = int(coords.get("start"))
        win_hi = int(coords.get("end"))
        lo = int(change.get("g_lo"))
        hi = int(change.get("g_hi") if change.get("g_hi") is not None else lo)
    except (TypeError, ValueError):
        return False
    if win_hi < win_lo:
        win_lo, win_hi = win_hi, win_lo
    if hi < lo:
        lo, hi = hi, lo
    return not (hi < win_lo or lo > win_hi)


def _in_deleted_intron(change, span) -> bool:
    if change.get("kind") != "splice" or not span:
        return False
    try:
        off = int(change.get("intron_off") or 0)
        limit = int(span.get("intronic_nt") or 0)
    except (TypeError, ValueError):
        return False
    if off < 1 or off > limit:
        return False
    if span.get("side") == "acceptor" and change.get("intron_sign") == "-":
        return int(change.get("anchor") or 0) == int(span.get("exon_anchor_c") or 0)
    if span.get("side") == "donor" and change.get("intron_sign") == "+":
        return int(change.get("anchor") or 0) == int(span.get("exonic_c_hi") or 0)
    return False


def _hit_terminus_class(change, protein_length):
    found = change.get("fs_ter")
    if not found or not protein_length:
        return None
    try:
        onset = int(found.group(1))
        count = int(found.group(2))
        plen = int(protein_length)
    except (TypeError, ValueError):
        return None
    stop = onset + count - 1
    if stop <= 0 or plen <= 0:
        return None
    return "utr3" if stop > plen else "early_ptc"


def _lof(kind: str) -> bool:
    return kind in ("frameshift", "nonsense", "splice")


def classify_plp_hit(hit, profile) -> str:
    """Return strong, weak, overlap, or hide for one catalogue hit."""
    role = (profile or {}).get("role") or ""
    change = parse_hit_change(_hit_text(hit))
    kind = change.get("kind") or "other"
    c_lo = profile.get("c_lo")
    c_hi = profile.get("c_hi")
    overlaps = _intervals_overlap(change, c_lo, c_hi)
    query_terminus = profile.get("terminus") or ""
    hit_terminus = _hit_terminus_class(change, profile.get("protein_length"))
    same_terminus = hit_terminus is None or not query_terminus or hit_terminus == query_terminus

    if role in ("deleted_span", "junction"):
        span = profile.get("span") or {}
        in_intron = _in_deleted_intron(change, span)
        in_genomic = _genomic_interval_overlap(change, profile.get("coords"))
        if kind == "splice" and in_intron:
            return "weak"
        if not overlaps and not in_intron and not in_genomic:
            return "hide"
        if kind == "missense":
            return "weak"
        if kind == "synonymous" or kind == "splice":
            return "hide"
        if kind == "frameshift" and same_terminus:
            return "strong"
        if kind == "nonsense" and (query_terminus in ("", "early_ptc") or same_terminus):
            if query_terminus == "utr3":
                return "overlap"
            return "strong"
        if kind == "inframe":
            return "overlap"
        if kind in ("frameshift", "nonsense"):
            return "overlap"
        return "hide"

    if role == "skipped_exon":
        if not overlaps and change.get("c_lo") is not None:
            return "hide"
        if _lof(kind):
            return "strong"
        if kind == "missense":
            return "weak"
        return "hide"

    if role == "downstream":
        if query_terminus == "utr3":
            return "weak"
        if _lof(kind):
            return "strong"
        if kind == "missense":
            return "weak"
        return "overlap"

    if role == "upstream":
        if _lof(kind):
            return "strong"
        if kind == "missense":
            return "weak"
        return "hide"

    if role == "scrambled":
        if kind == "missense":
            return "weak"
        if kind == "frameshift" and same_terminus:
            return "strong"
        if kind == "frameshift":
            return "overlap"
        if kind == "nonsense":
            return "overlap"
        return "hide"
    return "overlap"


def _tag_hit(hit, tier: str):
    tagged = dict(hit)
    tagged["mechanism_tier"] = tier
    tagged["mechanism_badge"] = _MECH_BADGE.get(tier, "")
    return tagged


def triage_plp_hits(hits, profile, *, hide_filtered=False):
    shown = []
    for hit in hits or []:
        if not isinstance(hit, dict):
            continue
        tier = classify_plp_hit(hit, profile)
        if tier == "hide" and hide_filtered:
            continue
        if tier == "hide":
            continue
        shown.append(_tag_hit(hit, tier))
    order = {"strong": 0, "weak": 1, "overlap": 2}
    shown.sort(key=lambda row: (order.get(row.get("mechanism_tier"), 9), str(row.get("label") or "")))
    return shown


def _profile_from_parsed(parsed_data, role):
    span = parsed_data.get("junction_span") or {}
    try:
        plen = int(parsed_data.get("protein_length") or 0)
    except (TypeError, ValueError):
        plen = 0
    terminus = parsed_data.get("junction_terminus_class") or ""
    if not terminus:
        spec = parse_frameshift_hgvs(parsed_data.get("hgvs_p") or "")
        if spec and plen and spec["stop"] > plen:
            terminus = "utr3"
        elif spec and plen:
            terminus = "early_ptc"
    if role in ("deleted_span", "junction") and span:
        c_lo, c_hi = span.get("exonic_c_lo"), span.get("exonic_c_hi")
    elif role == "skipped_exon":
        c_lo = parsed_data.get("splice_target_start_cds")
        c_hi = parsed_data.get("splice_target_end_cds")
    else:
        c_lo = c_hi = None
    return {
        "role": "deleted_span" if role == "junction" else role,
        "span": span,
        "c_lo": c_lo,
        "c_hi": c_hi,
        "aa_lo": span.get("aa_lo"),
        "aa_hi": span.get("aa_hi"),
        "protein_length": plen,
        "terminus": terminus,
        "nmd_escape": parsed_data.get("nmd_escape"),
        "onset_aa": parsed_data.get("junction_onset_aa") or parsed_data.get("protein_start"),
        "stop_aa": parsed_data.get("junction_stop_aa") or parsed_data.get("novel_stop_aa"),
        "coords": parsed_data.get("junction_deleted_coords") or {},
    }


def annotate_region_plp_mechanisms(parsed_data):
    """Badge region P/LP hits. Junction dels keep strong and weak; hide out-of-span LOF."""
    if not parsed_data:
        return False
    if parsed_data.get("junction_partial_exon_primary"):
        tight = list(parsed_data.get("junction_deleted_span_hits") or [])
        raw = list(parsed_data.get("skipped_exon_pathogenic_hits") or [])
        if tight:
            source = tight
        else:
            if not parsed_data.get("junction_span_plp_hits_raw") and raw:
                parsed_data["junction_span_plp_hits_raw"] = raw
            source = parsed_data.get("junction_span_plp_hits_raw") or raw
        apply_clinvar_coding_labels(parsed_data, source)
        shown = triage_plp_hits(
            source,
            _profile_from_parsed(parsed_data, "junction"),
            hide_filtered=True,
        )
        parsed_data["junction_span_plp_hits"] = shown
        from vc_engine.clinvar import _clinvar_multi_vid_search_url
        list_url = _clinvar_multi_vid_search_url(
            [str(hit.get("clinvar_vid") or "").strip() for hit in shown]
        )
        if list_url:
            parsed_data["junction_deleted_search_link"] = list_url
        parsed_data["junction_span_plp_strong_count"] = sum(
            1 for hit in shown if hit.get("mechanism_tier") == "strong"
        )
        if shown:
            import html as _html
            bits = [
                f"{hit.get('label') or ''} {hit.get('mechanism_badge') or ''}".strip()
                for hit in shown
            ]
            summary = "; ".join(bits)
            parsed_data["junction_span_plp_summary"] = summary
            sfm = str(parsed_data.get("splice_frame_math") or "")
            if "Deleted-span P/LP:" not in sfm:
                parsed_data["splice_frame_math"] = (
                    f"{sfm}<br><b>Deleted-span P/LP:</b> {_html.escape(summary)}"
                    if sfm else f"<b>Deleted-span P/LP:</b> {_html.escape(summary)}"
                )
        parsed_data["skipped_exon_pathogenic_hits"] = []
        parsed_data["has_pathogenic_in_deleted_exon"] = False
        parsed_data["skipped_exon_pathogenic_hit_count"] = 0
        parsed_data["skipped_exon_pathogenic_clinvar_count"] = 0
    roles = (
        ("downstream_pathogenic_hits", "downstream"),
        ("upstream_pathogenic_hits", "upstream"),
        ("scrambled_pathogenic_hits", "scrambled"),
        ("skipped_exon_pathogenic_hits", "skipped_exon"),
    )
    for key, role in roles:
        if key == "skipped_exon_pathogenic_hits" and parsed_data.get("junction_partial_exon_primary"):
            continue
        hits = parsed_data.get(key) or []
        if not hits:
            continue
        parsed_data[key] = triage_plp_hits(hits, _profile_from_parsed(parsed_data, role))
    return True
