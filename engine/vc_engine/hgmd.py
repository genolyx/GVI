"""HGMD spreadsheet helpers — PubMed-ID parsing, lookup-key building, URLs.

Extracted verbatim from ``app_v11.py`` (Phase 3 of ``docs/ENGINE_SPLIT_PLAN.md``).
These are the pure HGMD helpers (no module-global state). The dataframe-backed
lookups (``_hgmd_row_protein_positions`` and the ``_merge_hgmd_*_hits`` family)
still read the in-RAM ``GLOBAL_HGMD_POSITIONAL_ENTRIES`` mounted in app_v11 and
are deferred to a later cut that injects that state explicitly.
"""
from __future__ import annotations

import re
import urllib.parse

import pandas as pd

from vc_engine.hgvs import (
    _hgvs_c_dot_alleles_equal,
    _hgvs_c_dot_clinvar_equivalent,
    _parse_c_dot_allele,
    _parse_missense_substitution_hgvs_p,
    _protein_position_from_hgvs_label,
)
from vc_engine.isoform_map import (
    _allele_nomenclature_aliases_for_hit,
    _filter_same_nt_alleles_to_curated_cds,
    _project_allele_to_curated_frame,
    _synonym_is_same_genomic_snv,
    protein_anchor,
    same_residue_on_curated_frame,
    transcript_base,
)
from vc_engine.util import _safe_int_or_none

# In-RAM HGMD positional catalogue. Populated by the app_v11 HGMD mount at
# import time: app_v11 imports THIS list object and appends to it, so the
# merge helpers below see the same entries (shared mutable module state).
GLOBAL_HGMD_POSITIONAL_ENTRIES = []

# gene symbol -> rows used to find a different nucleotide or amino-acid change.
GLOBAL_HGMD_BY_GENE = {}


def _hgmd_cell_pubmed_ids(val):
    """Extract PubMed IDs from one HGMD spreadsheet cell (numeric or delimited text)."""
    if val is None:
        return []
    try:
        if pd.isna(val):
            return []
    except Exception:
        pass
    if isinstance(val, bool):
        return []
    if isinstance(val, (int, float)):
        try:
            vi = int(val)
        except (TypeError, ValueError):
            return []
        return [str(vi)] if vi > 0 else []
    s = str(val).strip()
    if not s or s.lower() in ('nan', 'none', '.', '-', 'na'):
        return []
    ids = re.findall(r'\b(\d{5,})\b', s)
    seen = set()
    out = []
    for x in ids:
        if x not in seen:
            seen.add(x)
            out.append(x)
    return out


def _hgmd_column_carries_pubmed_ids(col_name):
    """True if column name matches PMID / PMIDall / allPMID-style HGMD fields."""
    nc = re.sub(r'[\s_\-]', '', str(col_name).strip().lower())
    # Spreadsheet typos (e.g. allPIMID) → normalize toward pmid
    nc = nc.replace('pimid', 'pmid')
    if not nc:
        return False
    if nc == 'pmid':
        return True
    if 'pmidall' in nc or nc.startswith('allpmid'):
        return True
    if nc in ('allpmids', 'pubmedid', 'pubmedids', 'pubmed'):
        return True
    return False


def _hgmd_row_pubmed_ids(row):
    """Union PMIDs from every PMID-like column on this HGMD row (order preserved)."""
    out = []
    seen = set()
    for col in row.index:
        if not _hgmd_column_carries_pubmed_ids(col):
            continue
        for pid in _hgmd_cell_pubmed_ids(row[col]):
            if pid not in seen:
                seen.add(pid)
                out.append(pid)
    return out


def _hgmd_strip_redundant_del_dup_bases(hgvs: str) -> str:
    """Drop redundant trailing payload after del/dup.

    HGMD often spells out either:
      - affected reference bases (e.g. ``4273_4274delGT``, ``123dupA``), or
      - a length suffix (e.g. ``1570_1590del21``),
    both of which are implied by the coordinates and match modern short HGVS
    (``4273_4274del``, ``1570_1590del``, ``123dup``).

    Inserted sequence is NOT stripped: ``ins`` / ``delins`` carry bases that
    distinguish alleles. Digit stripping only applies to bare ``del``/``dup``
    followed by digits (``delins`` starts with ``i``, so it is left intact).
    """
    if not hgvs:
        return hgvs
    s = re.sub(r'(del|dup)([ACGTNacgtn]+)', lambda m: m.group(1), hgvs)
    # Length suffix (HGMD gross dels): 1570_1590del21 → 1570_1590del
    s = re.sub(r'(del|dup)(\d+)\b', lambda m: m.group(1), s)
    return s


# HGMD isoform rows use {GENE}tvN (scn8atv3). ETV1 also ends in TV+digits and is a real gene.
_HGMD_TV_GENE = re.compile(r"^(.+?)TV\d+$")


def _hgmd_gene_symbols_for_index(gene, genename="") -> list:
    """Symbols that should carry one spreadsheet row.

    ``scn8atv3`` matches ``{gene}tvN``. The suffix is stripped only when
    ``genename`` contains "transcript variant", which yields both ``SCN8ATV3``
    and ``SCN8A``. ``ETV1`` stays ``ETV1`` unless that same genename mark is present.
    """
    gene_u = str(gene or "").strip().upper()
    if not gene_u:
        return []
    names = [gene_u]
    try:
        if pd.isna(genename):
            return names
    except (TypeError, ValueError):
        pass
    label = str(genename or "").strip().lower()
    if not label or label in ("nan", "none"):
        return names
    if "transcript variant" not in label:
        return names
    match = _HGMD_TV_GENE.match(gene_u)
    if not match:
        return names
    base = match.group(1)
    if base and base not in names:
        names.append(base)
    return names


def _hgmd_lookup_keys(gene_upper: str, hgvs_raw: str):
    """
    HGMD rows may use 'c.256C>T' or '256C>T'. Match both against query clean_cdot / full c_dot.
    Also matches HGMD's spelled-out del/dup bases ('4273_4274delGT') and length
    suffixes ('1570_1590del21') against the short HGVS form ('4273_4274del',
    '1570_1590del') in either direction.

    Isoform aliasing is not done here. The mount passes each symbol from
    ``_hgmd_gene_symbols_for_index`` so a ``tvN`` row is keyed under the HGNC
    base gene only when its genename marks a transcript variant.
    """
    h = str(hgvs_raw).strip()
    variants = [h]
    stripped = _hgmd_strip_redundant_del_dup_bases(h)
    if stripped and stripped != h:
        variants.append(stripped)

    gene_name = str(gene_upper or "").strip().upper()
    out = []
    seen = set()
    if not gene_name:
        return out
    for v in variants:
        forms = [v]
        vl = v.lower()
        if vl.startswith(("c.", "n.", "r.")):
            forms.append(v[2:].strip())
        elif v and v[0].isdigit():
            forms.append(f"c.{v}")
        for f in forms:
            k = f"{gene_name}_{f}"
            if k not in seen:
                seen.add(k)
                out.append(k)
    return out


def _hgmd_ordered_candidate_keys(effective_gene_upper: str, c_dot: str, parsed_data: dict):
    """HGMD spreadsheet keys: prefer MANE-linked / canonical RefSeq c. tails, then user notation."""
    keys_out = []
    seen_k = set()
    tails_ordered = []

    pair_list = list(parsed_data.get("refseq_nm_synonyms") or [])
    pair_list.sort(
        key=lambda p: (
            0 if (p.get("mane_select") or "").strip() else 1,
            0 if p.get("from_clinvar") else 1,
            0 if p.get("canonical") else 1,
            1 if p.get("user_input") else 0,
            p.get("refseq", ""),
        )
    )
    curated_p = str(parsed_data.get("hgvs_p") or "")
    for p in pair_list:
        t = (p.get("hgvs_c") or "").strip()
        if not t or t in tails_ordered:
            continue
        if not _synonym_is_same_genomic_snv(c_dot, curated_p, t, p.get("hgvs_p") or ""):
            continue
        tails_ordered.append(t)

    extra_tails = [
        str(c_dot or "").strip(),
        str(c_dot or "").replace("c.", "").replace("n.", "").replace("r.", "").strip(),
    ]
    for raw in extra_tails:
        if not raw:
            continue
        low = raw.lower()
        if low.startswith(("c.", "n.", "r.")):
            tt = raw
        elif raw[0].isdigit() or raw[0] in "+-*":
            tt = f"c.{raw}"
        else:
            tt = raw
        if tt not in tails_ordered:
            tails_ordered.append(tt)

    for tail in tails_ordered:
        for k in _hgmd_lookup_keys(effective_gene_upper, tail):
            if k not in seen_k:
                seen_k.add(k)
                keys_out.append(k)
    return keys_out


def _hgmd_display_c(hgvs_raw: str) -> str:
    """Show an HGMD cell as c./n./r. notation."""
    s = str(hgvs_raw or "").strip()
    if not s:
        return ""
    if re.match(r"^[cnr]\.", s, re.I):
        return s
    if s[0].isdigit() or s[0] in "+-*":
        return f"c.{s}"
    return s


def _same_hgmd_allele(left: str, right: str) -> bool:
    """True when two HGVS strings are the same allele, including del/dup spelling."""
    if _hgvs_c_dot_alleles_equal(left, right) or _hgvs_c_dot_clinvar_equivalent(left, right):
        return True
    a = _hgmd_strip_redundant_del_dup_bases(left or "")
    b = _hgmd_strip_redundant_del_dup_bases(right or "")
    return bool(a and b and (
        _hgvs_c_dot_alleles_equal(a, b) or _hgvs_c_dot_clinvar_equivalent(a, b)
    ))


def hgmd_codon_number(value):
    """HGMD ``codon`` is the amino-acid number, stored as 1338 or 1338.0."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, str):
        text = value.strip()
        if not text or text.lower() in ("nan", "none", ".", "-"):
            return None
        value = text
    try:
        number = int(float(value))
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def hgmd_protein_label(amino, positions) -> str:
    """Turn HGMD ``Asn-Thr`` plus codon 1338 into ``p.Asn1338Thr``."""
    text = str(amino or "").strip()
    if not text or text.lower() in ("nan", "none", ".", "-"):
        return ""
    bits = [bit for bit in re.split(r"[\s>/-]+", text) if bit]
    try:
        pos = int(positions[0]) if positions else None
    except (TypeError, ValueError, IndexError):
        pos = None
    if pos and len(bits) >= 2 and all(re.fullmatch(r"[A-Za-z*]+", bit) for bit in bits[:2]):
        return f"p.{bits[0]}{pos}{bits[1]}"
    return ""


_HGMD_ACC = re.compile(r"^[A-Z]{2}\d+$")
_HGMD_PAPER_ALLELE = re.compile(
    r"((?:NM_|NR_|XM_|XR_|LRG_)\d+(?:\.\d+)?:[cng]\.[^\s|;,]+)",
    re.I,
)


def _hgmd_accessions(acc_num) -> list:
    """HGMD accession, such as CM1111628. Two letters and digits."""
    text = str(acc_num or "").strip()
    if not text or text.lower() in ("nan", "none"):
        return []
    out = []
    for part in re.split(r"[,;|\s]+", text):
        acc = part.strip().upper()
        if _HGMD_ACC.fullmatch(acc) and acc not in out:
            out.append(acc)
    return out


def _hgmd_paper_transcript_alleles(text) -> list:
    """Transcript alleles written in the HGMD row, usually from the paper."""
    out = []
    for match in _HGMD_PAPER_ALLELE.finditer(str(text or "")):
        label = match.group(1).strip()
        if label and label not in out:
            out.append(label)
    return out


def _clean_hgmd_refseq(refseq) -> str:
    text = str(refseq or "").strip()
    if not text or text.lower() in ("nan", "none"):
        return ""
    return text


def _union_strings(row, key, values) -> None:
    current = row.setdefault(key, [])
    for value in values or []:
        text = str(value or "").strip()
        if text and text not in current:
            current.append(text)


def record_hgmd_allele(
    gene,
    hgvs_c,
    protein_positions,
    tag,
    disease,
    pmids,
    amino="",
    acc_num="",
    refseq="",
    hgvs_all="",
) -> None:
    """Index one spreadsheet row for alternate-residue lookup. Called at HGMD mount.

    The caller passes each symbol from ``_hgmd_gene_symbols_for_index``.
    A second row with the same c. (CM and CS for one allele) adds its accession
    to the existing entry.
    """
    gene_u = str(gene or "").strip().upper()
    shown = _hgmd_display_c(hgvs_c)
    if not gene_u or not shown:
        return
    parsed = _parse_c_dot_allele(shown)
    clean_pmids = []
    seen = set()
    for pid in pmids or []:
        s = str(pid).replace(".0", "").strip()
        if s.isdigit() and s not in seen:
            seen.add(s)
            clean_pmids.append(s)
    positions = []
    for p in protein_positions or []:
        try:
            pi = int(p)
        except (TypeError, ValueError):
            continue
        if pi > 0 and pi not in positions:
            positions.append(pi)
    accs = _hgmd_accessions(acc_num)
    papers = _hgmd_paper_transcript_alleles(hgvs_all)
    filed_tx = _clean_hgmd_refseq(refseq)
    bucket = GLOBAL_HGMD_BY_GENE.setdefault(gene_u, [])
    for existing in bucket:
        if existing.get("hgvs_c") != shown:
            continue
        _union_strings(existing, "acc_nums", accs)
        _union_strings(existing, "pmids", clean_pmids)
        _union_strings(existing, "paper_alleles", papers)
        if filed_tx and not existing.get("refseq"):
            existing["refseq"] = filed_tx
        return
    bucket.append(
        {
            "hgvs_c": shown,
            "anchor": parsed[0] if parsed else None,
            "positions": positions,
            "tag": str(tag or "DM").strip() or "DM",
            "disease": str(disease or "").strip()[:120],
            "pmids": clean_pmids,
            "amino": hgmd_protein_label(amino, positions),
            "acc_nums": accs,
            "refseq": filed_tx,
            "paper_alleles": papers,
        }
    )


def _hgmd_row_aliases(native_c, native_p, display_c, display_p, curated_refseq, ent, matched) -> list:
    """Names to show after the curated c./p.

    The HGMD row's own c. is included when it is not the curated spelling.
    A transcript id from the paper is included only when that paper writes it.
    """
    row_tx = str((ent or {}).get("refseq") or "").strip()
    matched_tx = str((matched or {}).get("refseq") or "").strip()
    curated_base = transcript_base(curated_refseq)
    native_tx = matched_tx
    if row_tx and transcript_base(row_tx) != curated_base:
        native_tx = row_tx
    aliases = _allele_nomenclature_aliases_for_hit(
        native_c,
        native_p,
        display_c,
        display_p,
        curated_refseq,
        [],
        native_refseq=native_tx,
    )
    display = str(display_c or native_c or "").strip()
    seen = {re.sub(r"\s+", "", item) for item in aliases}
    for label in (ent or {}).get("paper_alleles") or []:
        text = str(label or "").strip()
        tx, _, allele = text.partition(":")
        if (
            transcript_base(tx) == curated_base
            and allele
            and _hgmd_display_c(allele) == _hgmd_display_c(display)
        ):
            continue
        key = re.sub(r"\s+", "", text)
        if not key or key in seen:
            continue
        seen.add(key)
        aliases.append(text)
    return aliases


def hgmd_alternate_residue_hits(gene, c_dot, hgvs_p="", equivalent=None, limit=25, isoform_maps=None, curated_refseq=""):
    """Other HGMD rows at this nucleotide coordinate or this amino-acid residue.

    The exact allele, including isoform synonyms passed in ``equivalent``, is left
    out. A different base change at the same c. coordinate is a nucleotide alternate.
    ``isoform_maps`` add those alternate c. anchors so a neighbor indexed only under
    the other NM is found. An ``also NM:c.`` alias is the row's own transcript
    when that numbering differs, or a transcript allele written in the HGMD paper
    fields. Isoform maps are not copied into the alias.

    Amino-acid neighbors stay on the curated codon (any of its three bases). A
    short-isoform row is kept only when its c. lands in that codon and its protein
    index is the residue that isoform expects. Display c./p. are the curated
    numbering; ``alias`` keeps the native form and other isoforms shifted once
    from that curated frame.
    """
    gene_u = str(gene or "").strip().upper()
    query = _hgmd_display_c(c_dot)
    tails = []
    pref = f"{gene_u}_" if gene_u else ""
    for raw in [query, *(equivalent or [])]:
        s = str(raw or "").strip()
        if pref and s.startswith(pref):
            s = s[len(pref):]
        shown = _hgmd_display_c(s)
        if shown and shown not in tails:
            tails.append(shown)
    parsed = _parse_c_dot_allele(query)
    anchor = parsed[0] if parsed else None
    sub = _parse_missense_substitution_hgvs_p(hgvs_p)
    aa_pos = sub["pos"] if sub else _protein_position_from_hgvs_label(hgvs_p)
    maps = [m for m in (isoform_maps or []) if isinstance(m, dict)]
    aa_positions = set()
    if isinstance(aa_pos, int) and aa_pos > 0:
        aa_positions.add(aa_pos)
    for item in maps:
        # Candidate pool only. same_residue_on_curated_frame still rejects a
        # remapped number that is not this codon, or a different reference amino acid.
        delta_aa = item.get("aa_delta")
        if isinstance(aa_pos, int) and isinstance(delta_aa, int):
            shifted = aa_pos + delta_aa
            if shifted > 0:
                aa_positions.add(shifted)
    curated_c_pos = anchor if isinstance(anchor, int) else None
    nuc_q = f"c.{anchor}" if anchor is not None else ""
    if sub:
        aa_q = f"p.{sub['ref_3']}{sub['pos']}"
    elif aa_pos:
        aa_q = f"p.{aa_pos}"
    else:
        aa_q = ""

    def _pack(rows):
        ranked = sorted(
            rows,
            key=lambda ent: (
                0 if str(ent.get("tag") or "").upper().startswith("DM") else 1,
                ent.get("hgvs_c") or "",
            ),
        )
        out = []
        for ent in ranked[:limit]:
            packed = {
                "hgvs_c": ent["hgvs_c"],
                "tag": ent.get("tag") or "",
                "disease": ent.get("disease") or "",
                "pmids": list(ent.get("pmids") or []),
                "amino": ent.get("amino") or "",
                "link": _hgmd_gene_mutation_url(gene_u, ent["hgvs_c"]),
            }
            alias = str(ent.get("alias") or "").strip()
            if alias:
                packed["alias"] = alias
            accs = [str(acc).strip() for acc in (ent.get("acc_nums") or []) if str(acc).strip()]
            if accs:
                packed["acc_nums"] = accs
            for key in ("display_hgvs_c", "display_hgvs_p", "c_dot_norm"):
                val = str(ent.get(key) or "").strip()
                if val:
                    packed[key] = val
            out.append(packed)
        return out

    nucleotide = []
    amino = []
    seen_n = set()
    seen_a = set()
    for ent in GLOBAL_HGMD_BY_GENE.get(gene_u, []):
        hgvs_c = ent.get("hgvs_c") or ""
        if any(_same_hgmd_allele(hgvs_c, tail) for tail in tails):
            continue
        curated_aa = aa_pos if isinstance(aa_pos, int) else protein_anchor(hgvs_p)
        curated_ref = sub["ref_1"] if sub else None
        same_anchor = _filter_same_nt_alleles_to_curated_cds(
            ent, curated_c_pos, maps, curated_ref,
        )
        positions = ent.get("positions") or []
        same_aa = bool(aa_positions) and any(
            isinstance(p, int) and p in aa_positions for p in positions
        )
        if same_aa and maps and not same_residue_on_curated_frame(
            ent, curated_aa, curated_c_pos, maps, curated_ref_aa=curated_ref,
        ):
            same_aa = False
        clause = ""
        display_c = ""
        display_p = ""
        if maps and (same_anchor or same_aa):
            display_c, display_p, matched = _project_allele_to_curated_frame(
                hgvs_c,
                ent.get("amino") or "",
                curated_c_pos,
                curated_aa if isinstance(curated_aa, int) else None,
                maps,
                curated_ref_aa=curated_ref,
            )
            aliases = _hgmd_row_aliases(
                hgvs_c,
                ent.get("amino") or "",
                display_c,
                display_p,
                curated_refseq,
                ent,
                matched,
            )
            if aliases:
                clause = "also " + "; ".join(aliases)
        if same_anchor and hgvs_c not in seen_n:
            seen_n.add(hgvs_c)
            row = dict(ent)
            if clause:
                row["alias"] = clause
            if display_c and display_c != hgvs_c:
                row["display_hgvs_c"] = display_c
            if display_p and display_p != (ent.get("amino") or ""):
                row["display_hgvs_p"] = display_p
            row["c_dot_norm"] = display_c or hgvs_c
            nucleotide.append(row)
        if same_aa and hgvs_c not in seen_a:
            seen_a.add(hgvs_c)
            row = dict(ent)
            if clause:
                row["alias"] = clause
            if display_c and display_c != hgvs_c:
                row["display_hgvs_c"] = display_c
            if display_p and display_p != (ent.get("amino") or ""):
                row["display_hgvs_p"] = display_p
            row["c_dot_norm"] = display_c or hgvs_c
            amino.append(row)
    return {
        "nucleotide": _pack(nucleotide),
        "amino_acid": _pack(amino),
        "nucleotide_search": _hgmd_gene_mutation_url(gene_u, nuc_q) if nuc_q else "",
        "amino_acid_search": _hgmd_gene_mutation_url(gene_u, aa_q) if aa_q else "",
    }


def _hgmd_gene_mutation_url(gene_symbol: str, mutation_c_dot: str) -> str:
    """HGMD Classic gene search URL (matches hgmd_link construction elsewhere)."""
    g = (gene_symbol or "").strip()
    mut = (mutation_c_dot or "").strip()
    if not g or not mut:
        return ""
    return (
        "https://www.hgmd.cf.ac.uk/ac/gene.php?gene="
        f"{urllib.parse.quote(g, safe='')}&mutation={urllib.parse.quote(mut, safe='')}"
    )


def _clean_pmid_list(pmids) -> list:
    """Digit-only PubMed ids, order preserved."""
    out = []
    seen = set()
    for raw in pmids or []:
        s = str(raw).replace(".0", "").strip()
        if s.isdigit() and s not in seen:
            seen.add(s)
            out.append(s)
    return out


def hgmd_pmids_for_cdot(gene: str, hgvs_c: str) -> list:
    """PMIDs on the local HGMD row for this gene and c. allele, if one exists."""
    gene_u = (gene or "").strip().upper()
    shown = _hgmd_display_c(hgvs_c)
    if not gene_u or not shown:
        return []
    found = []
    seen = set()
    for ent in GLOBAL_HGMD_BY_GENE.get(gene_u, []):
        if not _same_hgmd_allele(ent.get("hgvs_c") or "", shown):
            continue
        for pid in _clean_pmid_list(ent.get("pmids")):
            if pid not in seen:
                seen.add(pid)
                found.append(pid)
    return found


def _cdot_from_plp_hit(hit) -> str:
    for key in ("hgvs_c", "c_dot_norm"):
        raw = str((hit or {}).get(key) or "").strip()
        if raw:
            return _hgmd_display_c(raw) or raw
    label = str((hit or {}).get("label") or "")
    match = re.search(r"([cnr]\.[^\s(]+|\d+[ACGTNacgtn]>[ACGTNacgtn])", label, re.I)
    return match.group(1) if match else ""


def annotate_plp_hits_with_hgmd_pmids(hits, gene: str) -> None:
    """Copy local HGMD PMIDs onto ClinVar and HGMD P/LP rows that lack them."""
    for hit in hits or []:
        existing = _clean_pmid_list(hit.get("pmids"))
        if existing:
            hit["pmids"] = existing
            continue
        pmids = hgmd_pmids_for_cdot(gene, _cdot_from_plp_hit(hit))
        if pmids:
            hit["pmids"] = pmids


def _hgmd_catalogue_hit(gene_u: str, ent, position: int) -> dict:
    hgvs_c = _hgmd_display_c(ent.get("hgvs_c") or "") or str(ent.get("hgvs_c") or "").strip()
    tag = str(ent.get("tag") or "DM").strip() or "DM"
    pmids = _clean_pmid_list(ent.get("pmids")) or hgmd_pmids_for_cdot(gene_u, hgvs_c)
    return {
        "label": f"{hgvs_c} (HGMD {tag})",
        "link": _hgmd_gene_mutation_url(gene_u, hgvs_c),
        "position": position,
        "source": "hgmd",
        "c_dot_norm": str(ent.get("c_dot_norm") or "").strip(),
        "hgvs_c": hgvs_c,
        "pmids": pmids,
    }


def _hgmd_norms_already_listed(hits) -> set:
    """Normalized c. values already present as HGMD rows. ClinVar rows do not count."""
    found = set()
    for hit in hits or []:
        if str((hit or {}).get("source") or "").strip().lower() != "hgmd":
            continue
        norm = str((hit or {}).get("c_dot_norm") or "").strip()
        if norm:
            found.add(norm)
    return found


def _merge_hgmd_positional_hits(hits, effective_gene: str, pos: int, side: str) -> None:
    """Shared body for the upstream / downstream HGMD positional merges.

    Append HGMD catalogue rows (local spreadsheet) whose parsed protein position(s)
    lie on the requested side of ``pos`` (exclusive). ``side='upstream'`` keeps
    positions strictly N-terminal (``0 < pi < pos``); ``side='downstream'`` keeps
    positions strictly C-terminal (``pi > pos``). A ClinVar row for the same c.
    stays in the list; only a second HGMD row for that c. is skipped.
    Mutates ``hits`` in place.
    """
    gene_u = (effective_gene or "").strip().upper()
    if pos <= 0 or not gene_u or not GLOBAL_HGMD_POSITIONAL_ENTRIES:
        annotate_plp_hits_with_hgmd_pmids(hits, gene_u)
        return
    existing_hgmd = _hgmd_norms_already_listed(hits)
    for ent in GLOBAL_HGMD_POSITIONAL_ENTRIES:
        if ent.get("gene") != gene_u:
            continue
        cnorm = (ent.get("c_dot_norm") or "").strip()
        if cnorm and cnorm in existing_hgmd:
            continue
        qualifying = []
        for p in ent.get("positions") or []:
            try:
                pi = int(float(p))
            except (TypeError, ValueError):
                continue
            in_region = (0 < pi < pos) if side == "upstream" else (pi > pos)
            if in_region:
                qualifying.append(pi)
        if not qualifying:
            continue
        sort_pos = min(qualifying)
        hits.append(_hgmd_catalogue_hit(gene_u, ent, sort_pos))
        if cnorm:
            existing_hgmd.add(cnorm)
    annotate_plp_hits_with_hgmd_pmids(hits, gene_u)


def _merge_hgmd_upstream_hits(hits, effective_gene: str, next_m_pos: int) -> None:
    """Append HGMD rows strictly N-terminal to ``next_m_pos``. See _merge_hgmd_positional_hits."""
    _merge_hgmd_positional_hits(hits, effective_gene, next_m_pos, "upstream")


def _merge_hgmd_downstream_hits(hits, effective_gene: str, current_pos: int) -> None:
    """Append HGMD rows strictly C-terminal to ``current_pos``. See _merge_hgmd_positional_hits."""
    _merge_hgmd_positional_hits(hits, effective_gene, current_pos, "downstream")


def _merge_hgmd_skipped_exon_hits(hits, effective_gene, aa_lo, aa_hi):
    """
    Append HGMD catalogue rows (local spreadsheet) whose parsed protein position(s) fall
    inside the skipped exon's amino-acid range [aa_lo, aa_hi]. Mirrors the upstream /
    downstream HGMD merge so the region list contains both catalogues. A ClinVar row
    for the same c. stays; only a second HGMD row for that c. is skipped. Mutates hits.
    """
    if not GLOBAL_HGMD_POSITIONAL_ENTRIES:
        return
    try:
        lo = int(aa_lo)
        hi = int(aa_hi)
    except (TypeError, ValueError):
        return
    if lo > hi:
        lo, hi = hi, lo
    if hi <= 0:
        return
    gene_u = (effective_gene or "").strip().upper()
    if not gene_u:
        return
    existing_hgmd = _hgmd_norms_already_listed(hits)
    for ent in GLOBAL_HGMD_POSITIONAL_ENTRIES:
        if ent.get("gene") != gene_u:
            continue
        cnorm = (ent.get("c_dot_norm") or "").strip()
        if cnorm and cnorm in existing_hgmd:
            continue
        qualifying = [
            pi
            for p in (ent.get("positions") or [])
            for pi in (_safe_int_or_none(p),)
            if pi is not None and lo <= pi <= hi
        ]
        if not qualifying:
            continue
        hits.append(_hgmd_catalogue_hit(gene_u, ent, min(qualifying)))
        if cnorm:
            existing_hgmd.add(cnorm)
    annotate_plp_hits_with_hgmd_pmids(hits, gene_u)
