"""Coding-sequence map for the review panel.

The payload is ``parsed_data['sequence_map_viz']``. Junction intron flanks
come from the existing splice helpers so an intronic SNV is drawn on the
real AG/GT, not on a CDS-only window.
"""

from __future__ import annotations

import re
from typing import Optional

from vc_engine.hgvs import _parse_missense_substitution_hgvs_p

_CODON = {
    "TTT": "F", "TTC": "F", "TTA": "L", "TTG": "L",
    "TCT": "S", "TCC": "S", "TCA": "S", "TCG": "S",
    "TAT": "Y", "TAC": "Y", "TAA": "*", "TAG": "*",
    "TGT": "C", "TGC": "C", "TGA": "*", "TGG": "W",
    "CTT": "L", "CTC": "L", "CTA": "L", "CTG": "L",
    "CCT": "P", "CCC": "P", "CCA": "P", "CCG": "P",
    "CAT": "H", "CAC": "H", "CAA": "Q", "CAG": "Q",
    "CGT": "R", "CGC": "R", "CGA": "R", "CGG": "R",
    "ATT": "I", "ATC": "I", "ATA": "I", "ATG": "M",
    "ACT": "T", "ACC": "T", "ACA": "T", "ACG": "T",
    "AAT": "N", "AAC": "N", "AAA": "K", "AAG": "K",
    "AGT": "S", "AGC": "S", "AGA": "R", "AGG": "R",
    "GTT": "V", "GTC": "V", "GTA": "V", "GTG": "V",
    "GCT": "A", "GCC": "A", "GCA": "A", "GCG": "A",
    "GAT": "D", "GAC": "D", "GAA": "E", "GAG": "E",
    "GGT": "G", "GGC": "G", "GGA": "G", "GGG": "G",
}

_SNV = re.compile(
    r"c\.(-?\d+)(?:([+-])(\d+))?([ACGT])>([ACGT])",
    re.I,
)
_DEL = re.compile(r"c\.(\d+)(?:_(\d+))?del(?!ins)", re.I)
_DELINS = re.compile(r"c\.(\d+)(?:_(\d+))?delins([ACGT]+)", re.I)
_INDEL = re.compile(r"c\.(\d+)(?:_(\d+))?(?:del|dup|ins|delins)", re.I)
_FS = re.compile(
    r"p\.(?:[A-Z][a-z]{2}|[A-Z*])(\d+)(?:[A-Z][a-z]{2}|[A-Z])?fs(?:Ter|\*)(\d+)",
    re.I,
)
_PLP = re.compile(r"pathogenic|likely pathogenic|^dm", re.I)
_BENIGN = re.compile(r"benign|uncertain|vus", re.I)


def _aa_letter(codon: str) -> str:
    return _CODON.get((codon or "").upper(), "X")


def _aa_name(letter: str) -> str:
    return "Ter" if letter == "*" else letter


def parse_snv(c_dot: str):
    match = _SNV.search(str(c_dot or ""))
    if not match:
        return None
    return {
        "anchor": int(match.group(1)),
        "sign": match.group(2) or "",
        "offset": int(match.group(3) or 0),
        "ref": match.group(4).upper(),
        "alt": match.group(5).upper(),
    }


def parse_del(c_dot: str):
    match = _DEL.search(str(c_dot or ""))
    if not match:
        return None
    start = int(match.group(1))
    end = int(match.group(2) or start)
    if end < start:
        start, end = end, start
    return {"start": start, "end": end}


def parse_delins(c_dot: str):
    """c.1420_1421delinsGG deletes that span and writes the new bases in its place."""
    match = _DELINS.search(str(c_dot or ""))
    if not match:
        return None
    start = int(match.group(1))
    end = int(match.group(2) or start)
    if end < start:
        start, end = end, start
    return {"start": start, "end": end, "alt": match.group(3).upper()}


def frameshift_stop_aa(hgvs_p: str) -> Optional[int]:
    match = _FS.search(str(hgvs_p or ""))
    if not match:
        return None
    onset = int(match.group(1))
    extra = int(match.group(2))
    if onset <= 0 or extra <= 0:
        return None
    return onset + extra - 1


def cdot_ref_key(hgvs_c: str):
    """``(index key, ref base)`` for a substitution.

    ``c.710C>G`` is ``("710", "C")``. ``c.26-1G>T`` is ``("26-1", "G")``.
    The key is the mutated base, not the codon start.
    """
    snv = parse_snv(hgvs_c)
    if not snv:
        return None
    if snv["sign"]:
        key = f"{snv['anchor']}{snv['sign']}{snv['offset']}"
    else:
        key = str(snv["anchor"])
    return key, snv["ref"]


def pin_at_cds(hgvs_c: str) -> Optional[int]:
    """CDS index of the mutated base. ``c.710C>G`` pins at 710, not 709."""
    snv = parse_snv(hgvs_c)
    if snv and not snv["sign"] and snv["anchor"] > 0:
        return snv["anchor"]
    indel = _INDEL.search(str(hgvs_c or ""))
    if indel:
        return int(indel.group(1))
    return None


def _coding_window(cds_len: int, pos: int):
    """Codon-aligned CDS window centered on the changed base.

    ``c.710`` is ``c.673–746``: 37 bp upstream and 36 bp downstream, with the
    start pulled back to a codon boundary.
    """
    start = max(1, int(pos) - 37)
    end = min(int(cds_len), int(pos) + 36)
    if (start - 1) % 3:
        start -= (start - 1) % 3
    start = max(1, start)
    return start, max(start, end)


def allele_rejected_for_curated_frame(entry, curated_c, curated_p, synonym_c_dots=None) -> bool:
    """True when this neighbor is a wrong-ref or cross-isoform collision.

    A c. index that matches the curated allele or a known synonym is kept
    only when the reference base matches. A missense at the same protein
    index with a different reference amino acid is dropped.
    """
    expected = {}
    for text in [curated_c, *(synonym_c_dots or [])]:
        parsed = cdot_ref_key(text)
        if parsed:
            expected[parsed[0]] = parsed[1]
    neighbor = cdot_ref_key((entry or {}).get("hgvs_c") or (entry or {}).get("display_hgvs_c") or "")
    if neighbor and neighbor[0] in expected and neighbor[1] != expected[neighbor[0]]:
        return True
    curated_aa = _parse_missense_substitution_hgvs_p(curated_p)
    other_aa = _parse_missense_substitution_hgvs_p(
        (entry or {}).get("hgvs_p") or (entry or {}).get("amino") or (entry or {}).get("display_hgvs_p") or ""
    )
    if curated_aa and other_aa and curated_aa["pos"] == other_aa["pos"]:
        if curated_aa["ref_1"] != other_aa["ref_1"]:
            return True
    return False


def _exon_at(coding_exons, cds_pos: int):
    for exon in coding_exons or []:
        try:
            if int(exon["start_cds"]) <= cds_pos <= int(exon["end_cds"]):
                return exon
        except (KeyError, TypeError, ValueError):
            continue
    return None


def _gene_strip(coding_exons, variant_cds, stop_aa):
    exons = []
    variant_exon = None
    stop_exon = None
    stop_cds = (int(stop_aa) - 1) * 3 + 1 if isinstance(stop_aa, int) and stop_aa > 0 else None
    for exon in coding_exons or []:
        try:
            rank = int(exon.get("anatomical_rank") or 0)
            start = int(exon["start_cds"])
            end = int(exon["end_cds"])
        except (KeyError, TypeError, ValueError):
            continue
        role = ""
        if isinstance(variant_cds, int) and start <= variant_cds <= end:
            role = "variant"
            variant_exon = rank
        if stop_cds and start <= stop_cds <= end:
            role = "ptc" if role != "variant" else "variant_ptc"
            stop_exon = rank
        exons.append({"rank": rank, "role": role, "len_bp": end - start + 1})
    return {
        "exons": exons,
        "variant_exon": variant_exon,
        "stop_exon": stop_exon,
    }


def _complete_codons(exon_bases):
    """Amino acids whose three coding bases are all in the drawn exon.

    A 1- or 2-base edge (the first bases of a codon that started in the
    previous exon, or a junction window that opens mid-codon) is omitted.
    """
    grouped = {}
    order = []
    for base in exon_bases:
        cds = base.get("cds")
        if not isinstance(cds, int) or cds <= 0 or base.get("kind") == "deleted":
            continue
        codon_index = (cds - 1) // 3
        if codon_index not in grouped:
            grouped[codon_index] = []
            order.append(codon_index)
        grouped[codon_index].append(base)
    acids = []
    for codon_index in order:
        bases = grouped[codon_index]
        positions = [item["cds"] for item in bases]
        if len(bases) != 3 or positions != [codon_index * 3 + 1, codon_index * 3 + 2, codon_index * 3 + 3]:
            continue
        ref_codon = "".join(item.get("ref_nt") or item["nt"] for item in bases)
        alt_codon = "".join(item["nt"] for item in bases)
        ref_aa = _aa_letter(ref_codon)
        alt_aa = _aa_letter(alt_codon)
        changed = any(item.get("changed") for item in bases) and ref_aa != alt_aa
        spanning = False
        if len(bases) == 3:
            # A codon that starts in this exon and finishes after the intron
            # is still one residue (Gly1420 = c.4258|4259-4260).
            first = next(i for i, item in enumerate(exon_bases) if item is bases[0])
            last = next(i for i, item in enumerate(exon_bases) if item is bases[-1])
            spanning = last - first != 2
        acids.append({
            "aa": _aa_name(alt_aa),
            "ref_aa": _aa_name(ref_aa),
            "cds": positions[0],
            "codon": alt_codon,
            "changed": changed,
            "complete": True,
            "junction_spanning": spanning,
        })
    return acids


def _mark_changed(bases, cds_pos, alt):
    for base in bases:
        if base.get("cds") == cds_pos:
            base["ref_nt"] = base["nt"]
            base["nt"] = alt
            base["changed"] = True
    return bases


def _codon_aligned_start(pos, floor):
    start = int(pos)
    if (start - 1) % 3:
        start -= (start - 1) % 3
    return max(int(floor), start)


def _codon_aligned_end(pos, ceiling):
    end = int(pos)
    if end % 3:
        end += 3 - (end % 3)
    return min(int(ceiling), end)


def _exonic_edge_bases(parsed_data, snv, cds, coding_exons):
    """Exon|GT|intron or intron|AG|exon when the SNV is in the first or last 3 nt of an exon."""
    pos = snv["anchor"]
    exon = _exon_at(coding_exons, pos)
    if exon is None:
        return None
    try:
        start_cds = int(exon["start_cds"])
        end_cds = int(exon["end_cds"])
    except (KeyError, TypeError, ValueError):
        return None
    if pos - start_cds <= 2:
        side = "acceptor"
    elif end_cds - pos <= 2:
        side = "donor"
    else:
        return None
    from vc_engine.splice import (
        _junction_align_acceptor_intron_flank,
        _junction_align_donor_intron_flank,
    )
    if side == "donor":
        tail_start = _codon_aligned_start(max(start_cds, end_cds - 14), start_cds)
        bases = _coding_bases(cds, tail_start, end_cds)
        gt, flank = _junction_align_donor_intron_flank(parsed_data, exon, 8)
        dinucleotide = (gt or "GT").upper()
        intron = ((flank or "") or ("n" * 8)).upper()
        for index, nt in enumerate(dinucleotide[:2]):
            bases.append({
                "nt": nt, "ref_nt": nt, "kind": "splice_gt",
                "hgvs": f"c.{end_cds}+{index + 1}", "changed": False,
            })
        for index, nt in enumerate(intron[:8]):
            bases.append({
                "nt": nt, "ref_nt": nt, "kind": "intron",
                "hgvs": f"c.{end_cds}+{index + 3}", "changed": False,
            })
        codon_end = ((end_cds - 1) // 3) * 3 + 3
        next_end = _codon_aligned_end(max(codon_end, end_cds + 12), len(cds))
        if end_cds < len(cds):
            bases.extend(_coding_bases(cds, end_cds + 1, next_end))
    else:
        bases = []
        ag, flank = _junction_align_acceptor_intron_flank(parsed_data, exon, 8)
        dinucleotide = (ag or "AG").upper()
        intron = ((flank or "") or ("n" * 8)).upper()
        for index, nt in enumerate(intron[:8]):
            offset = len(intron[:8]) - index + 2
            bases.append({
                "nt": nt, "ref_nt": nt, "kind": "intron",
                "hgvs": f"c.{start_cds}-{offset}", "changed": False,
            })
        for index, nt in enumerate(dinucleotide[:2]):
            bases.append({
                "nt": nt, "ref_nt": nt, "kind": "splice_ag",
                "hgvs": f"c.{start_cds}-{2 - index}", "changed": False,
            })
        head_end = _codon_aligned_end(max(start_cds + 14, ((start_cds - 1) // 3) * 3 + 3), min(end_cds, len(cds)))
        bases.extend(_coding_bases(cds, start_cds, head_end))
    _mark_changed(bases, pos, snv["alt"])
    return bases


def _coding_bases(cds, start, end, kind="exon"):
    bases = []
    seq = (cds or "").upper()
    for pos in range(start, end + 1):
        if pos < 1 or pos > len(seq):
            continue
        nt = seq[pos - 1]
        bases.append({
            "nt": nt,
            "ref_nt": nt,
            "kind": kind,
            "hgvs": f"c.{pos}",
            "cds": pos,
            "changed": False,
        })
    return bases


def _mrna_locus(parsed_data):
    """Genomic span of the variant's mRNA exon, including a 5′ UTR exon."""
    try:
        rank = int(parsed_data.get("variant_exon") or parsed_data.get("snpeff_exon_rank") or 0)
    except (TypeError, ValueError):
        return None
    if rank <= 0:
        return None
    for row in parsed_data.get("mrna_exons") or []:
        try:
            if int(row.get("rank") or 0) != rank:
                continue
            start = int(row.get("start") or 0)
            end = int(row.get("end") or 0)
        except (TypeError, ValueError):
            continue
        if start <= 0 or end < start:
            continue
        return {
            "chr": row.get("chr") or parsed_data.get("transcript_chrom"),
            "start": start,
            "end": end,
            "anatomical_rank": rank,
        }
    return None


def _edge_bases(seq, anchor, sign):
    """Label an exon edge in c. coordinates. UTR bases have no CDS index."""
    bases = []
    text = (seq or "").upper()
    for index, nt in enumerate(text):
        if sign == "+":
            pos = anchor - (len(text) - 1 - index)
        else:
            pos = anchor + index
        bases.append({
            "nt": nt,
            "ref_nt": nt,
            "kind": "exon",
            "hgvs": f"c.{pos}",
            "cds": pos if pos > 0 else None,
            "changed": False,
        })
    return bases


def _intronic_bases(parsed_data, snv, cds, coding_exons):
    anchor = snv["anchor"]
    offset = snv["offset"]
    sign = snv["sign"]
    utr_exon = None
    if anchor < 1:
        from vc_engine.splice import utr_exon_for_negative_anchor
        hit = utr_exon_for_negative_anchor(parsed_data, anchor, sign)
        if hit:
            try:
                parsed_data["pre_atg_utr_donor_exon"] = int(hit["rank"])
                parsed_data["variant_exon"] = int(hit["rank"])
            except (TypeError, ValueError, KeyError):
                pass
            try:
                start = int(hit.get("start") or 0)
                end = int(hit.get("end") or 0)
            except (TypeError, ValueError):
                start = end = 0
            if start > 0 and end >= start:
                utr_exon = {
                    "chr": hit.get("chr") or parsed_data.get("transcript_chrom"),
                    "start": start,
                    "end": end,
                    "anatomical_rank": hit.get("rank"),
                }
        if utr_exon is None:
            utr_exon = _mrna_locus(parsed_data)
    exon = utr_exon or _exon_at(coding_exons, anchor if anchor > 0 else 1)
    win = max(8, offset)
    intron = ""
    dinucleotide = "AG" if sign == "-" else "GT"
    if exon is not None:
        if sign == "-":
            from vc_engine.splice import _junction_align_acceptor_intron_flank
            ag, flank = _junction_align_acceptor_intron_flank(parsed_data, exon, win)
            if ag:
                dinucleotide = ag.upper()
            if flank:
                intron = flank.upper()
        else:
            from vc_engine.splice import _junction_align_donor_intron_flank
            gt, flank = _junction_align_donor_intron_flank(parsed_data, exon, win)
            if gt:
                dinucleotide = gt.upper()
            if flank:
                intron = flank.upper()
    if len(dinucleotide) < 2:
        dinucleotide = (dinucleotide + "NN")[:2]
    flank_need = max(6, offset - 2)
    if sign == "-" and len(intron) < flank_need:
        intron = ("N" * (flank_need - len(intron))) + intron
    if sign == "+" and len(intron) < flank_need:
        intron = intron + ("N" * (flank_need - len(intron)))

    def _intron_base(nt, hgvs_offset):
        return {
            "nt": nt,
            "ref_nt": nt,
            "kind": "intron",
            "hgvs": f"c.{anchor}{sign}{hgvs_offset}",
            "changed": False,
        }

    bases = []
    if sign == "-":
        # Flank is 5'→3', farthest first, and its last base is c.N−3.
        for index, nt in enumerate(intron):
            bases.append(_intron_base(nt, len(intron) - index + 2))
        for index, nt in enumerate(dinucleotide):
            hgvs_offset = 2 - index
            bases.append({
                "nt": nt,
                "ref_nt": nt,
                "kind": "splice_ag",
                "hgvs": f"c.{anchor}-{hgvs_offset}",
                "changed": False,
            })
        if utr_exon is not None:
            from vc_engine.splice import _junction_align_exon_edge
            head = _junction_align_exon_edge(parsed_data, exon, 21, "acceptor") or ""
            bases.extend(_edge_bases(head, anchor, "-"))
        else:
            exon_end = min(len(cds), anchor + 20) if anchor > 0 else min(len(cds), 21)
            bases.extend(_coding_bases(cds, max(1, anchor), exon_end))
    else:
        if utr_exon is not None:
            from vc_engine.splice import _junction_align_exon_edge
            tail = _junction_align_exon_edge(parsed_data, exon, 21, "donor") or ""
            bases.extend(_edge_bases(tail, anchor, "+"))
        else:
            exon_start = max(1, anchor - 14)
            bases.extend(_coding_bases(cds, exon_start, min(len(cds), max(anchor, exon_start))))
        for index, nt in enumerate(dinucleotide):
            bases.append({
                "nt": nt,
                "ref_nt": nt,
                "kind": "splice_gt",
                "hgvs": f"c.{anchor}+{index + 1}",
                "changed": False,
            })
        for index, nt in enumerate(intron):
            bases.append(_intron_base(nt, index + 3))
    target = f"c.{anchor}{sign}{offset}"
    for base in bases:
        if base.get("hgvs") == target:
            base["ref_nt"] = base["nt"]
            base["nt"] = snv["alt"]
            base["changed"] = True
    return bases


def _junction_span_bases(parsed_data, span, cds, coding_exons, stop_aa):
    """Intron, splice dinucleotide, and exon around a junction-spanning deletion.

    ``c.5260-10_5278del`` deletes the acceptor flank through c.5278. Those
    bases stay on the reference track and become gaps on the alt track.
    """
    acceptor = span["side"] == "acceptor"
    anchor = span["exonic_c_hi"] if not acceptor else span["exon_anchor_c"]
    intronic = int(span["intronic_nt"])
    pad = 12
    win = max(8, intronic + pad - 2)
    exon = _exon_at(coding_exons, anchor if anchor > 0 else 1)
    dinucleotide = "AG" if acceptor else "GT"
    intron = ""
    if exon is not None:
        if acceptor:
            from vc_engine.splice import _junction_align_acceptor_intron_flank
            fetched, flank = _junction_align_acceptor_intron_flank(parsed_data, exon, win)
        else:
            from vc_engine.splice import _junction_align_donor_intron_flank
            fetched, flank = _junction_align_donor_intron_flank(parsed_data, exon, win)
        if fetched:
            dinucleotide = fetched.upper()
        if flank:
            intron = flank.upper()
    if len(dinucleotide) < 2:
        dinucleotide = (dinucleotide + "NN")[:2]
    flank_need = max(6, intronic + pad - 2)
    if acceptor and len(intron) < flank_need:
        intron = ("N" * (flank_need - len(intron))) + intron
    if not acceptor and len(intron) < flank_need:
        intron = intron + ("N" * (flank_need - len(intron)))

    def _intron_base(nt, hgvs_offset):
        return {
            "nt": nt,
            "ref_nt": nt,
            "kind": "intron",
            "hgvs": f"c.{anchor}{'-' if acceptor else '+'}{hgvs_offset}",
            "changed": False,
        }

    stop_cds = stop_aa * 3 if isinstance(stop_aa, int) else 0
    bases = []
    if acceptor:
        for index, nt in enumerate(intron):
            bases.append(_intron_base(nt, len(intron) - index + 2))
        for index, nt in enumerate(dinucleotide):
            bases.append({
                "nt": nt,
                "ref_nt": nt,
                "kind": "splice_ag",
                "hgvs": f"c.{anchor}-{2 - index}",
                "changed": False,
            })
        exon_end = max(span["exonic_c_hi"] + pad, stop_cds or 0)
        exon_end = min(len(cds), max(span["exonic_c_hi"], exon_end))
        bases.extend(_coding_bases(cds, max(1, anchor), exon_end))
    else:
        exon_start = max(1, span["exonic_c_lo"] - pad)
        bases.extend(_coding_bases(cds, exon_start, min(len(cds), span["exonic_c_hi"])))
        for index, nt in enumerate(dinucleotide):
            bases.append({
                "nt": nt,
                "ref_nt": nt,
                "kind": "splice_gt",
                "hgvs": f"c.{anchor}+{index + 1}",
                "changed": False,
            })
        for index, nt in enumerate(intron):
            bases.append(_intron_base(nt, index + 3))

    sign = "-" if acceptor else "+"
    deleted_offsets = set(range(1, intronic + 1))
    for base in bases:
        hgvs = str(base.get("hgvs") or "")
        cds_pos = base.get("cds")
        region = base.get("kind") or "exon"
        intronic_hit = re.fullmatch(rf"c\.{anchor}{re.escape(sign)}(\d+)", hgvs)
        if intronic_hit and int(intronic_hit.group(1)) in deleted_offsets:
            base["region"] = region
            base["kind"] = "deleted"
            base["changed"] = True
        elif isinstance(cds_pos, int) and span["exonic_c_lo"] <= cds_pos <= span["exonic_c_hi"]:
            base["region"] = region
            base["kind"] = "deleted"
            base["changed"] = True
    return bases


def _missense_track(cds, snv):
    start, end = _coding_window(len(cds), snv["anchor"])
    bases = _coding_bases(cds, start, end)
    _mark_changed(bases, snv["anchor"], snv["alt"])
    return _complete_codons(bases)


def _frameshift_track(cds, deletion, stop_aa):
    start = deletion["start"]
    end = deletion["end"]
    seq = list((cds or "").upper())
    if 1 <= start <= len(seq):
        del seq[start - 1: min(end, len(seq))]
    mutant = "".join(seq)
    stop_cds = stop_aa * 3 if isinstance(stop_aa, int) else start + 30
    window_start = max(1, ((start - 1) // 3) * 3 + 1 - 6)
    window_end = max(end, stop_cds)
    window_end = min(window_end, len(cds))
    bases = _coding_bases(cds, window_start, window_end)
    for base in bases:
        if start <= base["cds"] <= end:
            base["kind"] = "deleted"
            base["changed"] = True
    acids = _complete_codons(bases)
    # The frameshift peptide is the mutant reading frame through the HGVS PTC.
    frame_start = ((start - 1) // 3) * 3
    peptide_letters = []
    if isinstance(stop_aa, int):
        for aa_index in range(frame_start // 3, stop_aa):
            codon = mutant[aa_index * 3: aa_index * 3 + 3]
            if len(codon) < 3:
                break
            letter = _aa_letter(codon)
            if aa_index + 1 == stop_aa:
                letter = "*"
            peptide_letters.append(_aa_name(letter))
            if letter == "*":
                break
        if not peptide_letters or peptide_letters[-1] != "Ter":
            peptide_letters.append("Ter")
    changed_from = ((start - 1) // 3) + 1
    peptide = []
    for offset, name in enumerate(peptide_letters):
        aa_pos = (frame_start // 3) + offset + 1
        peptide.append({
            "aa": name,
            "cds": (aa_pos - 1) * 3 + 1,
            "changed": aa_pos >= changed_from,
            "complete": True,
            "stop": name == "Ter",
        })
    return bases, peptide, "".join(peptide_letters)


def _is_plp(entry) -> bool:
    sig = str((entry or {}).get("significance") or (entry or {}).get("tag") or "")
    if not sig:
        return True
    if _BENIGN.search(sig) and not _PLP.search(sig):
        return False
    return bool(_PLP.search(sig)) or sig.upper().startswith("DM")


def _shown_c(entry) -> str:
    return str((entry or {}).get("display_hgvs_c") or (entry or {}).get("hgvs_c") or "").strip()


def _shown_p(entry) -> str:
    return str(
        (entry or {}).get("display_hgvs_p")
        or (entry or {}).get("hgvs_p")
        or (entry or {}).get("amino")
        or ""
    ).strip()


def _allele_kinds(entry, curated_c, curated_p):
    """Badges for one neighbor. A same-base different residue is nt and PM5."""
    kinds = []
    curated = _parse_missense_substitution_hgvs_p(curated_p)
    other = _parse_missense_substitution_hgvs_p(_shown_p(entry))
    same_residue = False
    same_aa = False
    if curated and other and curated["pos"] == other["pos"] and curated["ref_1"] == other["ref_1"]:
        same_aa = curated["alt_1"] == other["alt_1"]
        same_residue = not same_aa
    curated_snv = parse_snv(curated_c)
    other_snv = parse_snv(_shown_c(entry))
    if (
        curated_snv and other_snv
        and not curated_snv["sign"] and not other_snv["sign"]
        and curated_snv["anchor"] == other_snv["anchor"]
    ):
        kinds.append("same_nt")
    if same_aa:
        kinds.append("same_aa")
    elif same_residue:
        kinds.append("same_residue")
    if not kinds:
        kinds.append("nearby")
    return kinds


def _source_name(entry, default):
    named = str((entry or {}).get("source") or "").strip()
    if named:
        return named
    if (entry or {}).get("vid"):
        return "ClinVar"
    if (entry or {}).get("tag") or default == "HGMD":
        return "HGMD"
    return default or "ClinVar"


def build_plp_markers(parsed_data, synonym_c_dots=None):
    curated_c = parsed_data.get("c_dot") or ""
    curated_p = parsed_data.get("hgvs_p") or ""
    buckets = (
        ("hgmd_nucleotide_alternates", "same_nt", "HGMD"),
        ("hgmd_amino_acid_alternates", "same_aa", "HGMD"),
        ("alternate_alleles", "same_nt", "ClinVar"),
        ("same_protein_position_alleles", "same_residue", "ClinVar"),
        ("pm5_local_alleles", "same_residue", "ClinVar"),
        ("identical_pathogenic_alleles", "same_aa", "ClinVar"),
        ("regional_hotspot", "nearby", "ClinVar"),
    )
    lumped = {}
    order = []
    for key, kind, source in buckets:
        for entry in parsed_data.get(key) or []:
            if not isinstance(entry, dict):
                continue
            if allele_rejected_for_curated_frame(entry, curated_c, curated_p, synonym_c_dots):
                continue
            if not _is_plp(entry):
                continue
            c_text = _shown_c(entry)
            protein = _shown_p(entry)
            if not c_text:
                continue
            # A same-base indel with no protein HGVS is not a map chip.
            # Substitutions and regional protein alleles are.
            if not protein and parse_snv(c_text) is None:
                continue
            pin = pin_at_cds(c_text)
            lump_key = c_text.lower()
            if lump_key not in lumped:
                lumped[lump_key] = {
                    "c": c_text,
                    "pin_at_cds": pin,
                    "kinds": [],
                    "sources": [],
                    "vids": [],
                    "significances": [],
                    "protein": protein,
                }
                order.append(lump_key)
            row = lumped[lump_key]
            row["hgvs_c"] = c_text
            if protein:
                row["protein"] = protein
            row["hgvs_p"] = row["protein"]
            if pin:
                row["cds_pos"] = pin
                row["aa_pos"] = (pin - 1) // 3 + 1
                row["pin_at_cds"] = pin
            for resolved in _allele_kinds(entry, curated_c, curated_p):
                if resolved not in row["kinds"]:
                    row["kinds"].append(resolved)
            src = _source_name(entry, source)
            if src not in row["sources"]:
                row["sources"].append(src)
            vid = str(entry.get("vid") or "").strip()
            if vid and vid not in row["vids"]:
                row["vids"].append(vid)
            _remember_significance(row, entry)
    markers = []
    for key in order:
        row = lumped[key]
        if any(item != "nearby" for item in row["kinds"]):
            row["kinds"] = [item for item in row["kinds"] if item != "nearby"]
        # nt before PM5, matching the chip the sequence map draws.
        row["kinds"] = sorted(row["kinds"], key=lambda item: {"same_nt": 0, "same_aa": 1, "same_residue": 2, "nearby": 3}.get(item, 9))
        markers.append(row)
    markers.sort(key=lambda row: (
        0 if any(item != "nearby" for item in row["kinds"]) else 1,
        row.get("pin_at_cds") or 10 ** 9,
        row.get("c") or "",
    ))
    return markers


def _remember_significance(row, entry):
    found = row.setdefault("significances", [])
    sig = str((entry or {}).get("significance") or "").strip()
    tag = str((entry or {}).get("tag") or "").strip()
    if sig and sig not in found:
        found.append(sig)
    if tag:
        if tag.upper() == "DM" and "Pathogenic" not in found:
            found.insert(0, "Pathogenic")
        label = f"HGMD {tag}"
        if label not in found:
            found.append(label)


_AA3 = {
    "A": "Ala", "R": "Arg", "N": "Asn", "D": "Asp", "C": "Cys",
    "E": "Glu", "Q": "Gln", "G": "Gly", "H": "His", "I": "Ile",
    "L": "Leu", "K": "Lys", "M": "Met", "F": "Phe", "P": "Pro",
    "S": "Ser", "T": "Thr", "W": "Trp", "Y": "Tyr", "V": "Val",
    "Ter": "Ter", "*": "Ter",
}


def _aa_pos(cds: int) -> int:
    return (int(cds) - 1) // 3 + 1


def _window_base(base, alt: bool):
    cds = base.get("cds") if isinstance(base.get("cds"), int) and base["cds"] > 0 else None
    kind = base.get("kind") or "exon"
    nt = (base.get("nt") if alt else (base.get("ref_nt") or base.get("nt"))) or ""
    if alt and base.get("exon_deleted"):
        kind = "exon_deleted"
    elif alt and base.get("changed"):
        if kind == "deleted":
            kind, nt = "gap", "·"
        else:
            kind = "variant"
    elif kind == "deleted":
        kind = base.get("region") or "exon"
    drawn = {"nt": nt, "kind": kind, "hgvs": base.get("hgvs") or ""}
    if kind == "deleted" or (not alt and base.get("kind") == "deleted"):
        drawn["deleted"] = True
    if cds:
        drawn["cds_pos"] = cds
        drawn["aa_pos"] = _aa_pos(cds)
        drawn["codon_role"] = (cds - 1) % 3
    return drawn


def _window_acid(letter, cds, changed, stop, codon, fs_peptide=False, junction_spanning=False):
    shown = "Ter" if stop or letter in ("Ter", "*") else (letter or "X")
    acid = {
        "aa1": "*" if shown == "Ter" else shown,
        "aa3": _AA3.get(shown, shown),
        "aa_pos": _aa_pos(cds),
        "cds_start": cds,
        "changed": bool(changed),
        "is_stop": shown == "Ter",
        "codon": codon or "",
        "fs_peptide": bool(fs_peptide),
    }
    if junction_spanning:
        acid["junction_spanning"] = True
        acid["codon"] = f"{codon} · junction-spanning".strip(" ·")
    return acid


def _reference_acids(bases):
    grouped = {}
    order = []
    for base in bases:
        cds = base.get("cds")
        if not isinstance(cds, int) or cds <= 0:
            continue
        codon_index = (cds - 1) // 3
        if codon_index not in grouped:
            grouped[codon_index] = []
            order.append(codon_index)
        grouped[codon_index].append(base)
    acids = []
    for codon_index in order:
        codon_bases = grouped[codon_index]
        positions = [item["cds"] for item in codon_bases]
        expected = [codon_index * 3 + 1, codon_index * 3 + 2, codon_index * 3 + 3]
        if len(codon_bases) != 3 or positions != expected:
            continue
        codon = "".join((item.get("ref_nt") or item.get("nt") or "N") for item in codon_bases)
        letter = _aa_name(_aa_letter(codon))
        acids.append(_window_acid(letter, positions[0], False, letter == "Ter", codon))
    return acids


def _ruler(bases):
    ticks = []
    previous_exon = False
    for index, base in enumerate(bases):
        hgvs = str(base.get("hgvs") or "")
        intron = re.fullmatch(r"c\.(-?\d+)([+-])(\d+)", hgvs)
        if intron and int(intron.group(3)) % 10 == 0:
            ticks.append({
                "index": index,
                "label": f"{intron.group(1)}{intron.group(2)}{intron.group(3)}",
            })
            previous_exon = False
            continue
        coding = re.fullmatch(r"c\.(-?\d+)", hgvs)
        if coding and base.get("kind") == "exon":
            pos = int(coding.group(1))
            if not previous_exon or (pos > 0 and pos % 10 in (0, 5)):
                ticks.append({"index": index, "label": str(pos)})
            previous_exon = True
        else:
            previous_exon = False
    return ticks


def _junction_deletion_note(c_dot, span):
    side = "acceptor (AG)" if span.get("side") == "acceptor" else "donor (GT)"
    extension = ""
    if span.get("extends_protein"):
        extension = (
            " The new frame reads through the native stop into the 3′ UTR, so the protein is longer. "
        )
    return (
        f"{c_dot} removes {span['intronic_nt']} intronic bp and {span['exonic_nt']} exonic bp "
        f"at the {side}.{extension}"
        "Reference letters are the bases removed. Gaps on the alt track are the deletion. "
        "Alt amino acids are the product of what remains."
    )


def _utr3_tail(parsed_data, cds):
    """3′ UTR already on the payload, or the cDNA tail after the CDS. No network call."""
    utr = re.sub(r"[^ACGT]", "", str(parsed_data.get("utr3_seq") or "").upper())
    if utr:
        return utr
    cdna = re.sub(r"[^ACGT]", "", str(parsed_data.get("cdna_seq") or "").upper())
    clean = re.sub(r"[^ACGT]", "", str(cds or "").upper())
    if cdna and clean:
        at = cdna.find(clean)
        if at >= 0:
            return cdna[at + len(clean):]
    return ""


def _append_readthrough_utr(bases, cds, span, utr):
    """Add the 3′ UTR bases the frameshift needs to reach its stop.

    A near-end frameshift can run past the native stop. Those bases belong on
    the map; a Ter painted at the last CDS codon is the end of the sequence,
    not the new stop.
    """
    if not utr or not span:
        return False
    start = int(span["exonic_c_lo"])
    end = int(span["exonic_c_hi"])
    clean = re.sub(r"[^ACGT]", "", str(cds or "").upper())
    if start < 1 or end > len(clean):
        return False
    mutant = clean[: start - 1] + clean[end:]
    seq = mutant + utr
    stop_at = None
    for index in range(0, len(seq) - 2, 3):
        if _aa_letter(seq[index:index + 3]) == "*":
            stop_at = index + 3
            break
    if stop_at is None or stop_at <= len(mutant):
        return False
    piece = utr[: stop_at - len(mutant)]
    for offset, nt in enumerate(piece, start=1):
        bases.append({
            "nt": nt,
            "ref_nt": nt,
            "kind": "utr",
            "hgvs": f"c.*{offset}",
            "changed": False,
        })
    span["extends_protein"] = True
    return True


def _frame_runs_past_cds(cds, span) -> bool:
    """True when the joined CDS has no stop, so translation continues into the 3′ UTR."""
    clean = re.sub(r"[^ACGT]", "", str(cds or "").upper())
    try:
        start = int(span["exonic_c_lo"])
        end = int(span["exonic_c_hi"])
    except (KeyError, TypeError, ValueError):
        return False
    if start < 1 or end > len(clean):
        return False
    mutant = clean[: start - 1] + clean[end:]
    for index in range(0, len(mutant) - 2, 3):
        if _aa_letter(mutant[index:index + 3]) == "*":
            return False
    return True


def _paint_alt_product(alt_bases, deletion_start):
    """Read the alt track in the frame that remains after the deletion.

    Gaps are the removed bases. Every kept coding or 3′ UTR base continues
    one reading frame from c.1, so the amino acids sit on the product.
    """
    kept_before = max(0, int(deletion_start) - 1)
    coding = []
    for base in alt_bases:
        kind = base.get("kind")
        if kind in ("gap", "intron", "splice_ag", "splice_gt"):
            continue
        if kind == "utr" or isinstance(base.get("cds_pos"), int):
            coding.append(base)
    after = False
    mutant_index = kept_before
    groups = {}
    order = []
    for base in coding:
        cds_pos = base.get("cds_pos")
        if not after and isinstance(cds_pos, int) and cds_pos < deletion_start:
            mutant_index = cds_pos - 1
        elif not after:
            mutant_index = kept_before
            after = True
        else:
            after = True
        aa_index = mutant_index // 3
        base["aa_pos"] = aa_index + 1
        base["codon_role"] = mutant_index % 3
        if aa_index not in groups:
            groups[aa_index] = []
            order.append(aa_index)
        groups[aa_index].append(base)
        mutant_index += 1
    acids = []
    onset = _aa_pos(deletion_start)
    for aa_index in order:
        codon_bases = groups[aa_index]
        if len(codon_bases) != 3 or [base.get("codon_role") for base in codon_bases] != [0, 1, 2]:
            continue
        codon = "".join(base.get("nt") or "N" for base in codon_bases)
        letter = _aa_letter(codon)
        aa_pos = aa_index + 1
        first = codon_bases[0]
        cds_start = first.get("cds_pos") if isinstance(first.get("cds_pos"), int) else (aa_pos - 1) * 3 + 1
        acids.append(_window_acid(
            letter,
            cds_start,
            aa_pos >= onset,
            letter == "*",
            codon,
        ))
        acids[-1]["aa_pos"] = aa_pos
        if letter == "*":
            break
    return acids


def _mark_cryptic_exon_tip(bases, parsed_data):
    """Hatch the exon tip a cryptic acceptor/donor gain excises."""
    if not parsed_data.get("splice_viz_exon_internal_cryptic"):
        return []
    gain = parsed_data.get("cryptic_gain_outcome") or {}
    try:
        deleted = int(gain.get("deleted_nt") or 0)
        new_site = int(gain.get("new_site_cdna") or 0)
    except (TypeError, ValueError):
        return []
    if deleted <= 0 or new_site <= 0:
        return []
    donor = "donor" in str(gain.get("cryptic_type") or "").lower()
    if donor:
        lo, hi = new_site + 1, new_site + deleted
    else:
        lo, hi = new_site - deleted, new_site - 1
    start_i = None
    end_i = None
    for index, base in enumerate(bases):
        cds = base.get("cds")
        if isinstance(cds, int) and lo <= cds <= hi:
            base["exon_deleted"] = True
            if start_i is None:
                start_i = index
            end_i = index + 1
    if start_i is None:
        return []
    return [{
        "start": start_i,
        "end": end_i,
        "kind": "exon_skip",
        "label": f"{hi - lo + 1} nt excised",
    }]


def _window_note(kind, bases, c_dot):
    changed = next((base for base in bases if base.get("changed")), None)
    if kind == "exonic_edge_snv":
        donor = any(base.get("kind") == "splice_gt" for base in bases)
        site = (
            "within the last three coding bases before the donor GT"
            if donor
            else "within the first three coding bases after the acceptor AG"
        )
        changed = next((base for base in bases if base.get("changed")), None)
        where = ""
        if changed:
            where = f"{changed.get('hgvs')} {changed.get('ref_nt') or ''}>{changed.get('nt') or ''}"
        return (
            f"The changed base{(' ' + where) if where else ''} is {site}. "
            "The splice dinucleotide itself is unchanged. "
            "Grey = intron · gold = canonical splice dinucleotide · blue = exon. "
            "A codon that starts in this exon and finishes in the next is kept and marked when the residue changes."
        )
    if kind == "intronic_snv":
        acceptor = any(base.get("kind") == "splice_ag" for base in bases)
        site = "acceptor (AG)" if acceptor else "donor (GT)"
        if changed:
            where = f"{changed.get('hgvs')}({changed.get('ref_nt') or ''}>{changed.get('nt') or ''})"
        else:
            where = c_dot
        return (
            f"intronic splice-proximal SNV at {where} on the {site}. "
            "Grey = intron · gold = canonical splice dinucleotide · blue = exon. "
            "Junction map shows splice products."
        )
    if kind == "inframe_delins":
        return (
            f"{c_dot} replaces the same number of bases it removes, so the reading frame stays. "
            "Only the codon those bases sit in is rewritten; later residues stay the same."
        )
    if kind == "frameshift":
        return "the window runs through the premature stop. Deleted bases are gaps on the alt track, and the alt peptide runs to Ter."
    return "only a residue whose amino acid changes is marked. A synonymous codon stays unmarked."


def _window_subtitle(kind, bases, c_dot):
    changed = next((base for base in bases if base.get("changed")), None)
    locus = str((changed or {}).get("hgvs") or c_dot or "")
    if locus and not locus.startswith("c."):
        locus = "c." + locus
    if kind in ("intronic_snv", "exonic_edge_snv"):
        acceptor = any(base.get("kind") == "splice_ag" for base in bases)
        if acceptor:
            return f"DNA junction · intron | AG | exon · {locus}"
        return f"DNA junction · exon | GT | intron · {locus}"
    if kind == "frameshift":
        return f"frameshift · {locus} · mRNA/cDNA sense"
    return f"coding sequence · {locus} · mRNA/cDNA sense"


def _enrich_gene_strip(strip, parsed_data, c_dot, stop_aa):
    exons = list(strip.get("exons") or [])
    mrna = parsed_data.get("mrna_exons") or []
    if len(mrna) > len(exons):
        exons = []
        for row in mrna:
            try:
                rank = int(row.get("rank") or 0)
            except (TypeError, ValueError):
                continue
            if rank <= 0:
                continue
            try:
                length = int(row.get("len_bp") or 0)
            except (TypeError, ValueError):
                length = 0
            exons.append({"rank": rank, "role": "", "len_bp": length or 40})
        strip = dict(strip)
        strip["exons"] = exons
    if not strip.get("variant_exon"):
        try:
            rank = int(
                parsed_data.get("pre_atg_utr_donor_exon")
                or parsed_data.get("variant_exon")
                or parsed_data.get("snpeff_exon_rank")
                or 0
            )
        except (TypeError, ValueError):
            rank = 0
        if rank > 0:
            strip = dict(strip)
            strip["variant_exon"] = rank
    try:
        marked = int(strip.get("variant_exon") or 0)
    except (TypeError, ValueError):
        marked = 0
    if marked > 0:
        exons = []
        for exon in strip.get("exons") or []:
            row = dict(exon)
            try:
                if int(row.get("rank") or 0) == marked and not row.get("role"):
                    row["role"] = "variant"
            except (TypeError, ValueError):
                pass
            exons.append(row)
        strip = dict(strip)
        strip["exons"] = exons
    gene = str(parsed_data.get("gene_symbol") or parsed_data.get("gene") or "").strip()
    strip = dict(strip)
    strip["gene"] = gene
    strip["c_dot"] = c_dot
    if isinstance(stop_aa, int) and stop_aa > 0:
        strip["new_stop_aa"] = stop_aa
    return strip


def _attach_window_payload(out, parsed_data, c_dot, hgvs_p, stop_aa):
    """Fields the sequence-map window reads: paired DNA tracks, AA tracks, ruler."""
    bases = out.get("bases") or []
    kind = out.get("kind") or ""
    span = out.pop("junction_span", None)
    junction = bool(span) or kind in ("intronic_snv", "exonic_edge_snv")
    gene = str(parsed_data.get("gene_symbol") or parsed_data.get("gene") or "").strip()
    out["allele_kind"] = kind
    out["layout"] = "intron_exon_junction" if junction else "coding"
    out["title"] = " ".join(part for part in (gene, c_dot) if part) or "Sequence map"
    if span:
        dinuc = "AG" if span.get("side") == "acceptor" else "GT"
        if span.get("side") == "acceptor":
            out["subtitle"] = f"DNA junction · intron | {dinuc} | exon · {c_dot}"
        else:
            out["subtitle"] = f"DNA junction · exon | {dinuc} | intron · {c_dot}"
        out["note"] = _junction_deletion_note(c_dot, span)
    elif kind in ("missense", "inframe_delins"):
        positions = [base["cds"] for base in bases if isinstance(base.get("cds"), int)]
        protein = str(hgvs_p or "").strip()
        window = ""
        if positions:
            window = f"CDS window c.{min(positions)}–{max(positions)} · codon-aligned · mRNA/cDNA sense"
        out["subtitle"] = " · ".join(part for part in (protein, window) if part)
        out["note"] = "" if kind == "missense" else _window_note(kind, bases, c_dot)
    else:
        out["subtitle"] = _window_subtitle(kind, bases, c_dot)
        out["note"] = _window_note(kind, bases, c_dot)
        edge_note = str(parsed_data.get("exonic_edge_splice_note") or "").strip()
        if kind == "exonic_edge_snv" and edge_note and edge_note not in out["note"]:
            out["note"] = f"{out['note']} {edge_note}"
    out["hgvs_p"] = hgvs_p
    out["launcher_hint"] = (
        "Intron + splice site + exon around the allele (opens in its own window)."
        if junction
        else "CDS bases + amino acids — opens in its own window."
    )
    out["gene_strip"] = _enrich_gene_strip(out.get("gene_strip") or {}, parsed_data, c_dot, stop_aa)
    out["ref_bases"] = [_window_base(base, False) for base in bases]
    out["alt_bases"] = [_window_base(base, True) for base in bases]
    out["ruler"] = _ruler(bases)
    if kind == "frameshift" and span:
        out["ref_aa"] = _reference_acids(bases)
        out["alt_aa"] = _paint_alt_product(out["alt_bases"], span["exonic_c_lo"])
    elif kind == "frameshift":
        ref_aa = _reference_acids(bases)
        changed_from = min(
            (_aa_pos(item["cds"]) for item in out.get("aa") or [] if item.get("changed") and item.get("cds")),
            default=None,
        )
        prefix = [acid for acid in ref_aa if changed_from is None or acid["aa_pos"] < changed_from]
        peptide = []
        for item in out.get("aa") or []:
            if not item.get("cds"):
                continue
            peptide.append(_window_acid(
                item.get("aa"),
                item["cds"],
                True,
                bool(item.get("stop")),
                item.get("codon"),
                fs_peptide=True,
            ))
        out["ref_aa"] = ref_aa
        out["alt_aa"] = prefix + peptide
    else:
        ref_aa = []
        alt_aa = []
        for item in out.get("aa") or []:
            if not item.get("cds"):
                continue
            ref_letter = item.get("ref_aa") or item.get("aa")
            alt_letter = item.get("aa")
            ref_aa.append(_window_acid(
                ref_letter, item["cds"], False, ref_letter in ("Ter", "*"), item.get("codon"),
                junction_spanning=bool(item.get("junction_spanning")),
            ))
            alt_aa.append(_window_acid(
                alt_letter,
                item["cds"],
                bool(item.get("changed")),
                bool(item.get("stop")) or alt_letter in ("Ter", "*"),
                item.get("codon"),
                junction_spanning=bool(item.get("junction_spanning")),
            ))
        out["ref_aa"] = ref_aa
        out["alt_aa"] = alt_aa
        spanning = [item for item in out.get("aa") or [] if item.get("junction_spanning")]
        if spanning and kind == "exonic_edge_snv":
            named = ", ".join(
                f"{_AA3.get(item.get('ref_aa') or item.get('aa'), item.get('aa'))}{_aa_pos(item['cds'])}"
                for item in spanning if item.get("cds")
            )
            out["note"] = (out.get("note") or "") + f" Junction-spanning codon: {named}."


def build_sequence_map_viz(parsed_data, synonym_c_dots=None):
    c_dot = str(parsed_data.get("c_dot") or "")
    hgvs_p = str(parsed_data.get("hgvs_p") or "")
    cds = str(parsed_data.get("cds_seq") or "").upper()
    coding_exons = parsed_data.get("coding_exons") or []
    out = {
        "eligible": False,
        "reason": "",
        "bases": [],
        "aa": [],
        "fs_peptide": "",
        "gene_strip": _gene_strip(coding_exons, None, None),
        "plp_markers": [],
    }
    if not cds:
        out["reason"] = "CDS sequence unavailable."
        out["plp_markers"] = build_plp_markers(parsed_data, synonym_c_dots)
        return out

    snv = parse_snv(c_dot)
    deletion = parse_del(c_dot)
    delins = parse_delins(c_dot)
    same_length_delins = bool(
        delins and (delins["end"] - delins["start"] + 1) == len(delins["alt"])
    )
    stop_aa = frameshift_stop_aa(hgvs_p)
    is_simple_snv = bool(snv) and not deletion and "del" not in c_dot.lower() and "dup" not in c_dot.lower() and "ins" not in c_dot.lower()

    if snv and snv["sign"]:
        bases = _intronic_bases(parsed_data, snv, cds, coding_exons)
        exon_bases = [base for base in bases if isinstance(base.get("cds"), int)]
        out.update({
            "eligible": True,
            "kind": "intronic_snv",
            "bases": bases,
            "aa": _complete_codons(exon_bases),
            "gene_strip": _gene_strip(coding_exons, snv["anchor"], None),
        })
    elif is_simple_snv and snv["anchor"] > 0:
        edge_bases = _exonic_edge_bases(parsed_data, snv, cds, coding_exons)
        if edge_bases:
            tip_spans = _mark_cryptic_exon_tip(edge_bases, parsed_data)
            out.update({
                "eligible": True,
                "kind": "exonic_edge_snv",
                "bases": edge_bases,
                "aa": _complete_codons(edge_bases),
                "gene_strip": _gene_strip(coding_exons, snv["anchor"], None),
            })
            if tip_spans:
                out["alt_spans"] = tip_spans
                out["cryptic_splice_product"] = True
        else:
            # A substitution keeps the reading frame. Only the edited residue is
            # marked, and a synonymous codon is not marked at all.
            window_start, window_end = _coding_window(len(cds), snv["anchor"])
            out.update({
                "eligible": True,
                "kind": "missense",
                "bases": _coding_bases(cds, window_start, window_end),
                "aa": _missense_track(cds, snv),
                "gene_strip": _gene_strip(coding_exons, snv["anchor"], None),
            })
            _mark_changed(out["bases"], snv["anchor"], snv["alt"])
    elif same_length_delins:
        # Two bases out and two bases in. The frame does not move; paint GG
        # on c.1420–1421 so codon 474 reads Gly instead of a deletion gap.
        window_start, window_end = _coding_window(len(cds), delins["start"])
        bases = _coding_bases(cds, window_start, window_end)
        for offset, nt in enumerate(delins["alt"]):
            _mark_changed(bases, delins["start"] + offset, nt)
        out.update({
            "eligible": True,
            "kind": "inframe_delins",
            "bases": bases,
            "aa": _complete_codons(bases),
            "gene_strip": _gene_strip(coding_exons, delins["start"], None),
        })
    elif deletion or delins:
        interval = deletion or {"start": delins["start"], "end": delins["end"]}
        bases, peptide, peptide_text = _frameshift_track(cds, interval, stop_aa)
        out.update({
            "eligible": True,
            "kind": "frameshift" if stop_aa else "deletion",
            "bases": bases,
            "aa": peptide if stop_aa else _complete_codons(bases),
            "fs_peptide": peptide_text,
            "gene_strip": _gene_strip(coding_exons, interval["start"], stop_aa),
        })
    else:
        from vc_engine.junction_del import parse_junction_spanning_deletion
        span = parse_junction_spanning_deletion(c_dot)
        if span:
            bases = _junction_span_bases(parsed_data, span, cds, coding_exons, stop_aa)
            if not _append_readthrough_utr(bases, cds, span, _utr3_tail(parsed_data, cds)):
                if _frame_runs_past_cds(cds, span):
                    span["extends_protein"] = True
            coding_del = {"start": span["exonic_c_lo"], "end": span["exonic_c_hi"]}
            _, peptide, peptide_text = _frameshift_track(cds, coding_del, stop_aa)
            out.update({
                "eligible": True,
                "kind": "frameshift" if stop_aa or span.get("oof") else "deletion",
                "bases": bases,
                "aa": peptide if stop_aa else _complete_codons(
                    [base for base in bases if base.get("kind") != "deleted"]
                ),
                "fs_peptide": peptide_text,
                "gene_strip": _gene_strip(coding_exons, span["exon_anchor_c"], stop_aa),
                "junction_span": span,
            })
    if not out["eligible"] and not out["reason"]:
        out["reason"] = "No coding or splice-proximal allele to draw."

    out["plp_markers"] = build_plp_markers(parsed_data, synonym_c_dots)
    if out["eligible"]:
        out["reason"] = ""
        _attach_window_payload(
            out, parsed_data, c_dot, hgvs_p, stop_aa if out.get("kind") == "frameshift" else None,
        )
    return out
