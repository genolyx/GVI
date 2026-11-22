"""ClinVar URL/link helpers.

First slice of the ClinVar module (see ``docs/ENGINE_SPLIT_PLAN.md``). Only the
self-contained URL builder is extracted so far; the esearch/esummary lookups
remain in ``app_v11.py`` until a later cut.
"""
from __future__ import annotations

import re
import urllib.parse
import html
import time

import requests  # noqa: F401  (used by extracted esearch/elink fetchers)

from vc_engine.hgvs import _c_dot_change_class
from vc_engine.myvariant import _MYVARIANT_LOCAL_ALLELE_FIELDS


def clinvar_portal_url(clinvar_id):
    """Canonical ClinVar URL: numeric IDs are /variation/; RCV/SCV/VCV use /clinvar/{acc}/."""
    if not clinvar_id:
        return ""
    s = str(clinvar_id).strip()
    if s.isdigit():
        return f"https://www.ncbi.nlm.nih.gov/clinvar/variation/{s}/"
    return f"https://www.ncbi.nlm.nih.gov/clinvar/{s}/"


def clinvar_allele_search_term(gene, transcript, change):
    """HGVS search for this transcript, so a bare c. change cannot open another isoform."""
    hgvs = (change or "").strip()
    if not hgvs:
        return ""
    tx = (transcript or "").strip()
    symbol = (gene or "").strip()
    if tx and symbol:
        return f"{tx}({symbol}):{hgvs}"
    if tx:
        return f"{tx}:{hgvs}"
    if symbol:
        return f"{symbol}[gene] AND {hgvs}"
    return hgvs


def clinvar_allele_search_url(gene, transcript, change):
    term = clinvar_allele_search_term(gene, transcript, change)
    if not term:
        return ""
    return f"https://www.ncbi.nlm.nih.gov/clinvar/?term={urllib.parse.quote(term)}"


def _clinvar_multi_vid_search_url(vids):
    """ClinVar web search for one or more Variation IDs (OR query)."""
    clean = []
    seen = set()
    for v in vids or []:
        s = str(v).strip()
        if s.isdigit() and s not in seen:
            seen.add(s)
            clean.append(s)
    if not clean:
        return ""
    if len(clean) == 1:
        return clinvar_portal_url(clean[0])
    # Bare numeric OR terms match unrelated ClinVar rows; require [VariationID].
    term = " OR ".join(f"{v}[VariationID]" for v in clean[:40])
    return f"https://www.ncbi.nlm.nih.gov/clinvar/?term={urllib.parse.quote(term)}"


def _clinvar_region_plp_search_url(chrom, start, end):
    """Exploratory ClinVar P/LP search over a genomic interval."""
    try:
        lo = int(start)
        hi = int(end)
    except (TypeError, ValueError):
        return ""
    if lo <= 0 or hi <= 0:
        return ""
    if hi < lo:
        lo, hi = hi, lo
    contig = str(chrom or "").replace("chr", "").strip()
    if not contig:
        return ""
    term = (
        f"{contig}[Chromosome] AND {lo}:{hi}[Base Position] AND "
        '(pathogenic[CLNSIG] OR "likely pathogenic"[CLNSIG])'
    )
    return f"https://www.ncbi.nlm.nih.gov/clinvar/?term={urllib.parse.quote(term)}"


_TRUNC_MC_NAMES = frozenset({
    "frameshift_variant",
    "nonsense",
    "stop_gained",
    "splice_donor_variant",
    "splice_acceptor_variant",
    "initiator_codon_variant",
    "start_lost",
})


def _clinvar_mc_names(raw):
    """Sequence Ontology names from a ClinVar VCF MC field."""
    if raw is None:
        return []
    items = [raw] if isinstance(raw, str) else list(raw)
    names = []
    for item in items:
        text = str(item or "").strip()
        if not text:
            continue
        name = text.split("|")[-1].strip().lower().replace(" ", "_").replace("-", "_")
        if name:
            names.append(name)
    return names


def _clinvar_mc_is_truncating_plp_consequence(raw) -> bool:
    """Frameshift, nonsense, canonical splice, or start-loss, and not missense."""
    names = _clinvar_mc_names(raw)
    if any(name in ("missense_variant", "missense") for name in names):
        return False
    return any(name in _TRUNC_MC_NAMES for name in names)


def _clinvar_clnsig_is_pathogenic(raw) -> bool:
    text = str(raw or "").strip().lower().replace("_", " ")
    if not text or "conflicting" in text or "benign" in text or "uncertain" in text:
        return False
    return "pathogenic" in text


def _clinvar_truncating_plp_search_term(gene, exclude_variation_id=""):
    """ClinVar esearch term for other truncating P/LP alleles in one gene."""
    g = (gene or "").strip()
    if not g:
        return ""
    term = (
        f'{g}[gene] AND ("clinsig pathogenic"[Properties] OR '
        f'"clinsig likely pathogenic"[Properties]) AND '
        f'("frameshift variant"[molecular consequence] OR nonsense[molecular consequence] OR '
        f'"splice donor variant"[molecular consequence] OR '
        f'"splice acceptor variant"[molecular consequence] OR '
        f'"initiator codon variant"[molecular consequence]) NOT '
        f'"missense variant"[molecular consequence]'
    )
    vid = str(exclude_variation_id or "").strip()
    if vid.isdigit():
        term = f"({term}) NOT {vid}[uid]"
    return term


def _clinvar_truncating_plp_search_url(gene, exclude_variation_id=""):
    term = _clinvar_truncating_plp_search_term(gene, exclude_variation_id)
    if not term:
        return ""
    return f"https://www.ncbi.nlm.nih.gov/clinvar/?term={urllib.parse.quote(term)}"


def _clinvar_gene_plp_search_url(gene):
    """Gene-wide P/LP ClinVar search (broader than filtered upstream/downstream lists)."""
    g = (gene or "").strip()
    if not g:
        return ""
    term = f'{g}[gene] AND (pathogenic[CLNSIG] OR "likely pathogenic"[CLNSIG])'
    return f"https://www.ncbi.nlm.nih.gov/clinvar/?term={urllib.parse.quote(term)}"


def attach_gene_truncating_plp_count(parsed_data, http_session, vcf, gene):
    """Count other truncating P/LP alleles. Local gene span first, then esearch.

    Returns the count, or None when neither source could be read. Does not invent a zero.
    """
    vid = str(
        (parsed_data or {}).get("clinvar_variation_id")
        or (parsed_data or {}).get("clinvar_rcv")
        or ""
    ).strip()
    if not vid.isdigit():
        vid = ""
    count = _count_truncating_plp_in_vcf(vcf, parsed_data or {}, gene, vid)
    source = "local_vcf" if count is not None else ""
    if count is None:
        count = _count_truncating_plp_esearch(http_session, gene, vid)
        if count is not None:
            source = "esearch"
    parsed_data["clinvar_gene_truncating_plp_count"] = count
    parsed_data["clinvar_gene_truncating_plp_source"] = source
    parsed_data["clinvar_gene_truncating_plp_link"] = _clinvar_truncating_plp_search_url(gene, vid)
    return count


def _count_truncating_plp_in_vcf(vcf, parsed_data, gene, exclude_variation_id):
    chrom = str(
        parsed_data.get("grch38_chrom")
        or parsed_data.get("transcript_chrom")
        or ""
    ).replace("chr", "").strip()
    try:
        start = int(parsed_data.get("cds_genomic_start") or 0)
        end = int(parsed_data.get("cds_genomic_end") or 0)
    except (TypeError, ValueError):
        return None
    if vcf is None or not chrom or start < 1 or end < 1:
        return None
    if start > end:
        start, end = end, start
    start = max(1, start - 5)
    end = end + 5
    seen = set()
    try:
        records = vcf.fetch(chrom, start - 1, end)
    except Exception:
        return None
    for rec in records:
        info = getattr(rec, "info", {}) or {}
        sig = info.get("CLNSIG") if hasattr(info, "get") else None
        if isinstance(sig, (list, tuple)):
            sig = sig[0] if sig else ""
        if not _clinvar_clnsig_is_pathogenic(sig):
            continue
        geneinfo = info.get("GENEINFO", "") if hasattr(info, "get") else ""
        if not _clinvar_geneinfo_matches(geneinfo, gene):
            continue
        mc = info.get("MC") if hasattr(info, "get") else None
        if not _clinvar_mc_is_truncating_plp_consequence(mc):
            continue
        vid = str(getattr(rec, "id", "") or "").strip()
        if not vid or vid in ("None", ".") or vid == exclude_variation_id:
            continue
        seen.add(vid)
    return len(seen)


def _count_truncating_plp_esearch(http_session, gene, exclude_variation_id):
    term = _clinvar_truncating_plp_search_term(gene, exclude_variation_id)
    if http_session is None or not term:
        return None
    try:
        resp = http_session.get(
            "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi",
            params={"db": "clinvar", "retmode": "json", "retmax": "0", "term": term},
            timeout=25,
        )
        if getattr(resp, "status_code", 0) != 200:
            return None
        payload = resp.json() or {}
        return int((payload.get("esearchresult") or {}).get("count"))
    except (TypeError, ValueError, Exception):
        return None


def _clinvar_geneinfo_matches(geneinfo, symbol):
    """
    ClinVar VCF INFO GENEINFO is 'SYMBOL:gene_id|...'. Match by symbol field only so we do
    not mis-attribute variants to the wrong gene (substring matches on a shared substring).
    """
    if not geneinfo or not symbol:
        return False
    want = str(symbol).strip().upper()
    for tok in str(geneinfo).split("|"):
        if not tok.strip():
            continue
        name = tok.split(":", 1)[0].strip().upper()
        if name == want:
            return True
    return False


def _clinvar_name_change_class(variation_name):
    m = re.search(r":(?:c|n|r)\.([^ (]+)", str(variation_name or ""), re.I)
    return _c_dot_change_class(m.group(1)) if m else ""


def _clinvar_sig_from_esummary_obj(result_obj):
    germline = (result_obj or {}).get("germline_classification", {}).get("description")
    clin_impact = (result_obj or {}).get("clinical_impact_classification", {}).get("description")
    extracted = germline if germline else (clin_impact if clin_impact else "Unknown")
    return str(extracted).capitalize()


def _clinvar_plp_sig_for_deleted_exon(sig_raw):
    """P/LP for skipped-exon proof (exclude B/LB/VUS)."""
    s = (sig_raw or "").lower()
    if "conflicting" in s:
        return False
    if "pathogenic" in s:
        return True
    return False


def _clinvar_cdot_label_from_esummary(obj):
    """
    Extract a 'c.xxx (p.Yyy)' label from a ClinVar esummary title.

    The local ClinVar VCF's CLNHGVS field only carries the genomic (g.) HGVS, never the
    transcript c. notation, so the skipped-exon scan cannot read c./p. from the VCF.
    The esummary `title` (e.g. "NM_017799.4(TMEM260):c.862del (p.Gln288fs)") does.
    """
    title = str((obj or {}).get("title") or "").strip()
    if not title:
        return ""
    m = re.search(r":(c\.\S+?)(\s*\(p\.[^)]*\))?$", title)
    if not m:
        m = re.search(r"(c\.\S+)(\s*\(p\.[^)]*\))?", title)
    if not m:
        return ""
    c_part = m.group(1).rstrip()
    p_part = (m.group(2) or "").strip()
    return f"{c_part} {p_part}".strip()


def _clinvar_sig_is_pathogenic_or_likely_pathogenic(sig):
    """True only for ClinVar Pathogenic or Likely pathogenic (exclude B, LB, VUS, conflicting, etc.)."""
    if not sig:
        return False
    st = str(sig).strip()
    low = st.lower()
    if low in ('unknown', 'not provided', 'no assertion provided', 'n/a', '-'):
        return False
    s = low.replace('_', ' ')
    if 'conflicting' in s:
        return False
    if 'uncertain' in s:
        return False
    if 'likely benign' in s:
        return False
    if re.match(r'^(likely\s+)?benign(\s|/|$)', s):
        return False
    if 'benign' in s and 'pathogenic' in s:
        return False
    if 'likely pathogenic' in s:
        return True
    if 'pathogenic' in s:
        return True
    return False


def _clinvar_rcv_any_pathogenic_or_likely(rcv):
    """True if any RCV entry (not only the first) is classified P or LP."""
    if isinstance(rcv, dict):
        rcv = [rcv]
    if not isinstance(rcv, list):
        return False
    for r in rcv:
        if _clinvar_sig_is_pathogenic_or_likely_pathogenic(r.get('clinical_significance', '')):
            return True
    return False


def _clinvar_display_sig_from_rcv(rcv):
    """Prefer a P/LP label when present among multiple submissions."""
    if isinstance(rcv, dict):
        rcv = [rcv]
    if not isinstance(rcv, list) or not rcv:
        return "Unknown"
    for r in rcv:
        sig = r.get('clinical_significance', '')
        if _clinvar_sig_is_pathogenic_or_likely_pathogenic(sig):
            return str(sig).replace('_', ' ')
    return str(rcv[0].get('clinical_significance', 'Unknown')).replace('_', ' ')


def _clinvar_dict_from_hit(hit):
    cv = hit.get("clinvar")
    if isinstance(cv, dict):
        return cv
    if isinstance(cv, list) and cv and isinstance(cv[0], dict):
        return cv[0]
    return {}


def _clinvar_variant_id_from_hit(hit):
    vid = _clinvar_dict_from_hit(hit).get("variant_id")
    if isinstance(vid, list) and vid:
        vid = vid[0]
    if vid is None or vid == "":
        return ""
    return str(vid).strip()


def _clinvar_rcv_list_from_hit(hit):
    rcv = _clinvar_dict_from_hit(hit).get("rcv", [])
    if isinstance(rcv, dict):
        return [rcv]
    if isinstance(rcv, list):
        return rcv
    return []


def _clinvar_coding_hgvs_from_hit(hit):
    hgvs = _clinvar_dict_from_hit(hit).get("hgvs", {})
    if isinstance(hgvs, dict):
        coding = hgvs.get("coding", [])
    else:
        coding = []
    if isinstance(coding, str):
        return [coding]
    return coding if isinstance(coding, list) else []


def _clinvar_genomic_hgvs_from_hit(hit):
    hgvs = _clinvar_dict_from_hit(hit).get("hgvs", {})
    if isinstance(hgvs, dict):
        genomic = hgvs.get("genomic", [])
    else:
        genomic = []
    if isinstance(genomic, str):
        return [genomic]
    return genomic if isinstance(genomic, list) else []


def _plp_region_clinvar_list_url(hits, *, gene=None):
    """ClinVar URL for matched P/LP hits only (VID OR query, or single /variation/ page)."""
    vids = []
    for h in hits or []:
        if str(h.get("source") or "clinvar").lower() == "hgmd":
            continue
        vid = str(h.get("clinvar_vid") or "").strip()
        if vid.isdigit():
            vids.append(vid)
    return _clinvar_multi_vid_search_url(vids)


def _plp_region_matched_clinvar_link_html(hits, list_url):
    """Header suffix: link to matched ClinVar P/LP hits only."""
    if not list_url:
        return ""
    cv_n = sum(1 for h in (hits or []) if str(h.get("source") or "clinvar").lower() != "hgmd")
    if cv_n <= 0:
        return ""
    matched_lbl = f"Matched variants ({cv_n})" if cv_n > 1 else "Matched variant"
    return (
        f' <a href="{html.escape(list_url, quote=True)}" target="_blank" rel="noopener noreferrer" '
        f'style="color:#fbbf24;text-decoration:underline;font-size:0.9em;">{matched_lbl}</a>'
    )


def _fetch_clinvar_esummary_map(http_session, uid_list):
    """Batch ClinVar esummary for variation IDs -> {uid: result_obj}.

    Retries transient failures (NCBI throttles eutils to ~3 req/s without an API key, so a
    burst of pipeline calls can return HTTP 429); a silent skip here would otherwise drop
    the c./p. labels for skipped-exon and region hits.
    """
    from vc_engine.source_mode import clinvar_remote_active

    if not clinvar_remote_active():
        return {}
    import time

    out = {}
    ids = [str(u).strip() for u in (uid_list or []) if str(u).strip()]
    if not ids:
        return out
    chunk = 40
    for i in range(0, len(ids), chunk):
        batch = ids[i : i + chunk]
        url = (
            "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi"
            f"?db=clinvar&id={','.join(batch)}&retmode=json"
        )
        for attempt in range(3):
            try:
                resp = http_session.get(url, timeout=15)
                if resp.status_code != 200:
                    if attempt < 2:
                        time.sleep(0.5 * (attempt + 1))
                        continue
                    break
                result = resp.json().get("result", {})
                for uid in batch:
                    if uid in result:
                        out[uid] = result[uid]
                break
            except Exception as e:
                print(f"ClinVar esummary batch error (attempt {attempt + 1}): {e}")
                if attempt < 2:
                    time.sleep(0.5 * (attempt + 1))
                    continue
    return out


def _fetch_myvariant_clinvar_variant_hit(http_session, variant_id):
    """Single ClinVar variation record (the variant being curated)."""
    from vc_engine.source_mode import clinvar_remote_active

    if not clinvar_remote_active():
        return None
    vid = str(variant_id or "").strip()
    if not vid or not vid.isdigit():
        return None
    try:
        url = (
            f"https://myvariant.info/v1/variant/clinvar.variant_id:{vid}"
            f"?fields={_MYVARIANT_LOCAL_ALLELE_FIELDS}"
        )
        resp = http_session.get(url, timeout=25)
        if resp.status_code != 200:
            return _clinvar_synthetic_hit_from_esummary(http_session, vid)
        doc = resp.json()
        return doc if isinstance(doc, dict) else _clinvar_synthetic_hit_from_esummary(http_session, vid)
    except Exception as e:
        print(f"ClinVar variant fetch error ({vid}): {e}")
        return _clinvar_synthetic_hit_from_esummary(http_session, vid)


def _clinvar_synthetic_hit_from_esummary(http_session, variant_id):
    """
    MyVariant often lacks newer ClinVar VIDs (e.g. HEXB c.1614-16_1622dup / 565742).
    Build a minimal hit-shaped dict from ClinVar esummary for isoform HGVS + sig.
    """
    vid = str(variant_id or "").strip()
    if not vid or not vid.isdigit():
        return None
    summaries = _fetch_clinvar_esummary_map(http_session, [vid])
    result_obj = summaries.get(vid) or {}
    if not result_obj:
        return None
    vs0 = (result_obj.get("variation_set") or [{}])[0]
    cdna = (vs0.get("cdna_change") or vs0.get("variation_name") or result_obj.get("title") or "").strip()
    coding = [cdna] if cdna else []
    sig = _clinvar_sig_from_esummary_obj(result_obj)
    return {
        "clinvar": {
            "variant_id": int(vid) if vid.isdigit() else vid,
            "hgvs": {"coding": coding, "genomic": []},
            "rcv": [{"clinical_significance": sig.replace(" ", "_")}],
        },
    }


def _fetch_clinvar_aliases(http_session, clinvar_uid):
    """Return list of aliases from ClinVar esummary variation_set, or None on failure."""
    from vc_engine.source_mode import clinvar_remote_active

    if not clinvar_remote_active():
        return None
    if not clinvar_uid:
        return None
    try:
        sum_url = (
            "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?"
            f"db=clinvar&id={clinvar_uid}&retmode=json"
        )
        resp = http_session.get(sum_url, timeout=10)
        if resp.status_code != 200:
            return None
        data = resp.json()
        rec = data.get('result', {}).get(str(clinvar_uid), {})
        vs = rec.get('variation_set') or []
        if vs and isinstance(vs, list):
            aliases = vs[0].get('aliases') or []
            return aliases
    except Exception as e:
        print(f"ClinVar esummary alias fetch error: {e}")
    return None


def _clinvar_variation_uid_for_pubmed_elink(gene, c_dot, vid_hint=None):
    """
    NCBI elink (clinvar→pubmed) requires a numeric ClinVar variation ID.
    UI may pass an RCV accession, VCV, or empty string; resolve via ClinVar esearch.
    """
    import re
    import urllib.parse
    h = (vid_hint or "").strip()
    if h:
        m = re.match(r"^(\d+)(?:\.0+)?$", h)
        if m:
            return m.group(1)
        if re.search(r"\b(RCV|VCV)\d", h, re.I):
            h = ""
    if not gene or not c_dot:
        return None
    try:
        term = f"{gene}[gene] AND {c_dot}"
        url = (
            "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=clinvar"
            f"&term={urllib.parse.quote(term)}&retmode=json&retmax=5"
        )
        r = requests.get(url, timeout=10)
        if r.status_code != 200:
            return None
        ids = r.json().get("esearchresult", {}).get("idlist") or []
        return str(ids[0]) if ids else None
    except Exception as e:
        print(f"ClinVar esearch (literature UID) error: {e}")
        return None
