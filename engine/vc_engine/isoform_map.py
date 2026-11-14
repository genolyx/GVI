"""RefSeq isoform numbering for one genomic allele.

``cds_delta`` / ``aa_delta`` are alternate-minus-curated. They label a neighbor
under the other transcript. They are not a second residue to search as if it
were the curated amino acid.
"""
from __future__ import annotations

import re
from typing import Any, Mapping, Optional

from vc_engine.hgvs import (
    _parse_c_dot_allele,
    _parse_missense_substitution_hgvs_p,
    _protein_position_from_hgvs_label,
)


def transcript_base(transcript: str) -> str:
    tx = str(transcript or "").strip().replace(" ", "")
    if "." in tx:
        tx = tx.split(".", 1)[0]
    return tx.upper()


def coding_anchor(cdot: str) -> Optional[int]:
    """Plain coding c. position, or None for intronic / unparsed tails."""
    parsed = _parse_c_dot_allele(cdot)
    if not parsed or not isinstance(parsed[0], int):
        return None
    return parsed[0]


def _coding_snv(cdot: str):
    """``(ref, alt)`` for an exonic substitution such as c.4049C>T. None otherwise."""
    parsed = _parse_c_dot_allele(cdot)
    if not parsed or not isinstance(parsed[0], int) or parsed[0] < 1:
        return None
    match = re.fullmatch(r"([ACGT])>([ACGT])", str(parsed[1] or ""), re.I)
    if not match:
        return None
    return match.group(1).upper(), match.group(2).upper()


def _synonym_is_same_genomic_snv(curated_c, curated_p, synonym_c, synonym_p="") -> bool:
    """True when a synonym c. is this allele under other numbering.

    Both coding SNVs must share the reference and alternate bases. When both
    protein strings parse, the reference amino acid must match too. A deletion,
    duplication, or insertion passes only when neither side is a coding SNV.
    """
    user = _coding_snv(curated_c)
    other = _coding_snv(synonym_c)
    if user or other:
        if user != other:
            return False
    user_aa = _parse_missense_substitution_hgvs_p(curated_p)
    other_aa = _parse_missense_substitution_hgvs_p(synonym_p)
    if user_aa and other_aa and user_aa["ref_1"] != other_aa["ref_1"]:
        return False
    return True


def _synonym_c_dots_for_allelic_search(synonyms, curated_c, curated_p) -> list:
    """Trusted synonym c. tails. The curated c. itself is not an extra anchor."""
    curated = _parse_c_dot_allele(curated_c)
    found = []
    for pair in synonyms or []:
        if not isinstance(pair, dict):
            continue
        alt_c = str(pair.get("hgvs_c") or "").strip()
        if not alt_c:
            continue
        if not _synonym_is_same_genomic_snv(
            curated_c, curated_p, alt_c, pair.get("hgvs_p") or "",
        ):
            continue
        if curated and _parse_c_dot_allele(alt_c) == curated:
            continue
        if alt_c not in found:
            found.append(alt_c)
    return found


def _synonym_aa_positions_for_allelic_search(synonyms, curated_c, curated_p, maps=None) -> list:
    """Curated residue plus positions reached only through trusted synonyms."""
    found = []

    def add(pos) -> None:
        if isinstance(pos, int) and pos > 0 and pos not in found:
            found.append(pos)

    curated_aa = protein_anchor(curated_p)
    add(curated_aa)
    for pair in synonyms or []:
        if not isinstance(pair, dict):
            continue
        if not _synonym_is_same_genomic_snv(
            curated_c, curated_p, pair.get("hgvs_c") or "", pair.get("hgvs_p") or "",
        ):
            continue
        add(protein_anchor(pair.get("hgvs_p") or ""))
    for item in maps or []:
        if not isinstance(item, dict):
            continue
        if not _synonym_is_same_genomic_snv(
            curated_c, curated_p, item.get("hgvs_c") or "", item.get("hgvs_p") or "",
        ):
            continue
        delta = item.get("aa_delta")
        if isinstance(curated_aa, int) and isinstance(delta, int):
            add(curated_aa + delta)
    return found


def protein_anchor(hgvs_p: str) -> Optional[int]:
    sub = _parse_missense_substitution_hgvs_p(hgvs_p)
    if sub:
        return int(sub["pos"])
    pos = _protein_position_from_hgvs_label(hgvs_p)
    return int(pos) if isinstance(pos, int) and pos > 0 else None


def _shift_cdot(hgvs_c: str, delta: int) -> str:
    parsed = _parse_c_dot_allele(hgvs_c)
    if not parsed or not isinstance(parsed[0], int):
        return ""
    shown = str(hgvs_c or "").strip()
    if shown and not re.match(r"^[cnr]\.", shown, re.I):
        shown = f"c.{shown}"
    return re.sub(r"-?\d+", str(parsed[0] + int(delta)), shown, count=1)


def _shift_protein(hgvs_p: str, delta: int) -> str:
    sub = _parse_missense_substitution_hgvs_p(hgvs_p)
    if not sub:
        return ""
    return f"p.{sub['ref_3']}{int(sub['pos']) + int(delta)}{sub['alt_3']}"


def _cds_positions_same_codon(left, right) -> bool:
    """True when two coding positions are any of the three bases of one codon."""
    try:
        a = int(left)
        b = int(right)
    except (TypeError, ValueError):
        return False
    if a < 1 or b < 1:
        return False
    return (a - 1) // 3 == (b - 1) // 3


def _entry_protein_positions(entry) -> list:
    found = []
    for raw in (entry or {}).get("positions") or []:
        try:
            pos = int(raw)
        except (TypeError, ValueError):
            continue
        if pos > 0 and pos not in found:
            found.append(pos)
    if not found:
        amino = protein_anchor((entry or {}).get("amino") or (entry or {}).get("hgvs_p") or "")
        if isinstance(amino, int):
            found.append(amino)
    return found


def _allele_ref_aa(entry) -> Optional[str]:
    sub = _parse_missense_substitution_hgvs_p(
        (entry or {}).get("amino") or (entry or {}).get("hgvs_p") or ""
    )
    return sub["ref_1"] if sub else None


def _filter_same_nt_alleles_to_curated_cds(
    entry,
    curated_c_pos,
    maps,
    curated_ref_aa=None,
) -> bool:
    """True when this c. is the curated base, or that exact base on an isoform.

    A hit that arrives only through an isoform delta must name the curated
    reference amino acid when its protein change parses.
    """
    anchor = (entry or {}).get("anchor")
    if not isinstance(anchor, int):
        anchor = coding_anchor((entry or {}).get("hgvs_c") or "")
    if not isinstance(anchor, int) or not isinstance(curated_c_pos, int):
        return False
    if anchor == curated_c_pos:
        return True
    remapped = False
    for item in maps or []:
        if not isinstance(item, dict):
            continue
        delta = item.get("cds_delta")
        if isinstance(delta, int) and anchor - delta == curated_c_pos:
            remapped = True
            break
    if not remapped:
        return False
    if not curated_ref_aa:
        return True
    got = _allele_ref_aa(entry)
    if got is None:
        return True
    return got == curated_ref_aa


def _allele_maps_to_curated_cds_pos(
    entry,
    curated_c_pos,
    maps,
    same_codon: bool = False,
    curated_aa_pos=None,
    curated_ref_aa=None,
) -> bool:
    """True when this allele is the curated codon, on the curated NM or an isoform.

    ``same_codon`` accepts any of the three CDS bases. When ``curated_aa_pos`` is
    set, the allele's protein index must be that residue on the frame that
    matched (curated aa, or curated aa + the isoform ``aa_delta``). A parsed
    protein change must also use the curated reference amino acid.
    """
    anchor = (entry or {}).get("anchor")
    if not isinstance(anchor, int):
        anchor = coding_anchor((entry or {}).get("hgvs_c") or "")
    positions = _entry_protein_positions(entry)

    def _aa_ok(expected) -> bool:
        if curated_aa_pos is None or expected is None:
            return True
        if positions and not any(pos == expected for pos in positions):
            return False
        if not curated_ref_aa:
            return True
        got = _allele_ref_aa(entry)
        if got is None:
            return True
        return got == curated_ref_aa

    def _c_ok(pos) -> bool:
        if not isinstance(pos, int) or not isinstance(curated_c_pos, int):
            return False
        if same_codon:
            return _cds_positions_same_codon(pos, curated_c_pos)
        return pos == curated_c_pos

    if isinstance(anchor, int) and _c_ok(anchor) and _aa_ok(curated_aa_pos):
        return True
    for item in maps or []:
        if not isinstance(item, dict):
            continue
        delta = item.get("cds_delta")
        if not isinstance(delta, int) or not isinstance(anchor, int):
            continue
        projected = anchor - delta
        if not _c_ok(projected):
            continue
        expected = curated_aa_pos
        aa_delta = item.get("aa_delta")
        if isinstance(curated_aa_pos, int) and isinstance(aa_delta, int):
            expected = curated_aa_pos + aa_delta
        if _aa_ok(expected):
            return True
    if not isinstance(anchor, int) and isinstance(curated_aa_pos, int) and curated_aa_pos in positions:
        return True
    return False


def _project_hgvs_p_to_curated_residue(hgvs_p: str, curated_aa, aa_delta, curated_ref_aa=None) -> str:
    """Rewrite a protein HGVS onto the curated residue, keeping the letters.

    A different reference amino acid stays on its own number. p.Arg1309 is not
    rewritten as p.Arg1350 when the curated residue is alanine.
    """
    text = str(hgvs_p or "").strip()
    if not isinstance(curated_aa, int):
        return text
    sub = _parse_missense_substitution_hgvs_p(text)
    if sub:
        if curated_ref_aa and sub["ref_1"] != curated_ref_aa:
            return text
        if sub["pos"] == curated_aa:
            return text
        if isinstance(aa_delta, int) and sub["pos"] - aa_delta == curated_aa:
            return f"p.{sub['ref_3']}{curated_aa}{sub['alt_3']}"
        return text
    pos = protein_anchor(text)
    if isinstance(pos, int) and isinstance(aa_delta, int) and pos - aa_delta == curated_aa:
        return re.sub(r"\d+", str(curated_aa), text, count=1)
    return text


def _project_allele_to_curated_frame(
    hgvs_c, hgvs_p, curated_c_pos, curated_aa, maps, curated_ref_aa=None,
):
    """Return ``(display_c, display_p, matched_map)`` on the curated numbering."""
    native_c = str(hgvs_c or "").strip()
    native_p = str(hgvs_p or "").strip()
    anchor = coding_anchor(native_c)
    if isinstance(anchor, int) and isinstance(curated_c_pos, int) and _cds_positions_same_codon(anchor, curated_c_pos):
        return native_c, native_p, None
    if not isinstance(anchor, int):
        return native_c, native_p, None
    for item in maps or []:
        if not isinstance(item, dict):
            continue
        delta = item.get("cds_delta")
        if not isinstance(delta, int) or not isinstance(curated_c_pos, int):
            continue
        if not _cds_positions_same_codon(anchor - delta, curated_c_pos):
            continue
        aa_delta = item.get("aa_delta")
        expected = None
        if isinstance(curated_aa, int) and isinstance(aa_delta, int):
            expected = curated_aa + aa_delta
        hit_sub = _parse_missense_substitution_hgvs_p(native_p)
        hit_aa = hit_sub["pos"] if hit_sub else protein_anchor(native_p)
        if isinstance(hit_aa, int) and isinstance(expected, int) and hit_aa not in (expected, curated_aa):
            continue
        if curated_ref_aa and hit_sub and hit_sub["ref_1"] != curated_ref_aa:
            continue
        display_c = _shift_cdot(native_c, -int(delta)) or native_c
        display_p = _project_hgvs_p_to_curated_residue(
            native_p,
            curated_aa,
            aa_delta if isinstance(aa_delta, int) else None,
            curated_ref_aa,
        )
        return display_c, display_p, item
    return native_c, native_p, None


def _format_tx_hgvs(refseq: str, hgvs_c: str, hgvs_p: str) -> str:
    c_dot = str(hgvs_c or "").strip()
    p_dot = str(hgvs_p or "").strip()
    tx = str(refseq or "").strip()
    core = f"{tx}:{c_dot}" if tx and c_dot else c_dot
    if p_dot and core:
        return f"{core} / {p_dot}"
    return core or p_dot


def _allele_nomenclature_aliases_for_hit(
    native_c,
    native_p,
    display_c,
    display_p,
    curated_refseq,
    maps,
    native_refseq: str = "",
) -> list:
    """Isoform labels expanded from the curated-frame display.

    The native HGMD/ClinVar numbering is first when it differs. Other transcripts
    are shifted once from the curated c./p., never from the native short-NM c.
    """
    bits = []
    seen = set()

    def add(label: str) -> None:
        key = re.sub(r"\s+", "", label or "")
        if not key or key in seen:
            return
        seen.add(key)
        bits.append(label)

    native_c = str(native_c or "").strip()
    native_p = str(native_p or "").strip()
    display_c = str(display_c or "").strip()
    display_p = str(display_p or "").strip()
    if (
        coding_anchor(native_c) != coding_anchor(display_c)
        or protein_anchor(native_p) != protein_anchor(display_p)
    ):
        add(_format_tx_hgvs(native_refseq, native_c, native_p))
    for item in maps or []:
        if not isinstance(item, dict):
            continue
        delta = item.get("cds_delta")
        if not isinstance(delta, int) or coding_anchor(display_c) is None:
            continue
        alt_c = _shift_cdot(display_c, delta)
        aa_delta = item.get("aa_delta")
        alt_p = _shift_protein(display_p, aa_delta) if isinstance(aa_delta, int) else ""
        add(_format_tx_hgvs(item.get("refseq") or "", alt_c, alt_p))
    # curated_refseq is the display frame; do not emit it as an alias of itself.
    _ = curated_refseq
    return bits


def build_refseq_isoform_maps(
    synonyms: list,
    curated_refseq: str,
    curated_c: str,
    curated_p: str,
) -> list:
    """One map per other NM/NR numbering of this allele."""
    user_base = transcript_base(curated_refseq)
    user_c_pos = coding_anchor(curated_c)
    user_aa = protein_anchor(curated_p)
    maps = []
    seen = set()
    for pair in synonyms or []:
        if not isinstance(pair, dict):
            continue
        refseq = str(pair.get("refseq") or "").strip()
        base = transcript_base(refseq)
        if not base or (user_base and base == user_base):
            continue
        alt_c = str(pair.get("hgvs_c") or "").strip()
        alt_p = str(pair.get("hgvs_p") or "").strip()
        if not _synonym_is_same_genomic_snv(curated_c, curated_p, alt_c, alt_p):
            continue
        full = str(pair.get("full") or "").strip() or (f"{refseq}:{alt_c}" if refseq and alt_c else "")
        key = full or f"{base}:{alt_c}"
        if key in seen:
            continue
        seen.add(key)
        alt_c_pos = coding_anchor(alt_c)
        alt_aa = protein_anchor(alt_p)
        cds_delta = None
        aa_delta = None
        if user_c_pos is not None and alt_c_pos is not None:
            cds_delta = alt_c_pos - user_c_pos
        if user_aa is not None and alt_aa is not None:
            aa_delta = alt_aa - user_aa
        elif cds_delta is not None and cds_delta % 3 == 0:
            aa_delta = cds_delta // 3
        maps.append({
            "refseq": refseq,
            "hgvs_c": alt_c,
            "hgvs_p": alt_p,
            "full": full,
            "cds_delta": cds_delta,
            "aa_delta": aa_delta,
            "mane_role": str(pair.get("mane_role") or ""),
        })
    return maps


def same_residue_on_curated_frame(
    entry: Mapping[str, Any],
    curated_aa: Optional[int],
    curated_c_pos: Optional[int],
    maps: list,
    curated_ref_aa=None,
) -> bool:
    """Keep a neighbor on the curated codon, including the other two bases.

    The protein index has to be the residue that isoform expects
    (``curated_aa + aa_delta``), and the reference amino acid has to be the
    curated one. A nearby number such as 210 is rejected. p.Arg1309 is not
    alanine 1350.
    """
    return _allele_maps_to_curated_cds_pos(
        entry,
        curated_c_pos,
        maps,
        same_codon=True,
        curated_aa_pos=curated_aa,
        curated_ref_aa=curated_ref_aa,
    )


def _filter_same_aa_alleles_to_curated_residue(
    entries,
    curated_aa,
    curated_c_pos,
    maps,
    curated_ref_aa=None,
) -> list:
    """Drop same-aa hits that are a different residue after isoform numbering."""
    return [
        entry for entry in entries or []
        if same_residue_on_curated_frame(
            entry, curated_aa, curated_c_pos, maps, curated_ref_aa=curated_ref_aa,
        )
    ]


def alias_clause(
    hgvs_c: str,
    hgvs_p: str,
    anchor: Optional[int],
    curated_refseq: str,
    curated_c_pos: Optional[int],
    maps: list,
    curated_aa: Optional[int] = None,
) -> str:
    """``also NM_…:c.… / p.…`` expanded once from the curated frame."""
    display_c, display_p, matched = _project_allele_to_curated_frame(
        hgvs_c, hgvs_p, curated_c_pos, curated_aa, maps,
    )
    native_tx = str((matched or {}).get("refseq") or "")
    bits = _allele_nomenclature_aliases_for_hit(
        hgvs_c,
        hgvs_p,
        display_c,
        display_p,
        curated_refseq,
        maps,
        native_refseq=native_tx,
    )
    if not bits:
        return ""
    return "also " + "; ".join(bits)


def browser_links(chrom: str, start) -> dict:
    """GRCh38 browser links so a curator can confirm isoforms share the base."""
    try:
        pos = int(start)
    except (TypeError, ValueError):
        return {}
    if pos <= 0:
        return {}
    raw = str(chrom or "").strip()
    if not raw:
        return {}
    if not raw.lower().startswith("chr"):
        raw = "chr" + raw
    bare = raw[3:] if raw.lower().startswith("chr") else raw
    return {
        "ucsc": f"https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg38&position={raw}:{pos}-{pos}",
        "ensembl": f"https://www.ensembl.org/Homo_sapiens/Location/View?r={bare}:{pos}-{pos}",
        "ncbi": f"https://www.ncbi.nlm.nih.gov/genome/gdv/browser/?q={raw}:{pos}",
    }


def _mane_badge_text(item) -> str:
    role = str((item or {}).get("mane_role") or "")
    bits = []
    if "mane_select" in role:
        bits.append("[MANE Select]")
    if "mane_plus_clinical" in role:
        bits.append("[MANE Plus Clinical]")
    return " ".join(bits)


def also_reported_line(maps: list) -> str:
    bits = []
    for item in maps or []:
        full = str(item.get("full") or "").strip()
        if not full:
            refseq = str(item.get("refseq") or "").strip()
            hgvs_c = str(item.get("hgvs_c") or "").strip()
            full = f"{refseq}:{hgvs_c}" if refseq and hgvs_c else ""
        if not full:
            continue
        hgvs_p = str(item.get("hgvs_p") or "").strip()
        label = f"{full} ({hgvs_p})" if hgvs_p else full
        badge = _mane_badge_text(item)
        bits.append(f"{label} {badge}" if badge else label)
    if not bits:
        return ""
    return (
        "Also reported as (alternate transcript numbering — search papers with these): "
        + "; ".join(bits)
    )
