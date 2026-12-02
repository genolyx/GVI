/**
 * Parsed-data panel for workbench review.
 */
(function (global) {
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  }

  function nextMetLocus(pd) {
    const met = Number(pd && pd.next_methionine_position);
    if (!met || met < 1) return null;
    let exon = Number(pd.next_methionine_exon);
    let cdot = Number(pd.next_methionine_cdot);
    let nt = Number(pd.next_methionine_nt_in_exon);
    if (!(exon > 0 && cdot > 0)) {
      const rows = Array.isArray(pd.coding_exons) ? pd.coding_exons : [];
      const cdsPos = (met - 1) * 3 + 1;
      let hit = null;
      let minRank = Infinity;
      rows.forEach(function (cx) {
        const s = Number(cx && cx.start_cds);
        const e = Number(cx && cx.end_cds);
        const r = Number(cx && cx.anatomical_rank);
        if (r >= 1 && r < minRank) minRank = r;
        if (!hit && r > 0 && s <= cdsPos && cdsPos <= e) hit = { s: s, r: r };
      });
      if (hit) {
        const showUtr = pd.first_mrna_exon_is_non_coding === true;
        const offset = (showUtr && minRank === 1) ? 1 : 0;
        exon = hit.r + offset;
        cdot = cdsPos;
        nt = cdsPos - hit.s + 1;
      }
    }
    return { met: met, exon: exon > 0 ? exon : null, cdot: cdot > 0 ? cdot : null, nt: nt > 0 ? nt : null };
  }

  function nextMetWhere(pd) {
    const loc = nextMetLocus(pd);
    if (!loc) return '';
    if (loc.exon && loc.cdot && loc.nt) {
      return 'aa ' + loc.met + ' in exon ' + loc.exon + ' (c.' + loc.cdot + ', nucleotide ' + loc.nt + ' of that exon)';
    }
    if (loc.exon && loc.cdot) return 'aa ' + loc.met + ' in exon ' + loc.exon + ' (c.' + loc.cdot + ')';
    if (loc.exon) return 'aa ' + loc.met + ' in exon ' + loc.exon;
    return 'aa ' + loc.met;
  }

  function earlyOofNextMetNarrative(html, pd) {
    if (!pd || pd.early_oof_exon_skip_next_met !== true) return html || '';
    const met = Number(pd.next_methionine_position);
    const frac = Number(pd.nmd_escape_truncation_fraction);
    if (!met || !Number.isFinite(frac) || frac <= 0) return html || '';
    const where = nextMetWhere(pd) || ('aa ' + met);
    const pct = (frac * 100).toFixed(1);
    const severe = frac >= 0.10;
    const upstream = pd.has_upstream_pathogenic === true || pd.start_lost_5_prime_pathogenic === true;
    let thresh;
    let decision;
    if (severe) {
      thresh = pct + '% N-terminal loss, &ge;10% — severe; upstream P/LP re-initiation escape does not apply';
      decision = where + ' removes ' + pct + '% of the N-terminus (&ge;10%) &rarr; <b>PVS1</b> (severe; upstream P/LP re-initiation escape does not apply).';
    } else if (upstream) {
      thresh = pct + '% N-terminal loss, &lt;10% re-initiation — bypasses upstream P/LP evidence';
      decision = where + ' removes ' + pct + '% of the N-terminus (&lt;10% re-initiation) &rarr; <b>PVS1</b> (bypasses upstream P/LP evidence).';
    } else {
      thresh = pct + '% N-terminal loss, &lt;10% — re-initiation pathway; review upstream P/LP and other 5&prime; evidence';
      decision = where + ' removes ' + pct + '% of the N-terminus (&lt;10% re-initiation pathway). Review upstream P/LP and other 5&prime; evidence before PVS1.';
    }
    const productMark = 'Met1 is kept after this early out-of-frame skip';
    const line = '<b>5&prime; next Met:</b> Met1 is kept after this early out-of-frame skip. Next in-frame Met is ' + where + ' (' + thresh + ').';
    const lo = Number(pd.skipped_exon_aa_lo);
    const hi = Number(pd.skipped_exon_aa_hi);
    const span = Number(pd.splice_fraction_lost);
    let spanBit = '';
    if (lo && hi && Number.isFinite(span)) {
      spanBit = ' (skipped aa ' + lo + '–' + hi + ', ' + (span * 100).toFixed(1) + '% of the coding sequence)';
    } else if (lo && hi) {
      spanBit = ' (skipped aa ' + lo + '–' + hi + ')';
    } else if (Number.isFinite(span)) {
      spanBit = ' (' + (span * 100).toFixed(1) + '% of the coding sequence removed by the skip)';
    }
    const sop = '<b>SOP logic:</b> out-of-frame skip' + spanBit + ' introduces a novel stop on the re-read ORF, and Met1 is kept. <b>5&prime; next Met:</b> ' + decision;
    let out = html || '';
    if (out.indexOf(productMark) < 0) {
      const needle = 'Computational splice model only';
      const lossAt = out.search(/loss\s*\/\s*exon skip|whole-exon skip/i);
      const foot = out.indexOf(needle, lossAt >= 0 ? lossAt : 0);
      if (foot >= 0) out = out.slice(0, foot) + line + '<br>' + out.slice(foot);
      else out = out ? (out + '<br>' + line) : line;
    }
    const sopAt = out.search(/<b>SOP logic:<\/b>/i);
    if (sopAt >= 0) {
      const sopTail = out.slice(sopAt, sopAt + 500);
      if (sopTail.indexOf('next Met') < 0) {
        out = out.replace(/<b>SOP logic:<\/b>(?:(?!<br)[\s\S])*/i, sop);
      }
    } else if (out.indexOf(productMark) >= 0) {
      out += '<br><br>' + sop;
    }
    return out;
  }

  function evidenceText(html) {
    return String(html || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{2,}/g, '\n')
      .trim();
  }

  function clinvarIds(line) {
    const ids = [];
    const re = /ClinVar\s+(\d+)|\[VID:\s*(\d+)\]/gi;
    let match;
    while ((match = re.exec(line))) {
      const id = match[1] || match[2];
      if (ids.indexOf(id) === -1) ids.push(id);
    }
    return ids;
  }

  function countClinVarMentions(line) {
    const vids = line.match(/ClinVar\s+\d+|\[VID:\s*\d+\]/gi);
    if (vids && vids.length) return vids.length;
    const parts = line.split(';').map((part) => part.trim()).filter(Boolean);
    return parts.length;
  }

  function stripEndPeriods(html) {
    return String(html || '')
      .split(/<br\s*\/?>/i)
      .map((line) => line.replace(/\.\s*$/, '').trim())
      .filter(Boolean)
      .join('<br>');
  }

  function clinvarAnchor(id) {
    return '<a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/' + id + '/" target="_blank" rel="noopener">' + id + '</a>';
  }

  function decodeHgvs(text) {
    return String(text || '')
      .replace(/&gt;/gi, '>')
      .replace(/&lt;/gi, '<')
      .replace(/&amp;/gi, '&');
  }

  const CODON_AA = {
    TTT:'Phe',TTC:'Phe',TTA:'Leu',TTG:'Leu',CTT:'Leu',CTC:'Leu',CTA:'Leu',CTG:'Leu',
    ATT:'Ile',ATC:'Ile',ATA:'Ile',ATG:'Met',GTT:'Val',GTC:'Val',GTA:'Val',GTG:'Val',
    TCT:'Ser',TCC:'Ser',TCA:'Ser',TCG:'Ser',CCT:'Pro',CCC:'Pro',CCA:'Pro',CCG:'Pro',
    ACT:'Thr',ACC:'Thr',ACA:'Thr',ACG:'Thr',GCT:'Ala',GCC:'Ala',GCA:'Ala',GCG:'Ala',
    TAT:'Tyr',TAC:'Tyr',TAA:'Ter',TAG:'Ter',CAT:'His',CAC:'His',CAA:'Gln',CAG:'Gln',
    AAT:'Asn',AAC:'Asn',AAA:'Lys',AAG:'Lys',GAT:'Asp',GAC:'Asp',GAA:'Glu',GAG:'Glu',
    TGT:'Cys',TGC:'Cys',TGA:'Ter',TGG:'Trp',CGT:'Arg',CGC:'Arg',CGA:'Arg',CGG:'Arg',
    AGT:'Ser',AGC:'Ser',AGA:'Arg',AGG:'Arg',GGT:'Gly',GGC:'Gly',GGA:'Gly',GGG:'Gly',
  };
  const AA3 = { A:'Ala',R:'Arg',N:'Asn',D:'Asp',C:'Cys',E:'Glu',Q:'Gln',G:'Gly',H:'His',I:'Ile',L:'Leu',K:'Lys',M:'Met',F:'Phe',P:'Pro',S:'Ser',T:'Thr',W:'Trp',Y:'Tyr',V:'Val','*':'Ter' };
  const AA1 = { Ala:'A',Arg:'R',Asn:'N',Asp:'D',Cys:'C',Glu:'E',Gln:'Q',Gly:'G',His:'H',Ile:'I',Leu:'L',Lys:'K',Met:'M',Phe:'F',Pro:'P',Ser:'S',Thr:'T',Trp:'W',Tyr:'Y',Val:'V',Ter:'*' };

  function aaChangeKey(label) {
    const m = String(label || '').match(/p\.(?:([A-Z*])(\d+)([A-Z*])|([A-Z][a-z]{2})(\d+)([A-Z][a-z]{2}|\*))/);
    if (!m) return '';
    const ref = m[1] || AA1[m[4]] || '';
    const alt = m[3] || AA1[m[6]] || '';
    const pos = m[2] || m[5] || '';
    if (!ref || !alt || !pos) return '';
    return ref + pos + alt;
  }

  function proteinForOtherBase(variantC, variantP, otherC) {
    const v = String(variantC || '').match(/^c\.(\d+)([ACGT])>([ACGT])$/i);
    const o = String(otherC || '').match(/^c\.(\d+)([ACGT])>([ACGT])$/i);
    const p = String(variantP || '').match(/p\.(?:([A-Z*])(\d+)([A-Z*])|([A-Z][a-z]{2})(\d+)([A-Z][a-z]{2}|\*))/);
    if (!v || !o || !p || v[1] !== o[1] || v[2].toUpperCase() !== o[2].toUpperCase()) return '';
    const ref3 = p[1] ? AA3[p[1]] : p[4];
    const alt3 = p[3] ? (AA3[p[3]] || '') : p[6];
    const aaPos = p[2] || p[5];
    if (!ref3 || !alt3) return '';
    const offset = (parseInt(v[1], 10) - 1) % 3;
    const refBase = v[2].toUpperCase();
    const varAlt = v[3].toUpperCase();
    const otherAlt = o[3].toUpperCase();
    const matches = Object.keys(CODON_AA).filter((codon) => {
      if (codon[offset] !== refBase || CODON_AA[codon] !== ref3) return false;
      const changed = codon.slice(0, offset) + varAlt + codon.slice(offset + 1);
      return CODON_AA[changed] === alt3;
    });
    const proteins = [...new Set(matches.map((codon) => {
      const changed = codon.slice(0, offset) + otherAlt + codon.slice(offset + 1);
      return CODON_AA[changed];
    }))];
    if (proteins.length !== 1) return '';
    return 'p.' + ref3 + aaPos + proteins[0];
  }

  function shownC(row) {
    return String((row && (row.display_hgvs_c || row.hgvs_c)) || '').trim();
  }

  function shownP(row) {
    return String((row && (row.display_hgvs_p || row.hgvs_p || row.amino)) || '').trim();
  }

  function alleleDedupeKey(row) {
    const vid = String((row && row.vid) || '').trim();
    if (vid && vid !== '?') return 'vid:' + vid;
    const raw = String((row && (row.c_dot_norm || row.display_hgvs_c || row.hgvs_c)) || '');
    const cdot = (raw.match(/[cnr]\.[^\s/;)]+/i) || [])[0] || '';
    if (cdot) return 'c:' + cdot.toLowerCase();
    return '';
  }

  function visibleAlias(alias) {
    // One HGMD/ClinVar change is shifted onto every RefSeq numbering. Two
    // spellings can both be shown. A longer list is the same variant again.
    const text = String(alias || '').trim();
    if (!text) return '';
    const parts = text.replace(/^also\s+/i, '').split(';').map((part) => part.trim()).filter(Boolean);
    if (parts.length <= 2) return text;
    return '';
  }

  function alleleBit(cdot, protein, sig, id, alias) {
    let hgvs = cdot ? esc(cdot) : '';
    if (protein && protein !== cdot) hgvs += (hgvs ? ' / ' : '') + esc(protein);
    let bit = hgvs;
    if (sig) bit += (bit ? ': ' : '') + esc(sig);
    if (id) bit += (bit ? ' ' : '') + '(ClinVar ' + clinvarAnchor(id) + ')';
    const shownAlias = visibleAlias(alias);
    if (shownAlias) bit += (bit ? ' ' : '') + esc(shownAlias);
    return bit.trim();
  }

  function bitsFromRows(rows, pd, deriveProtein, seen) {
    seen = seen || {};
    const bits = [];
    (rows || []).forEach((row) => {
      if (!row || typeof row !== 'object') return;
      const key = alleleDedupeKey(row);
      if (key && seen[key]) return;
      if (key) seen[key] = true;
      const raw = shownC(row);
      const cdot = (raw.match(/c\.[^\s/]+/) || [])[0] || raw;
      let protein = shownP(row);
      if (!protein && deriveProtein) {
        protein = proteinForOtherBase(pd && (pd.hgvs_c || pd.c_dot), pd && pd.hgvs_p, cdot);
      }
      const sig = String(row.significance || '').trim();
      if (!cdot && !protein && !key) return;
      bits.push(alleleBit(cdot, protein, sig, String(row.vid || '').trim(), String(row.alias || '').trim()));
    });
    return bits;
  }

  function hgmdDisease(row) {
    const text = String((row && row.disease) || '').trim();
    if (!text || /^(nan|none|unknown phenotype)$/i.test(text)) return '';
    return text;
  }

  function hgmdAccList(row) {
    const raw = row && (row.acc_nums || row.acc_num) || [];
    const items = Array.isArray(raw) ? raw : String(raw).split(/[;,]/);
    const out = [];
    items.forEach((item) => {
      const acc = String(item || '').trim().toUpperCase();
      if (/^[A-Z]{2}\d+$/.test(acc) && out.indexOf(acc) < 0) out.push(acc);
    });
    return out;
  }

  function hgmdBits(rows, seen) {
    seen = seen || {};
    const bits = [];
    (rows || []).forEach((row) => {
      if (!row || typeof row !== 'object') return;
      const key = alleleDedupeKey(row);
      if (key && seen[key]) return;
      if (key) seen[key] = true;
      const raw = shownC(row);
      const cdot = (raw.match(/c\.[^\s/]+/) || [])[0] || raw;
      const protein = shownP(row);
      const tag = String(row.tag || 'HGMD').trim() || 'HGMD';
      let hgvs = cdot ? esc(cdot) : '';
      if (protein && protein !== cdot) hgvs += (hgvs ? ' / ' : '') + esc(protein);
      if (!hgvs) return;
      const pmids = [];
      (row.pmids || []).forEach((rawId) => {
        const id = String(rawId).replace(/\.0$/, '').trim();
        if (/^\d+$/.test(id) && pmids.indexOf(id) < 0) pmids.push(id);
      });
      const pmidHtml = pmids.map((id) => (
        '<a href="https://pubmed.ncbi.nlm.nih.gov/' + encodeURIComponent(id) + '/" target="_blank" rel="noopener">PMID ' + esc(id) + '</a>'
      )).join(', ');
      const alias = visibleAlias(row.alias);
      const acc = hgmdAccList(row).join(', ');
      const disease = hgmdDisease(row);
      const hgmdName = acc ? 'HGMD ' + esc(acc) : 'HGMD';
      bits.push(hgvs + ': ' + esc(tag) + ' (' + hgmdName + (disease ? ', ' + esc(disease) : '') + (pmidHtml ? ', ' + pmidHtml : '') + ')' + (alias ? ' ' + esc(alias) : ''));
    });
    return bits;
  }

  function bitsFromText(text) {
    return decodeHgvs(text).split(';').map((part) => {
      const cdot = (part.match(/c\.[^\s;/()]+/) || [])[0] || '';
      const protein = (part.match(/p\.[^\s;/()]+/) || [])[0] || '';
      const id = (part.match(/ClinVar\s+(\d+)|\[VID:\s*(\d+)\]/i) || []);
      const vid = id[1] || id[2] || '';
      const sig = (part.match(/\(([^)]*(?:pathogenic|benign|uncertain|conflicting)[^)]*)\)/i) || [])[1] || '';
      if (!cdot && !protein && !vid) return '';
      return alleleBit(cdot, protein, sig.trim(), vid);
    }).filter(Boolean);
  }

  function joinAlleles(name, bits) {
    const shown = bits.slice(0, 10);
    const extra = bits.length > 10 ? '; and ' + (bits.length - 10) + ' more' : '';
    return name + ': ' + shown.join('; ') + extra;
  }

  function summarizeClinVarBody(body, variantName, pd) {
    const lines = evidenceText(body).split('\n').map((line) => line.trim()).filter(Boolean);
    const kept = [];
    lines.forEach((line) => {
      if (/^This variant/i.test(line)) {
        const liveSig = String((pd && pd.clinvar_sig) || '').trim();
        const withLiveSig = (liveSig && !/not found/i.test(liveSig))
          ? line.replace(/^(This variant\s*[—–-]\s*)[\s\S]*?(?=\s*\(ClinVar\s+\d+)/i, '$1' + liveSig + ' ')
          : line;
        const clean = withLiveSig
          .replace(/^This variant\s*[—–-]\s*/i, (variantName ? variantName + ': ' : ''))
          .replace(/\s+/g, ' ')
          .replace(/\(\s+/g, '(')
          .replace(/\s+\)/g, ')')
          .replace(/\.\s*$/, '');
        kept.push(clean.replace(/ClinVar\s+(\d+)/g, (all, id) => (
          '<a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/' + id + '/" target="_blank" rel="noopener">ClinVar ' + id + '</a>'
        )));
        return;
      }
      const labeled = line.match(/^(Same nucleotide|Same amino acid(?: change| position)?|Nearby residue[^:]*):\s*(.*)$/i);
      if (!labeled) {
        if (/^Also reported as\b/i.test(line)) return;
        if (line.length < 180 && !/\[VID:|ClinVar\s+\d+/.test(line)) kept.push(line);
        return;
      }
      const name = labeled[1].replace(/\s+change$/i, '');
      let bits = [];
      if (/same nucleotide/i.test(name)) {
        bits = bitsFromRows([]
          .concat((pd && pd.alternate_alleles) || [])
          .concat((pd && pd.vus_alternate_alleles) || [])
          .concat((pd && pd.splice_junction_alleles) || [])
          .concat((pd && pd.splice_junction_vus_alleles) || []), pd, true)
          .concat(hgmdBits(pd && pd.hgmd_nucleotide_alternates));
      } else if (/same amino acid/i.test(name)) {
        const aaSeen = {};
        bits = bitsFromRows([]
          .concat((pd && pd.same_protein_position_alleles) || [])
          .concat((pd && pd.pm5_local_alleles) || []), pd, false, aaSeen)
          .concat(hgmdBits(pd && pd.hgmd_amino_acid_alternates, aaSeen));
      } else if (/nearby residue/i.test(name)) {
        bits = bitsFromRows((pd && pd.regional_hotspot) || [], pd, false);
      }
      if (!bits.length) bits = bitsFromText(labeled[2]);
      if (bits.length) {
        kept.push(joinAlleles(name, bits));
        return;
      }
      if (/:\s*none\b/i.test(line)) return;
      kept.push(line.replace(/\.\s*$/, ''));
    });
    function placeHgmdLine(title, rows, before) {
      const bits = hgmdBits(rows);
      if (!bits.length) return;
      if (kept.some((line) => line.toLowerCase().indexOf(title.toLowerCase()) === 0)) return;
      let at = kept.length;
      for (let i = 0; i < before.length; i += 1) {
        const idx = kept.findIndex((line) => before[i].test(line));
        if (idx >= 0) { at = idx; break; }
      }
      kept.splice(at, 0, joinAlleles(title, bits));
    }
    placeHgmdLine('Same nucleotide', pd && pd.hgmd_nucleotide_alternates, [/^Same amino acid/i, /^Nearby residue/i]);
    placeHgmdLine('Same amino acid', pd && pd.hgmd_amino_acid_alternates, [/^Nearby residue/i]);
    const sig = String((pd && pd.clinvar_sig) || '').trim();
    const vid = String((pd && pd.clinvar_rcv) || '').trim();
    const hasEntry = sig && vid && !/not found/i.test(sig);
    const joined = kept.filter((line) => !(hasEntry && /this variant is not in clinvar/i.test(line))).join('<br>');
    if (joined) return joined;
    return hasEntry ? '' : 'This variant is not in ClinVar.';
  }

  function isoformSummaryHtml(pd) {
    if (typeof CopyPasteBuilder !== 'undefined' && CopyPasteBuilder.competingIsoformSummaryHtml) {
      return CopyPasteBuilder.competingIsoformSummaryHtml(pd) || '';
    }
    return '';
  }

  function summarizeSpliceBody(body) {
    const text = evidenceText(body);
    const isoAt = text.search(/Isoform summary/i);
    if (isoAt >= 0) {
      const tail = text.slice(isoAt);
      const stop = tail.search(/\n\s*Product\s+1\s*\(|\n\s*Whole-exon-skip baseline|\n\s*SpliceAI signal:/i);
      const block = stop > 0 ? tail.slice(0, stop) : tail;
      const bullets = block.match(/Product\s+[12]:[^\n]+/g);
      if (bullets && bullets.length) return bullets.map((line) => line.trim()).join('<br>');
    }
    const starts = [];
    const re = /Product\s+(\d+)\b[^\n]{0,140}/gi;
    let match;
    while ((match = re.exec(text))) starts.push({ n: match[1], at: match.index, title: match[0] });
    if (!starts.length) {
      const short = text.split('\n').slice(0, 2).join(' ');
      return short.length > 320 ? short.slice(0, 300).trim() + '…' : short;
    }
    const lines = starts.map((start, index) => {
      const chunk = text.slice(start.at, starts[index + 1] ? starts[index + 1].at : start.at + 900);
      const name = start.title
        .replace(/^Product\s+\d+\s*/i, '')
        .replace(/^\([^)]*\)\s*[—:-]\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim();
      const frame = (chunk.match(/Frame:\s*([^\n.]+)/i) || [])[1];
      const nmd = (chunk.match(/\bNMD:\s*([^\n.]+)/i) || [])[1];
      const protein = (chunk.match(/(\d+(?:\.\d+)?%\s*C-terminal lost)/i) || [])[1];
      const geometry = (chunk.match(/Geometry:\s*([^\n]+)/i) || [])[1];
      let sentence = 'Product ' + start.n + ': ' + name.replace(/[.:]\s*$/, '');
      if (frame) sentence += '; ' + frame.trim();
      else if (geometry) {
        const geo = geometry.trim().replace(/\.\s*$/, '');
        sentence += '; ' + (geo.length > 180 ? geo.slice(0, 170).trim() + '…' : geo);
      }
      if (protein) sentence += '; ' + protein.trim();
      else if (nmd) sentence += '; NMD ' + nmd.trim();
      return sentence.replace(/\s+/g, ' ').replace(/\.\s*$/, '');
    });
    return lines.join('<br>');
  }

  function codingStartFromLabel(label) {
    const match = String(label || '').match(/c\.(-?\d+)/i);
    if (!match) return null;
    const value = Number(match[1]);
    return Number.isFinite(value) ? value : null;
  }

  /** Same count as the PVS1 sentence: c. before the next Met, with DM? called out. */
  function reinitUpstreamSentence(pd) {
    if (!pd || pd.nmd_escape !== true) return '';
    if (pd.met_reinitiation !== true && String(pd.consequence || '') !== 'start_lost') return '';
    const lost = Number(pd.nmd_escape_truncation_fraction);
    const nextMet = Number(pd.next_methionine_position);
    if (!Number.isFinite(lost) || lost <= 0 || lost > 0.1 || !Number.isFinite(nextMet) || nextMet <= 1) return '';
    const limit = (nextMet - 1) * 3 + 1;
    const hits = Array.isArray(pd.upstream_pathogenic_hits) ? pd.upstream_pathogenic_hits : [];
    let clinvar = 0;
    let hgmdDm = 0;
    let hgmdQuestionable = 0;
    hits.forEach((hit) => {
      if (!hit || typeof hit !== 'object') return;
      const start = codingStartFromLabel(hit.label || hit.hgvs_c || '');
      if (start == null || start < 1 || start >= limit) return;
      const source = String(hit.source || 'clinvar').toLowerCase();
      if (source === 'hgmd') {
        if (/DM\?/i.test(String(hit.label || ''))) hgmdQuestionable += 1;
        else hgmdDm += 1;
      } else clinvar += 1;
    });
    const plp = clinvar + hgmdDm;
    const hgmd = hgmdDm + hgmdQuestionable;
    const all = plp + hgmdQuestionable;
    if (!all) return '';
    const head = 'NMD is not predicted and ' + (lost * 100).toFixed(1) + '% of the protein is removed, which is under 10%. ';
    if (!hgmdQuestionable) {
      const parts = [clinvar ? clinvar + ' ClinVar' : null, hgmdDm ? hgmdDm + ' HGMD' : null].filter(Boolean);
      const split = parts.length ? ' (' + parts.join(', ') + ')' : '';
      return head + 'PVS1 uses ' + plp + ' upstream pathogenic or likely pathogenic variant' + (plp === 1 ? '' : 's') + ' before the next methionine' + split + '.';
    }
    const plpParts = [clinvar ? clinvar + ' ClinVar' : null, hgmdDm ? hgmdDm + ' HGMD' : null].filter(Boolean);
    const plpSplit = plpParts.length ? ' (' + plpParts.join(', ') + ')' : '';
    return head
      + 'Before the next methionine there are ' + all + ' catalogue variants (' + clinvar + ' ClinVar, ' + hgmd + ' HGMD). '
      + 'PVS1 uses the ' + plp + ' pathogenic or likely pathogenic variant' + (plp === 1 ? '' : 's') + plpSplit
      + '; ' + hgmdQuestionable + ' HGMD row' + (hgmdQuestionable === 1 ? ' is' : 's are') + ' DM?.';
  }

  function catalogueCount(text) {
    const matched = String(text || '').match(/Matched variants?\s*\((\d+)\)/i);
    if (matched) return matched[1];
    const n = countClinVarMentions(text);
    return n ? String(n) : '';
  }

  function summarizeClinicalBody(body) {
    const text = evidenceText(body);
    const scrambled = text.match(/scrambled C-terminus\s*\(aa\s*(\d+)\s*[–\-]\s*(\d+)/i);
    if (scrambled) {
      const lo = scrambled[1];
      const hi = scrambled[2];
      const cut = text.search(/\b(?:No ClinVar\/HGMD P\/LP after the new stop|ClinVar:\s*P\/LP variant\(s\) downstream|downstream of the novel PTC|P\/LP variants downstream)\b/i);
      const head = cut >= 0 ? text.slice(0, cut) : text;
      const tail = cut >= 0 ? text.slice(cut) : '';
      const n = catalogueCount(head) || '0';
      let line = n + ' ClinVar P/LP in the scrambled C-terminus (aa ' + lo + '–' + hi + ')';
      if (/No ClinVar\/HGMD P\/LP after the new stop/i.test(tail)) {
        line += '. No ClinVar/HGMD P/LP after the new stop';
      } else if (tail) {
        const dn = catalogueCount(tail);
        const after = tail.match(/(?:novel PTC \(aa|novel stop|after aa)\s*(\d+)/i);
        if (dn) {
          line += '. ' + dn + ' ClinVar P/LP after the new stop' + (after ? ' (after aa ' + after[1] + ')' : '');
        }
      }
      return line;
    }
    if (/deleted region/i.test(text)) {
      const where = text.match(/deleted region\s*\(([^)]+)\)/i);
      const badges = (text.match(/\[mechanism match\]|\[weak \/ different mechanism\]|\[overlap only\]/gi) || []).length;
      const n = badges || catalogueCount(text);
      const lead = n ? (n + ' P/LP inside the deleted region') : 'P/LP search inside the deleted region';
      return lead + (where ? ' (' + where[1].trim() + ')' : '');
    }
    const matched = text.match(/Matched variants?\s*\((\d+)\)/i);
    if (matched) {
      const n = matched[1];
      const insides = [...text.matchAll(/inside the ([^(\n<]{1,40})(?:\s*\(([^)]+)\))?/gi)];
      const inside = insides.find((hit) => hit[2] && !/local clinvar/i.test(hit[2])) || insides[0];
      if (inside) {
        const where = inside[1].trim();
        const detail = inside[2] && !/local clinvar/i.test(inside[2]) ? ' (' + inside[2].trim() + ')' : '';
        return n + ' ClinVar P/LP variants inside the ' + where + detail;
      }
      if (/upstream of (?:the )?next Met|upstream of re-init(?:iation)? boundary/i.test(text)) {
        const met = text.match(/protein position\s*(?:&lt;|<)\s*(\d+)/i);
        return n + ' ClinVar P/LP variants upstream of the next Met' + (met ? ' (before aa ' + met[1] + ')' : '');
      }
      const downstream = text.match(/downstream of [^.\n<]{0,80}/i);
      if (downstream) {
        return n + ' ClinVar P/LP variants ' + downstream[0].replace(/\s+/g, ' ').trim();
      }
      return n + ' ClinVar P/LP variants in this region';
    }
    if (/\[VID:|ClinVar\s+\d+/.test(text) && text.length > 280) {
      const n = countClinVarMentions(text);
      return n + ' ClinVar P/LP variants in this region';
    }
    return text
      .replace(/\bUniProt\b:[\s\S]*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** Saved runs store the old bullet list. Present it as evidence without a rerun. */
  function presentLogicEvidence(raw, pd) {
    const html = String(raw || '');
    if (!html) return '';
    const doc = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html');
    const nodes = doc.querySelectorAll('li').length
      ? [...doc.querySelectorAll('li')]
      : [...doc.querySelectorAll('.logic-evidence-item, .logic-evidence-lead')];
    const items = nodes.map((li) => {
      const bold = li.querySelector('strong, b');
      let label = '';
      if (bold && bold.parentElement && bold.parentElement.firstChild === bold) {
        label = bold.textContent.replace(/:\s*$/, '').trim();
        bold.remove();
      }
      if (li.classList && li.classList.contains('logic-evidence-lead')) {
        return { label: 'The Variant', body: li.innerHTML.trim() };
      }
      const labeled = li.querySelector('.logic-evidence-label');
      const boxed = li.querySelector('.logic-evidence-body');
      if (labeled && boxed) {
        return { label: labeled.textContent.trim() || label, body: boxed.innerHTML.trim() };
      }
      if (boxed) {
        return { label, body: boxed.innerHTML.trim() };
      }
      let body = li.innerHTML.replace(/^[\s:]+/, '').trim();
      if (!label && /^<a[^>]*>\s*UniProt\s*<\/a>\s*:/i.test(body)) {
        label = 'UniProt';
        body = body.replace(/^<a[^>]*>\s*UniProt\s*<\/a>\s*:/i, '').trim();
      } else if (!label && /^UniProt\s*:/i.test(body)) {
        label = 'UniProt';
        body = body.replace(/^UniProt\s*:/i, '').trim();
      }
      return { label, body };
    });
    if (!items.length) return html;
    const sig = String((pd && pd.clinvar_sig) || '').trim();
    const vid = String((pd && pd.clinvar_rcv) || '').trim();
    const hasEntry = sig && vid && !/not found/i.test(sig);
    if (hasEntry && !items.some((item) => item.label === 'ClinVar' || item.label === 'Allelic context')) {
      const variantAt = items.findIndex((item) => item.label === 'The Variant');
      items.splice(variantAt + 1, 0, {
        label: 'Allelic context',
        body: 'This variant — ' + esc(sig) + ' (<a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/' + encodeURIComponent(vid) + '/" target="_blank" rel="noopener">ClinVar ' + esc(vid) + '</a>)',
      });
    }
    const rankOf = (label) => {
      if (label === 'The Variant') return 0;
      if (label === 'ClinGen') return 1;
      if (label === 'ClinVar' || label === 'Allelic context') return 2;
      if (label === 'UniProt' || label === 'MetaDome' || label === 'MetaDome tolerance') return 3;
      if (label === 'Truncation & NMD') return 4;
      if (label === 'Splice' || label === 'Exon-edge base' || label === 'Splice products' || label === 'Computational splicing (SpliceAI)') return 5;
      if (label === 'Clinical context' || label === 'Hotspot') return 6;
      return 7;
    };
    const rank = (label) => rankOf(label);
    items.sort((a, b) => rank(a.label) - rank(b.label));
    items.forEach((item) => {
      if (item.label !== 'ClinVar' && item.label !== 'Allelic context' && item.label !== 'Allelic context (noncoding)') return;
      item.label = 'Allelic context';
      item.body = item.body
        .split(/<br\s*\/?>/i)
        .map((line) => line.trim())
        .filter((line) => line && !/: none\b/i.test(line) && !/Local ClinVar allelic scan/i.test(line))
        .map((line) => line
          .replace(/Same nucleotide change:/i, 'Same nucleotide:')
          .replace(/\[VID:\s*(\d+)\]/g, '(ClinVar $1)'))
        .join('<br>');
    });
    const merged = [];
    items.forEach((item) => {
      const prev = merged[merged.length - 1];
      if (prev && prev.label === 'Allelic context' && item.label === 'Allelic context') {
        prev.body = prev.body + '<br>' + item.body;
      } else {
        merged.push(item);
      }
    });
    const leadPlain = evidenceText((merged.find((item) => item.label === 'The Variant') || {}).body || '');
    const gene = String((pd && (pd.gene_symbol || pd.gene)) || '').trim();
    const cdot = String((pd && (pd.hgvs_c || pd.c_dot)) || '').trim();
    const fromLead = leadPlain.match(/^(\S+\s+c\.\S+?)(?:\s|→|$)/);
    const variantName = (gene && cdot) ? (gene + ' ' + cdot) : (fromLead ? fromLead[1] : '');
    const reinitLine = reinitUpstreamSentence(pd);
    const blocks = merged.map((item) => {
      let label = item.label;
      let body = item.body;
      if (label === 'MetaDome tolerance' || label === 'MetaDome') {
        label = 'MetaDome';
        body = body.replace(/\s*Lower sw_dn_ds = more missense-intolerant \(complements UniProt domain names\)\.?/i, '');
        body = body.replace(/^(?:<a[^>]*>\s*)?MetaDome(?:\s*<\/a>)?\s*:\s*/i, '');
      }
      if (label === 'ClinGen') {
        body = body.replace(/:\s*not in local ClinGen curation list\.?/i, ' is not in the ClinGen haploinsufficiency list.');
        if (clingenHaploScoreInt(pd && pd.clingen_haplo_score) === 3 && !/loss of function/i.test(evidenceText(body))) {
          body = body.replace(/haploinsufficiency score\s+3\b/i, 'haploinsufficiency score 3 (loss of function)');
        }
      }
      if (label === 'Allelic context') {
        body = summarizeClinVarBody(body, variantName, pd);
        if (!evidenceText(body)) return '';
      }
      if (label === 'Exon-edge base') {
        label = 'Splice';
      } else if (label === 'Splice products' || label === 'Computational splicing (SpliceAI)') {
        label = 'Splice';
        const iso = isoformSummaryHtml(pd);
        if (iso && !/Isoform summary/i.test(body)) body = iso + '<br><br>' + body;
        body = summarizeSpliceBody(body);
      }
      if (label === 'Truncation & NMD' && reinitLine) {
        const lead = (evidenceText(body).match(/5[′'] re-initiation:[^\n]+/i) || [])[0];
        body = (lead ? lead.trim().replace(/\.\s*$/, '') + '<br>' : '') + reinitLine;
      }
      if (label === 'Clinical context') {
        if (reinitLine) return '';
        const lost = Number(pd && pd.nmd_escape_truncation_fraction);
        if (Number.isFinite(lost) && lost > 0.10) return '';
        body = summarizeClinicalBody(body);
      }
      if (label === 'UniProt') {
        body = evidenceText(body).replace(/\s+/g, ' ');
        if (body.length > 480) body = body.slice(0, 460).trim() + '…';
      }
      body = stripEndPeriods(body);
      if (label === 'The Variant') {
        return "<p class='logic-evidence-lead'>" + body + '</p>';
      }
      return (
        "<div class='logic-evidence-item'>"
        + (label ? "<div class='logic-evidence-label'>" + esc(label) + '</div>' : '')
        + "<div class='logic-evidence-body'>" + body + '</div></div>'
      );
    });
    return "<div class='logic-evidence'>" + blocks.join('') + '</div>';
  }

  /** Strip ClinVar/HGMD catalogues appended to nmd_math (shown under P/LP pills). */
  function stripNmdMathCatalogue(nmdMath) {
    let s = String(nmdMath || '').trim();
    if (!s) return '';
    s = s.replace(/<br\s*\/?>\s*<br\s*\/?>\s*<span[^>]*>\s*ClinVar P\/LP.*/is, '');
    s = s.replace(/ClinVar P\/LP(?: and HGMD catalogue)? variants.*/is, '');
    return s.trim().replace(/[;, ]+$/, '');
  }

  function isTruncatingConsequence(pd) {
    const c = pd.original_consequence || pd.consequence || '';
    return (
      c.includes('nonsense')
      || c.includes('frameshift')
      || c.includes('stop_lost')
      || c === 'start_lost'
      || pd.protein_extension
      || pd.is_splice_frameshift
      || pd.splice_is_in_frame === false
    );
  }

  // Coding LOF owns Product 1. SpliceAI cryptic / exon-skip is Product 2 unless
  // the HGVS is a real junction (c.N+/-k) or start loss is the first-exon skip.
  function codingLofOwnsPrimaryProduct(pd) {
    if (!pd) return false;
    if (pd.exonic_indel_frameshift_primary) return true;
    if (pd.start_lost_via_first_coding_exon_skip) return false;
    const c = String(pd.consequence || '').toLowerCase();
    const cDot = String(pd.c_dot || '');
    if (/c\.-?\d+[+-]\d/.test(cDot.replace(/\s+/g, ''))) return false;
    if (pd.exon_internal_cryptic_secondary || pd.splice_site_overlap_secondary) {
      if (
        c.includes('nonsense')
        || c.includes('stop_gain')
        || c.includes('frameshift')
        || c.includes('inframe')
        || c.includes('stop_lost')
        || c.includes('start_lost')
        || (pd.inframe_coding_outcome && pd.inframe_coding_outcome.kind)
      ) {
        return true;
      }
    }
    return false;
  }

  function plainCodingInframe(pd) {
    if (!codingLofOwnsPrimaryProduct(pd)) return false;
    const c = String(pd.consequence || '').toLowerCase();
    const info = pd.inframe_coding_outcome;
    const inframe = c.includes('inframe') || (info && info.kind);
    if (!inframe) return false;
    if (info && info.has_ptc) return false;
    const hp = String(pd.hgvs_p || '');
    if (/fs/i.test(hp)) return false;
    if ((/Ter|\*/i.test(hp)) && /delins|ins/i.test(hp)) return false;
    return true;
  }

  function resolveCodingNonsenseStop(pd) {
    if (!codingLofOwnsPrimaryProduct(pd)) return null;
    const c = String(pd.consequence || '').toLowerCase();
    const hp = String(pd.hgvs_p || '');
    let stop = 0;
    let label = hp;
    const ter = hp.match(/p\.(?:([A-Z][a-z]{2})(\d+)(?:\*|Ter)|([A-Z*])(\d+)\*)/i);
    if (ter && (c.includes('nonsense') || c.includes('stop_gain') || !c.includes('frameshift'))) {
      stop = parseInt(ter[2] || ter[4], 10);
    }
    if (!stop && pd.inframe_coding_outcome && pd.inframe_coding_outcome.has_ptc) {
      stop = parseInt(pd.inframe_coding_outcome.start_pos, 10);
    }
    if (!stop) return null;
    if (c.includes('frameshift')) return null;
    const plen = Number(pd.protein_length);
    let frac = null;
    if (Number.isFinite(plen) && plen > 0 && stop > 0 && stop <= plen) {
      frac = 1 - (stop / plen);
    }
    return { stop: stop, frac: frac, plen: plen, label: label };
  }

  // Coding indel frameshift PTC (p.Asp27AlafsTer18 → onset 27, stop 44).
  // Percent and stop come from HGVS, never from a splice junction or exon-skip PTC.
  function resolveCodingFsTer(pd) {
    if (!pd) return null;
    const c = String(pd.consequence || '').toLowerCase();
    const ownsFs = pd.exonic_indel_frameshift_primary || (codingLofOwnsPrimaryProduct(pd) && c.includes('frameshift'));
    if (!ownsFs) return null;
    const m = String(pd.hgvs_p || '').match(
      /p\.([A-Z][a-z]{2}|[A-Z*])(\d+)(?:[A-Z][a-z]{2}|[A-Z])?fs(?:Ter|\*)(\d+)/i
    );
    if (!m) return null;
    const onset = parseInt(m[2], 10);
    const n = parseInt(m[3], 10);
    if (!onset || !n) return null;
    const stop = onset + n - 1;
    const plen = Number(pd.protein_length);
    let frac = null;
    if (Number.isFinite(plen) && plen > 0 && stop > 0) {
      if (stop > plen) {
        const product = stop - 1;
        frac = product > plen ? -((product - plen) / plen) : 0;
      } else {
        frac = 1 - (stop / plen);
      }
    }
    return { aa: m[1], onset: onset, n: n, stop: stop, frac: frac, plen: plen };
  }

  function clingenHaploScorePresent(score) {
    const s = score == null ? '' : String(score).trim();
    return s !== '' && s.toUpperCase() !== 'N/A';
  }

  function clingenHaploScoreInt(score) {
    const s = score == null ? '' : String(score).trim();
    if (!s || s.toUpperCase() === 'N/A') return null;
    const n = parseInt(s, 10);
    return Number.isFinite(n) ? n : null;
  }

  function truncatingPlpPillBit(pd) {
    const ev = pd && pd.lof_mechanism_evidence;
    if (!ev || typeof ev !== 'object') return '';
    const count = ev.truncating_plp_count_display
      || (ev.truncating_plp_count == null ? 'unavailable' : String(ev.truncating_plp_count));
    const source = String(ev.source_display || '').trim();
    const support = String(ev.support || 'No').trim() || 'No';
    const link = String((pd && pd.clinvar_gene_truncating_plp_link) || '').trim();
    const countHtml = (link && count !== 'unavailable')
      ? '<a href="' + esc(link) + '" target="_blank" rel="noopener" style="color:inherit; text-decoration:underline;">' + esc(String(count)) + '</a>'
      : esc(String(count));
    const sourceBit = source && source !== 'unavailable' ? ' (' + esc(source) + ')' : '';
    return ' · Truncating P/LP: <strong>' + countHtml + sourceBit + '</strong> · LOF support: <strong>' + esc(support) + '</strong>';
  }

  function buildClinGenPill(pd) {
    const link = pd.clingen_link || '';
    const truncBit = truncatingPlpPillBit(pd);
    if (!pd.has_clingen || !link) {
      return (
        '<span class="data-pill" style="border-color: rgba(255,255,255,0.2); background: rgba(255, 255, 255, 0.05); color: #e2e8f0;">' +
        'ClinGen Curation: <strong>N/A</strong>' + truncBit + '</span>'
      );
    }
    const viewLink =
      '<a href="' + esc(link) + '" target="_blank" style="color:#60a5fa; text-decoration: underline;">View</a>';
    const pillOpen =
      '<span class="data-pill" style="border-color: #60a5fa; background: rgba(59, 130, 246, 0.1); color: #60a5fa;">ClinGen Curation: <strong>';
    if (clingenHaploScorePresent(pd.clingen_haplo_score)) {
      const lof = clingenHaploScoreInt(pd.clingen_haplo_score) === 3 ? ' · LOF' : '';
      return pillOpen + 'Haplo Score ' + esc(pd.clingen_haplo_score) + lof + ' (' + viewLink + ')</strong>' + truncBit + '</span>';
    }
    return pillOpen + 'Curated gene (' + viewLink + ')</strong>' + truncBit + '</span>';
  }

  function buildNoncodingCurationHtml(pd) {
    if (!pd || !pd.noncoding_track) return '';
    const links = pd.noncoding_clinvar_search_links || {};
    const checklist = pd.noncoding_curation_checklist || [];
    const neighbors = pd.noncoding_clinvar_neighbors || [];
    const region = pd.noncoding_critical_region;
    const inCrit = pd.noncoding_in_critical_region;
    const kind = (pd.hgvs_dna_kind || 'n').toUpperCase();

    let regionHtml = '';
    if (region) {
      const tag = inCrit
        ? '<strong style="color:#34d399;">inside critical region</strong>'
        : '<strong style="color:#fbbf24;">outside critical region</strong>';
      const pmid = region.pmid
        ? ` <span style="opacity:0.85;">(PMID ${esc(region.pmid)})</span>`
        : '';
      regionHtml =
        `<div style="margin:6px 0 8px;font-size:0.9em;color:#e2e8f0;">` +
        `${esc(region.label || 'Critical region')}${pmid}: ${tag}</div>`;
    }

    const mark = { done: '✓', todo: '☐', na: '–' };
    let listHtml = '';
    if (checklist.length) {
      listHtml =
        '<ul style="margin:4px 0 8px 1.1em;padding:0;font-size:0.88em;line-height:1.45;color:#e2e8f0;">' +
        checklist
          .map((it) => {
            const m = mark[it.status] || '☐';
            return `<li><b>${m}</b> ${esc(it.text || '')}</li>`;
          })
          .join('') +
        '</ul>';
    }

    const linkDefs = [
      ['allele', 'This n. allele'],
      ['gene_plp', 'Gene P/LP'],
      ['gene_all', 'All gene'],
      ['critical_region', 'Critical region'],
      ['this_vid', 'This VID'],
    ];
    const linkPills = linkDefs
      .filter(([k]) => links[k])
      .map(
        ([k, label]) =>
          `<span class="data-pill"><a href="${esc(links[k])}" target="_blank" rel="noopener" style="color:#93c5fd;text-decoration:underline;">${esc(label)}</a></span>`
      )
      .join('');

    let neighborHtml = '';
    if (neighbors.length) {
      const rows = neighbors
        .slice(0, 8)
        .map((h) => {
          const lab = esc(h.hgvs || `pos ${h.pos || '?'}`);
          const sig = esc(h.significance || 'P/LP');
          const vid = esc(h.vid || '?');
          const href = esc(h.link || `https://www.ncbi.nlm.nih.gov/clinvar/variation/${h.vid}/`);
          const crit = h.in_critical_region ? ' <span style="color:#34d399;">[critical]</span>' : '';
          return `${lab} (${sig})${crit} <a href="${href}" target="_blank" style="color:#fbbf24;text-decoration:underline;">[VID ${vid}]</a>`;
        })
        .join('<br>');
      neighborHtml =
        `<div style="margin-top:8px;font-size:0.88em;color:#e2e8f0;line-height:1.55;"><strong>Nearby ClinVar P/LP:</strong><br>${rows}</div>`;
    } else {
      neighborHtml =
        '<div style="margin-top:6px;font-size:0.85em;color:#94a3b8;">Nearby ClinVar P/LP in scanned window: none (or VCF unavailable).</div>';
    }

    return `
<section class="eval-section" style="border-color: rgba(56, 189, 248, 0.35); background: rgba(14, 165, 233, 0.06);">
  <h3 class="eval-section-title" style="color:#7dd3fc;border-bottom-color: rgba(56,189,248,0.25);">Noncoding RNA curation (${esc(kind)}.)</h3>
  <div style="font-size:0.9em;color:#cbd5e1;margin-bottom:6px;">
    Use RNA structure, ClinVar <code>n.</code>, genomes AF, inheritance, and phenotype — not p./REVEL/NMD.
  </div>
  ${regionHtml}
  ${listHtml}
  <div class="eval-pill-row" style="margin-top:4px;">${linkPills}</div>
  ${neighborHtml}
</section>`;
  }

  function buildLocalClinvarScanPill(pd) {
    if (!pd || !pd.local_clinvar_scan_performed) return '';
    const nm = esc((pd.transcript || '').trim() || 'your NM');
    const txBase = esc(((pd.transcript || '').trim().replace(/\.\d+$/, '') || 'transcript'));
    const hits = pd.local_clinvar_hits_on_transcript;
    const ctx = pd.local_clinvar_context_count;
    const note = esc(pd.local_clinvar_scan_note || '');
    const titleAttr = note ? ' title="' + note + '"' : '';

    const ownVariation = String((pd && pd.clinvar_rcv) || '').trim();
    const ownSig = String((pd && pd.clinvar_sig) || '').trim();
    if (/^\d+$/.test(ownVariation) && ownSig && !/not found/i.test(ownSig)) return '';
    if (pd.local_clinvar_hits_on_transcript > 0 && pd.local_clinvar_context_count === 0) {
      return (
        '<div class="eval-allele-wide"><span class="data-pill" style="border-color: #fbbf24; background: rgba(251, 191, 36, 0.15); color: #fcd34d; display: block; max-width: fit-content;"' +
        titleAttr +
        '>⚠️ ClinVar allelic scan: <strong>P/LP on ' + nm + ' but none classified</strong><br>' +
        '<span style="font-size:11px;font-weight:normal;opacity:0.9;margin-top:4px;display:inline-block;line-height:1.5;">' +
        hits + ' transcript-named P/LP — please flag for engine review.</span></span></div>'
      );
    }

    if (pd.local_clinvar_used_hgvs_fallback) {
      return (
        '<div class="eval-allele-wide"><span class="data-pill" style="border-color: #38bdf8; background: rgba(56, 189, 248, 0.14); color: #7dd3fc; display: block; max-width: fit-content;"' +
        titleAttr +
        '>ℹ️ ClinVar allelic scan: <strong>HGVS fallback on ' + nm + '</strong><br>' +
        '<span style="font-size:11px;font-weight:normal;opacity:0.9;margin-top:4px;display:inline-block;line-height:1.5;">' +
        hits + ' P/LP name this transcript; MyVariant snpeff had 0 on ' + txBase + '.' +
        (ctx > 0 ? ' Used ' + ctx + ' for same-aa / regional context.' : '') +
        '</span></span></div>'
      );
    }

    return (
      '<div class="eval-allele-wide"><span class="data-pill" style="border-color: rgba(255,255,255,0.15); background: rgba(255,255,255,0.04); color: #cbd5e1; display: block; max-width: fit-content;"' +
      titleAttr +
      '>ClinVar allelic scan: <strong>' + hits + ' P/LP on ' + nm + '</strong>' +
      (ctx > 0 ? ' · ' + ctx + ' used for context' : '') +
      '</span></div>'
    );
  }

  // 3-letter → 1-letter amino-acid code (HGVS p.) so we can render
  // "p.Ala71fsTer6 (p.A71fs*6)" alongside the panel's standard 3-letter form.
  const _AA3_TO_1 = {
    Ala: 'A', Arg: 'R', Asn: 'N', Asp: 'D', Cys: 'C',
    Gln: 'Q', Glu: 'E', Gly: 'G', His: 'H', Ile: 'I',
    Leu: 'L', Lys: 'K', Met: 'M', Phe: 'F', Pro: 'P',
    Ser: 'S', Thr: 'T', Trp: 'W', Tyr: 'Y', Val: 'V',
    Sec: 'U', Pyl: 'O', Asx: 'B', Glx: 'Z', Xle: 'J',
    Xaa: 'X', Ter: '*'
  };
  function hgvsP3to1(label) {
    if (!label) return '';
    let s = String(label);
    // Drop a leading "p." so we can re-add it cleanly.
    s = s.replace(/^p\./, '');
    // Replace each 3-letter code (case-insensitive) with its 1-letter form.
    s = s.replace(/([A-Z][a-z]{2})/g, function (m) {
      const k = m.charAt(0).toUpperCase() + m.slice(1).toLowerCase();
      return Object.prototype.hasOwnProperty.call(_AA3_TO_1, k) ? _AA3_TO_1[k] : m;
    });
    // Ter -> * already handled above; also normalize "fsTer" -> "fs*" for the
    // common short clinical form even when Ter wasn't matched as 3-letter.
    s = s.replace(/Ter/g, '*');
    return 'p.' + s;
  }

  /** Same markdown/PMID formatting as the review literature sections */
  function formatLiteratureSummaryHtml(raw) {
    if (raw == null || raw === '') return '';
    return String(raw)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.*?)\*/g, '<em>$1</em>')
      .replace(/\n/g, '<br>')
      .replace(/- (.*?)<br>/g, '<li style="margin-left:20px;">$1</li>')
      .replace(
        /PMID[^\d]*(\d+)/gi,
        'PMID: <a href="https://pubmed.ncbi.nlm.nih.gov/$1/" target="_blank" rel="noopener" style="color:#60a5fa;text-decoration:underline;">$1</a>'
      );
  }

  /** What /api/summarize_literature instructs Gemini to report (OUTPUT STYLE in app_v11). */
  function clinicalLiteratureSpecHtml() {
    return `<details class="lit-review-spec">
  <summary>What this clinical review reports</summary>
  <p class="lit-review-spec-lead">For each paper that describes patients with <strong>this exact variant</strong>, one line starting with <code>PMID …:</code> including:</p>
  <ul>
    <li><strong>Mutation</strong> — gene + HGVSc (and p. if the paper states it)</li>
    <li><strong>Patients</strong> — how many probands/carriers with this allele (or &ldquo;unclear&rdquo;)</li>
    <li><strong>Disorder</strong> — phenotype / disease name(s) attributed in that paper</li>
    <li><strong>Inheritance</strong> — de novo, familial/inherited, unclear, or mixed</li>
    <li><strong>Affected relatives</strong> — who carries the allele if inherited (or &ldquo;not stated&rdquo;)</li>
  </ul>
  <p class="lit-review-spec-note">Literature download searches <strong>gene + HGVSc</strong> and <strong>gene + p.</strong> (primary and ClinVar alternate transcripts on the same VID). Papers without this allele and without supplemental variant lists are omitted. Supplement-only cases show a ⚠️ supplemental-files alert instead.</p>
</details>`;
  }

  function isNoClinicalPatientsSummary(summary) {
    return /^Papers downloaded but no patients with variants in publications\.?$/i.test(
      String(summary || '').trim(),
    );
  }

  function clinicalLiteratureNoPatientsNote() {
    return `<p class="lit-review-spec-note lit-review-no-patients">
  <strong>What this result means:</strong> PDFs were downloaded and read, but <em>none</em> described a patient or carrier with
  <strong>this exact variant</strong> (your curated HGVSc, alternate isoforms, or p. forms). Papers that only discuss other
  alleles in the same gene are omitted. If authors place variant lists only in supplementary tables, you would see a
  ⚠️ supplemental-files alert instead of this message — check the downloaded folder for Excel/CSV supplements.
</p>`;
  }

  function literatureReviewSection(title, titleColor, borderColor, bgColor, summary, specHtml) {
    const body = formatLiteratureSummaryHtml(summary);
    const noPatients = isNoClinicalPatientsSummary(summary) ? clinicalLiteratureNoPatientsNote() : '';
    return `<section class="eval-section lit-review-section" style="border-color: ${borderColor}; background: ${bgColor};">
  <h3 class="eval-section-title" style="color:${titleColor};border-bottom-color:${borderColor};">${title}</h3>
  ${specHtml || ''}
  <div class="lit-review-body">${body}</div>
  ${noPatients}
</section>`;
  }

  function spliceInSilicoSourceLabel(pd) {
    if (!pd) return '';
    const hasSai = pd.spliceai_ds_ag !== undefined && pd.spliceai_ds_dg !== undefined;
    const hasPang = pd.pangolin_ds_sg !== undefined && pd.pangolin_ds_sl !== undefined;
    if (hasSai || hasPang) {
      const src = pd.spliceai_in_silico_source;
      if (src === 'emedgene') {
        return '<span class="eval-section-source" title="SpliceAI delta scores and Δbp supplied with the variant">Provided</span>';
      }
      if (src === 'emedgene+broad') {
        return '<span class="eval-section-source" title="SpliceAI Δ scores supplied with the variant; Δbp offsets from Broad API">Provided + Broad</span>';
      }
      if (src === 'broad') {
        return '<span class="eval-section-source" title="SpliceAI and Pangolin via Broad Institute API">Broad API</span>';
      }
      // Legacy saved runs (before spliceai_in_silico_source)
      if (pd.spliceai_emg_full_fallback || (pd.spliceai_from_emg && pd.splice_api_error)) {
        return '<span class="eval-section-source" title="SpliceAI scores supplied with the variant">Provided</span>';
      }
      if (pd.spliceai_from_emg) {
        if (pd.spliceai_emg_ds_pending_broad_dp || pd.spliceai_fetched) {
          return '<span class="eval-section-source" title="SpliceAI Δ scores supplied with the variant; Δbp from Broad API">Provided + Broad</span>';
        }
        return '<span class="eval-section-source" title="SpliceAI scores supplied with the variant">Provided</span>';
      }
      return '<span class="eval-section-source" title="SpliceAI and Pangolin via Broad Institute API">Broad API</span>';
    }
    if (pd.splice_api_error) {
      return '<span class="eval-section-source" title="In silico splice predictors could not be loaded">Unavailable</span>';
    }
    return '';
  }

  function stripHtmlForCopy(s) {
        if (s == null) return '';
        let t = String(s);
        t = t.replace(/<\s*br\s*\/?\s*>\s*<\s*br\s*\/?\s*>/gi, '\n\n');
        t = t.replace(/<\s*br\s*\/?\s*>/gi, '\n');
        const tmp = document.createElement('div');
        tmp.innerHTML = t;
        const decoded = tmp.textContent || tmp.innerText || '';
        const lines = decoded.split('\n').map(line => line.replace(/[ \t]+/g, ' ').trim());
        const out = [];
        let blank = 0;
        for (const line of lines) {
    if (line) {
        out.push(line);
        blank = 0;
    } else {
        if (blank === 0 && out.length) out.push('');
        blank++;
    }
        }
        while (out.length && out[out.length - 1] === '') out.pop();
        return out.join('\n');
  }

  function renderClassifierParsedPanel(res) {
    const pd = res.parsed_data || {};
    if (!pd || !Object.keys(pd).length) return { html: '<p class="muted">No parsed data in saved run.</p>', copyText: '' };

let exonPill = '';
const vExon = res.parsed_data.variant_exon ?? res.parsed_data.snpeff_exon_rank;
const nmdTotal = res.parsed_data.nmd_exon_total ?? res.parsed_data.snpeff_exon_total ?? res.parsed_data.mrna_exon_total;
if (vExon && nmdTotal) {
    let pExon = res.parsed_data.snpeff_exon_rank;
    let total = nmdTotal;

    if (vExon !== pExon) {
        exonPill = `<span class="data-pill" style="border-color: rgba(255,255,255,0.2); background: rgba(59, 130, 246, 0.1); color: #93c5fd;">Exon: <strong>${vExon}/${total}</strong> <span style="margin-left: 6px; font-style: italic; color: #bfdbfe;">(PTC in Exon ${pExon}/${total})</span></span>`;
    } else if (pExon === total) {
        exonPill = `<span class="data-pill" style="border-color: rgba(255,255,255,0.2); background: rgba(59, 130, 246, 0.1); color: #93c5fd;">Exon: <strong>${vExon}/${total}</strong> <span style="margin-left: 6px; font-style: italic; color: #bfdbfe;">(Final Exon)</span></span>`;
    } else if (res.parsed_data.nmd_exon_distance !== undefined && res.parsed_data.nmd_exon_distance !== null) {
        exonPill = `<span class="data-pill" style="border-color: rgba(255,255,255,0.2); background: rgba(59, 130, 246, 0.1); color: #93c5fd;">Exon: <strong>${vExon}/${total}</strong> <span style="margin-left: 6px; font-style: italic; color: #bfdbfe;">(${res.parsed_data.nmd_exon_distance}nt to junction)</span></span>`;
    } else {
        exonPill = `<span class="data-pill" style="border-color: rgba(255,255,255,0.2); background: rgba(255, 255, 255, 0.05); color: #e2e8f0;">Exon: <strong>${vExon}/${total}</strong></span>`;
    }
}

let nmdPill = '';
const csq = res.parsed_data.original_consequence || res.parsed_data.consequence || '';
const codingOwnsPrimary = codingLofOwnsPrimaryProduct(res.parsed_data);
const codingPlainInframe = plainCodingInframe(res.parsed_data);
if (codingPlainInframe) {
    const inframeTip = (res.parsed_data.inframe_coding_outcome && res.parsed_data.inframe_coding_outcome.verdict_short)
        || 'No PTC; NMD does not apply. Reading frame preserved → native stop codon retained, transcript stable.';
    nmdPill = `<span class="data-pill" title="${esc(inframeTip)}" style="border-color: rgba(125, 211, 252, 0.5); color: #bae6fd; background: rgba(56, 189, 248, 0.08);">NMD: <strong style="color:#bae6fd;">No PTC; NMD does not apply</strong></span>`;
} else if (!codingOwnsPrimary && res.parsed_data.cryptic_natural_stop_preserved) {
    nmdPill = `<span class="data-pill" title="No premature termination codon — the cryptic splice is in-frame and the native stop codon is preserved (just shifted by N/3 codons). NMD requires a PTC, so it is not applicable here." style="border-color: rgba(125, 211, 252, 0.5); color: #bae6fd; background: rgba(56, 189, 248, 0.08);">NMD: <strong style="color:#bae6fd;">N/A (no PTC)</strong></span>`;
} else if (csq.includes('nonsense') || csq.includes('stop_gain') || csq.includes('frameshift') || csq.includes('stop_lost') || String(res.parsed_data.consequence || '').includes('stop_lost') || res.parsed_data.stop_lost_extension || (!codingOwnsPrimary && (res.parsed_data.is_splice_frameshift || res.parsed_data.splice_is_in_frame === false)) || csq === 'start_lost' || String(res.parsed_data.consequence || '') === 'start_lost' || (res.parsed_data.inframe_coding_outcome && res.parsed_data.inframe_coding_outcome.has_ptc)) {
    const nmdPredicted = !res.parsed_data.nmd_escape;
    const nmdTip = esc(res.parsed_data.nmd_decision_basis || (
        nmdPredicted
            ? 'Transcript predicted to undergo NMD-mediated decay.'
            : 'Transcript escapes NMD (last-exon or penultimate junction rule). Truncation % is shown separately.'
    ));
    const nmdStyle = nmdPredicted
        ? 'border-color: #fca5a5; color: #fca5a5; background: rgba(239, 68, 68, 0.1);'
        : 'border-color: #fcd34d; color: #fde68a; background: rgba(251, 191, 36, 0.10);';
    const nmdStrong = nmdPredicted ? '#fca5a5' : '#fde68a';
    const nmdLabel = nmdPredicted ? 'Predicted' : 'Escaped';
    nmdPill = `<span class="data-pill" title="${nmdTip}" style="${nmdStyle}">NMD: <strong style="color: ${nmdStrong};">${nmdLabel}</strong></span>`;
}

let inframePreservedPill = '';
if (!codingOwnsPrimary && res.parsed_data.cryptic_natural_stop_preserved) {
    const aaChange = res.parsed_data.cryptic_net_aa_change || '';
    const stopAa = res.parsed_data.cryptic_preserved_stop_aa_pos;
    const insBp = (res.parsed_data.cryptic_inserted_cdna || '').length;
    const insTxt = insBp > 0 ? ` ${insBp} nt insert` : '';
    const stopTxt = stopAa ? `; native stop preserved at p.Ter${stopAa}` : '';
    const aaTxt = aaChange ? ` (${aaChange} aa)` : '';
    inframePreservedPill = `<span class="data-pill" title="In-frame cryptic splice that does NOT truncate the protein. The native terminator is just shifted by N/3 codons, not lost. NMD pathway does not apply." style="border-color: #fcd34d; color: #fde68a; background: rgba(251, 191, 36, 0.10);">In-frame splice insert${aaTxt}: <strong style="color: #fde68a;">no truncation${insTxt}${stopTxt}</strong></span>`;
}

let truncPill = '';
let truncSkipIsoLbl = '';
const codingFsLock = resolveCodingFsTer(res.parsed_data);
const codingNonsenseLock = resolveCodingNonsenseStop(res.parsed_data);
const _crypticGain = res.parsed_data.cryptic_gain_outcome || {};
const _crypticStop = Number(_crypticGain.new_stop_aa);
const _crypticFrac = Number(_crypticGain.truncation_fraction);
const crypticStoleStop = codingOwnsPrimary && Number.isFinite(_crypticStop) && _crypticStop > 0
    && Number(res.parsed_data.novel_stop_aa) === _crypticStop;
if (codingFsLock || codingNonsenseLock || codingOwnsPrimary) {
    truncSkipIsoLbl = '';
    inframePreservedPill = '';
} else if (res.parsed_data.spliceai_competing_splice_isoforms && res.parsed_data.exon_skip_oof_ptc_aa != null) {
    truncSkipIsoLbl = ' <span style="color:#94a3b8;font-weight:600;font-size:0.82em;">(whole-exon skip isoform)</span>';
}
const _truncFracRaw = Number(res.parsed_data.nmd_escape_truncation_fraction);
const _pLenForExt = Number(res.parsed_data.protein_length);
const _novelStopForExt = crypticStoleStop ? NaN : Number(res.parsed_data.novel_stop_aa);
const _pastNativeStop = (
    Number.isFinite(_pLenForExt) && _pLenForExt > 0
    && Number.isFinite(_novelStopForExt) && _novelStopForExt > _pLenForExt
);
const _absurdExtFrac = Number.isFinite(_truncFracRaw) && _truncFracRaw <= -5;
// A stop past the WT terminus is an extension even when a saved run stored the
// percent as a positive "loss" fraction or left the shift at 0.
const _isFsExtension = (
    !res.parsed_data.cryptic_natural_stop_preserved
    && _pastNativeStop
    && !_absurdExtFrac
    && isTruncatingConsequence(res.parsed_data)
);
const _stopLostUnknown = (
    String(res.parsed_data.consequence || '').indexOf('stop_lost') >= 0
    && !!res.parsed_data.protein_extension
    && !(Number.isFinite(_novelStopForExt) && Number.isFinite(_pLenForExt) && _novelStopForExt > _pLenForExt)
);
if (codingPlainInframe) {
    truncPill = '';
} else if (codingNonsenseLock && codingNonsenseLock.frac != null && codingNonsenseLock.frac > 0) {
    const pct = (codingNonsenseLock.frac * 100).toFixed(1);
    const showStop = `stop ${codingNonsenseLock.stop} / ${codingNonsenseLock.plen}`;
    const ptcLabel = codingNonsenseLock.label || res.parsed_data.hgvs_p || '';
    const ptcSuffix = ptcLabel
        ? ` &middot; <span style="color:#fca5a5;background:rgba(239,68,68,0.12);padding:1px 6px;border-radius:3px;font-weight:600;">${esc(ptcLabel)}</span>`
        : '';
    truncPill = `<span class="data-pill" style="border-color: #fca5a5; color: #fca5a5; background: rgba(239, 68, 68, 0.1);">Truncated: <strong style="color: #fca5a5;">${pct}% (${showStop})</strong>${ptcSuffix}</span>`;
} else if (codingFsLock && codingFsLock.frac != null && codingFsLock.frac > 0 && codingFsLock.stop <= codingFsLock.plen) {
    const pct = (codingFsLock.frac * 100).toFixed(1);
    const showStop = `${codingFsLock.aa}${codingFsLock.onset} → stop ${codingFsLock.stop} (fsTer${codingFsLock.n}) / ${codingFsLock.plen}`;
    const ptcLabel = res.parsed_data.hgvs_p || '';
    const ptcSuffix = ptcLabel
        ? ` &middot; <span style="color:#fca5a5;background:rgba(239,68,68,0.12);padding:1px 6px;border-radius:3px;font-weight:600;">${esc(ptcLabel)}</span>`
        : '';
    truncPill = `<span class="data-pill" style="border-color: #fca5a5; color: #fca5a5; background: rgba(239, 68, 68, 0.1);">Truncated: <strong style="color: #fca5a5;">${pct}% (${showStop})</strong>${ptcSuffix}</span>`;
} else if (_stopLostUnknown) {
    const expl = res.parsed_data.protein_extension_explanation
        || 'Stop-lost read-through past the native terminus — extends the protein (novel Ter length not resolved) — elongated ORF with a novel C-terminus (not a shorter truncation).';
    const ptcLabel = res.parsed_data.hgvs_p || '';
    const ptcSuffix = ptcLabel
        ? ` &middot; <span style="color:#fde68a;background:rgba(251,191,36,0.12);padding:1px 6px;border-radius:3px;font-weight:600;">${ptcLabel}</span>`
        : '';
    truncPill = `<span class="data-pill" title="${esc(expl)}" style="border-color: #fcd34d; color: #fde68a; background: rgba(251, 191, 36, 0.10);">Extends the protein: <strong style="color: #fde68a;">stop-lost read-through</strong> (Ter?)${ptcSuffix}</span>`;
} else if (_isFsExtension) {
    const pLen = res.parsed_data.protein_length;
    const novelStop = res.parsed_data.novel_stop_aa;
    const _storedProduct = Number(res.parsed_data.protein_product_length);
    const productLen = (Number.isFinite(_storedProduct) && _storedProduct > pLen)
        ? _storedProduct
        : (Number(novelStop) > 1 ? Number(novelStop) - 1 : null);
    const extPct = (productLen && pLen > 0 && productLen > pLen)
        ? (((productLen - pLen) / pLen) * 100).toFixed(1)
        : (Math.abs(_truncFracRaw) * 100).toFixed(1);
    const productBit = productLen ? `${productLen} vs ${pLen} aa` : `stop aa ${novelStop} vs ${pLen} aa`;
    const _isStopLostExt = String(res.parsed_data.consequence || '').indexOf('stop_lost') >= 0
        || !!res.parsed_data.stop_lost_extension;
    const _extLead = _isStopLostExt
        ? 'Stop-lost read-through past the native terminus — extends the protein'
        : 'Frameshift stop past the native terminus — extends the protein';
    const expl = res.parsed_data.protein_extension_explanation
        || `${_extLead} by ${extPct}% (${productBit}) (novel stop at aa ${novelStop} vs ${pLen}-aa reference) — elongated ORF with a novel C-terminus (not a shorter truncation).`;
    const ptcLabel = res.parsed_data.hgvs_p || '';
    const ptcSuffix = ptcLabel
        ? ` &middot; <span style="color:#fde68a;background:rgba(251,191,36,0.12);padding:1px 6px;border-radius:3px;font-weight:600;">${esc(ptcLabel)}</span>`
        : '';
    if (_isStopLostExt) {
        const nativeTer = (Number(res.parsed_data.protein_start) > Number(pLen))
            ? Number(res.parsed_data.protein_start)
            : (Number(pLen) + 1);
        const nAaRaw = Number(res.parsed_data.downstream_aas);
        const nAa = (Number.isFinite(nAaRaw) && nAaRaw > 0)
            ? nAaRaw
            : (Number(novelStop) - nativeTer);
        truncPill = `<span class="data-pill" title="${esc(expl)}" style="border-color: #fcd34d; color: #fde68a; background: rgba(251, 191, 36, 0.10);">3′ extension: <strong style="color: #fde68a;">+${extPct}%</strong> (Native Ter ${nativeTer} → novel Ter ${novelStop} / ${pLen} (+${nAa} aa))${ptcSuffix}</span>`;
    } else {
        truncPill = `<span class="data-pill" title="${esc(expl)}" style="border-color: #fcd34d; color: #fde68a; background: rgba(251, 191, 36, 0.10);">Extends the protein: <strong style="color: #fde68a;">+${extPct}%</strong> past the native stop (${productBit}) · novel Ter ${novelStop} in the 3′ UTR${ptcSuffix}</span>`;
    }
} else if (
    !codingPlainInframe
    && !(
        codingOwnsPrimary
        && String(res.parsed_data.consequence || '').includes('stop_lost')
        && Number.isFinite(_crypticFrac)
        && Math.abs(Number(res.parsed_data.nmd_escape_truncation_fraction) - _crypticFrac) < 1e-6
    )
    && (codingOwnsPrimary || !res.parsed_data.cryptic_natural_stop_preserved)
    && res.parsed_data.nmd_escape_truncation_fraction > 0
    && isTruncatingConsequence(res.parsed_data)
) {
    let pctNum = Number(res.parsed_data.nmd_escape_truncation_fraction);
    if (codingOwnsPrimary && String(res.parsed_data.consequence || '') === 'start_lost') {
        const nmet = Number(res.parsed_data.next_methionine_position);
        const plenN = Number(res.parsed_data.protein_length);
        if (nmet > 0 && plenN > 0) pctNum = nmet / plenN;
    }
    const pct = (pctNum * 100).toFixed(1);
    const pLen = res.parsed_data.protein_length;
    // Prefer the cryptic-splice / junction PTC fields over the canonical
    // protein_start when they exist, because canonical can carry a
    // `0` placeholder from an early init that loses to setdefault().
    const cryptTL = res.parsed_data.cryptic_truncated_protein_length;
    const junctionPTC = res.parsed_data.junction_model_ptc_position;
    const exonSkipPTC = res.parsed_data.exon_skip_oof_ptc_aa;
    let pStart = res.parsed_data.protein_start;
    if ((!pStart || pStart <= 0) && Number.isFinite(cryptTL) && cryptTL > 0) {
        pStart = cryptTL + 1;
    }
    if (!res.parsed_data.exonic_indel_frameshift_primary && (res.parsed_data.consequence === 'start_lost' || res.parsed_data.early_oof_exon_skip_next_met || res.parsed_data.met_reinitiation)) {
        // Start-loss, or an early OOF exon skip that keeps Met1: missing N-terminus to the next Met.
        const nextMetPos = res.parsed_data.next_methionine_position || Math.round(res.parsed_data.nmd_escape_truncation_fraction * pLen) + 1;
        if (nextMetPos !== -1) {
            const metWhere = nextMetWhere(res.parsed_data) || String(nextMetPos);
            truncPill = `<span class="data-pill" style="border-color: #fca5a5; color: #fca5a5; background: rgba(239, 68, 68, 0.1);">5' Missing: <strong style="color: #fca5a5;">${pct}% (Next Met: ${metWhere})</strong></span>`;
        } else {
            truncPill = `<span class="data-pill" style="border-color: #fca5a5; color: #fca5a5; background: rgba(239, 68, 68, 0.1);">5' Missing: <strong style="color: #fca5a5;">100.0% (No Viable Next Met)</strong></span>`;
        }
    } else {
        // For 3' Nonsense/Frameshift
        const d_aas = res.parsed_data.downstream_aas;
        const novelStop = res.parsed_data.novel_stop_aa;
        let fsOnset = pStart;
        if (res.parsed_data.consequence === 'frameshift' && res.parsed_data.hgvs_p) {
            const mOnset = res.parsed_data.hgvs_p.match(/p\.(?:[A-Z][a-z]{2}|[A-Z*])(\d+)/);
            if (mOnset) fsOnset = parseInt(mOnset[1], 10);
        }
        if (Number.isFinite(novelStop) && novelStop > 0 && fsOnset === novelStop
                && Number.isFinite(d_aas) && d_aas > 0) {
            fsOnset = novelStop - d_aas;
        }
        let stopPos = null;
        const codingFsOwnsStop = codingOwnsPrimary;
        if (!codingFsOwnsStop && Number.isFinite(junctionPTC) && junctionPTC > 0) stopPos = junctionPTC;
        else if (!codingFsOwnsStop && Number.isFinite(exonSkipPTC) && exonSkipPTC > 0) stopPos = exonSkipPTC;
        else if (Number.isFinite(novelStop) && novelStop > 0) stopPos = novelStop;
        else if (Number.isFinite(fsOnset) && fsOnset > 0 && Number.isFinite(d_aas) && d_aas > 0) stopPos = fsOnset + d_aas;
        const ptcLabel = (codingFsOwnsStop ? '' : (
                           res.parsed_data.exon_skip_predicted_hgvs_p
                        || res.parsed_data.junction_model_hgvs_p
                        || res.parsed_data.cryptic_splice_ptc))
                       || res.parsed_data.hgvs_p
                       || (Number.isFinite(d_aas) && d_aas > 0 && Number.isFinite(pStart) && pStart > 0
                              ? `p.X${pStart}fs*${d_aas + 1}` : '');
        let ptcSuffix = '';
        if (ptcLabel) {
            const ptcOne = hgvsP3to1(ptcLabel);
            // Only append the 1-letter form when it actually differs from the
            // 3-letter form (e.g., a 3-letter "p.Ala71fsTer6" → "p.A71fs*6";
            // skip if input was already 1-letter or had no AA codes to convert).
            const showOne = ptcOne && ptcOne !== ptcLabel ? ` <span style="color:#fca5a5;opacity:0.85;">(${ptcOne})</span>` : '';
            ptcSuffix = ` &middot; <span style="color:#fca5a5;background:rgba(239,68,68,0.12);padding:1px 6px;border-radius:3px;font-family:inherit;font-weight:600;">${ptcLabel}</span>${showOne}`;
        }
        let shiftAas = d_aas;
        if ((!Number.isFinite(shiftAas) || Number(shiftAas) === 0)
                && Number.isFinite(stopPos) && Number.isFinite(fsOnset) && stopPos > fsOnset) {
            shiftAas = stopPos - fsOnset;
        }
        const showStop = (Number.isFinite(stopPos) && stopPos > 0)
                        ? `Stop: ${fsOnset || '?'} [onset] + ${shiftAas} [Shift] = ${stopPos}/${pLen}`
                        : (Number.isFinite(pStart) && pStart > 0
                              ? `Stop: ${pStart}/${pLen}`
                              : `Stop: position unresolved/${pLen}`);
        truncPill = `<span class="data-pill" style="border-color: #fca5a5; color: #fca5a5; background: rgba(239, 68, 68, 0.1);">Truncated: <strong style="color: #fca5a5;">${pct}% (${showStop})</strong>${ptcSuffix}</span>${truncSkipIsoLbl}`;
    }
}

let truncThresholdPill = '';
const TRUNC_SEVERE_THRESHOLD = 0.10;
let truncFracVal = (codingNonsenseLock && codingNonsenseLock.frac != null)
    ? codingNonsenseLock.frac
    : (codingFsLock && codingFsLock.frac != null)
        ? codingFsLock.frac
        : (Number(res.parsed_data.nmd_escape_truncation_fraction) || 0);
if (codingPlainInframe) truncFracVal = 0;
if (codingOwnsPrimary && String(res.parsed_data.consequence || '').includes('start_lost')) {
    const _nmetOwn = Number(res.parsed_data.next_methionine_position);
    const _plenOwn = Number(res.parsed_data.protein_length);
    if (_nmetOwn > 0 && _plenOwn > 0) truncFracVal = _nmetOwn / _plenOwn;
    else if (Number.isFinite(_crypticFrac) && Math.abs(truncFracVal - _crypticFrac) < 1e-6) truncFracVal = 0;
}
if (
    codingOwnsPrimary
    && String(res.parsed_data.consequence || '').includes('stop_lost')
    && Number.isFinite(_crypticFrac)
    && Math.abs(Number(res.parsed_data.nmd_escape_truncation_fraction) - _crypticFrac) < 1e-6
    && !(Number(res.parsed_data.novel_stop_aa) > Number(res.parsed_data.protein_length))
) {
    truncFracVal = 0;
}
const _csqForTrunc = String(res.parsed_data.consequence || '');
if ((codingOwnsPrimary || !res.parsed_data.cryptic_natural_stop_preserved) && _pastNativeStop && !_absurdExtFrac
    && isTruncatingConsequence(res.parsed_data)) {
    const _stopLostThresh = String(res.parsed_data.consequence || '').indexOf('stop_lost') >= 0
        || !!res.parsed_data.stop_lost_extension;
    if (_stopLostThresh) {
        const _extAbs = Math.abs(Number(truncFracVal) || 0);
        const _underExt = _extAbs < TRUNC_SEVERE_THRESHOLD;
        const _extLbl = _underExt ? '<10% 3′ extension' : '≥10% 3′ extension';
        const _extTip = 'Informational only. The <10% / ≥10% SOP threshold applies to C-terminal loss, not an elongated ORF.';
        truncThresholdPill = `<span class="data-pill" title="${esc(_extTip)}" style="border-color: #fcd34d; color: #fde68a; background: rgba(251, 191, 36, 0.10);">3′ extension: <strong>${_extLbl}</strong> (+${(_extAbs * 100).toFixed(1)}%)</span>`;
    } else {
        // Frameshift extensions keep the percent on the extension pill.
        // The <10% / ≥10% cutoff is a C-terminal-loss rule.
        truncThresholdPill = '';
    }
} else if (
    !codingFsLock
    && (codingOwnsPrimary || !res.parsed_data.cryptic_natural_stop_preserved)
    && truncFracVal > 0
    && (_csqForTrunc === 'start_lost' || res.parsed_data.early_oof_exon_skip_next_met || res.parsed_data.met_reinitiation)
) {
    // N-terminal % is distance to the next Met, not C-terminal PTC math.
    const earlyNextMet = res.parsed_data.early_oof_exon_skip_next_met === true || res.parsed_data.met_reinitiation === true;
    const isUnder10Start = truncFracVal < TRUNC_SEVERE_THRESHOLD;
    const threshLbl = isUnder10Start
        ? (earlyNextMet ? '<10% next-Met' : '<10% start-loss')
        : (earlyNextMet ? '≥10% next-Met' : '≥10% start-loss');
    const nextMet = res.parsed_data.next_methionine_position;
    const metWhere = (nextMet && nextMet !== -1) ? nextMetWhere(res.parsed_data) : '';
    const metBit = metWhere ? ` · next Met ${metWhere}` : '';
    const threshTip = isUnder10Start
        ? (earlyNextMet
            ? 'Early out-of-frame exon skip keeps Met1. Next in-frame Met removes <10% of the N-terminus (re-initiation pathway; review upstream P/LP).'
            : 'Next in-frame Met is close enough that <10% of the N-terminus is skipped (re-initiation pathway).')
        : (earlyNextMet
            ? 'Early out-of-frame exon skip keeps Met1. Next in-frame Met removes ≥10% of the N-terminus — severe (PVS1; upstream P/LP does not rescue).'
            : 'Next in-frame Met is far enough that ≥10% of the N-terminus is skipped — severe start-loss.');
    const threshColor = isUnder10Start ? '#fcd34d' : '#fca5a5';
    truncThresholdPill = `<span class="data-pill" title="${esc(threshTip)}" style="border-color: ${threshColor}; color: ${threshColor}; background: rgba(239, 68, 68, 0.08);">N-terminal: <strong>${threshLbl}</strong> (${(truncFracVal * 100).toFixed(1)}%${metBit})</span>`;
} else if ((codingOwnsPrimary || !res.parsed_data.cryptic_natural_stop_preserved) && truncFracVal > 0 && isTruncatingConsequence(res.parsed_data) && !codingPlainInframe) {
    const isUnder10Trunc = truncFracVal > 0 && truncFracVal <= TRUNC_SEVERE_THRESHOLD;
    const threshLbl = isUnder10Trunc ? '<10% rule' : '≥10% rule';
    const threshTip = isUnder10Trunc
        ? 'Less than 10% of the protein is lost — evaluate downstream P/LP and UniProt domains in the truncated segment.'
        : 'At least 10% of the protein is lost — severe C-terminal truncation (PVS1 pathway when NMD is escaped).';
    const threshColor = isUnder10Trunc ? '#fcd34d' : '#fca5a5';
    truncThresholdPill = `<span class="data-pill" title="${esc(threshTip)}" style="border-color: ${threshColor}; color: ${threshColor}; background: rgba(239, 68, 68, 0.08);">Truncation: <strong>${threshLbl}</strong> (${(truncFracVal * 100).toFixed(1)}%)</span>`;
}

// Coding frameshift keeps the PTC pill. The next-Met calculation is a second pill.
let nextMetPill = '';
const _metAlreadyInTrunc = /5' Missing/.test(truncPill);
const _nextMetPos = Number(res.parsed_data.next_methionine_position);
const _pLenForMet = Number(res.parsed_data.protein_length);
if (!_metAlreadyInTrunc && Number.isFinite(_pLenForMet) && _pLenForMet > 0 && Number.isFinite(_nextMetPos) && _nextMetPos !== 0) {
    if (_nextMetPos === -1) {
        nextMetPill = `<span class="data-pill" title="No downstream in-frame Methionine is available for re-initiation." style="border-color: #38bdf8; color: #7dd3fc; background: rgba(56, 189, 248, 0.12);">5' Missing: <strong style="color: #7dd3fc;">100.0% (No Viable Next Met)</strong></span>`;
    } else {
        const metFrac = _nextMetPos / _pLenForMet;
        const metPct = (metFrac * 100).toFixed(1);
        const metWhere = nextMetWhere(res.parsed_data) || ('aa ' + _nextMetPos);
        const metUnder = metFrac < TRUNC_SEVERE_THRESHOLD;
        const metTip = metUnder
            ? 'If a transcript escapes NMD, translation may re-initiate at the next in-frame Methionine. This N-terminal percent is separate from the frameshift stop.'
            : 'If a transcript escapes NMD, the next in-frame Methionine removes ≥10% of the N-terminus. This percent is separate from the frameshift stop.';
        nextMetPill = `<span class="data-pill" title="${esc(metTip)}" style="border-color: #38bdf8; color: #7dd3fc; background: rgba(56, 189, 248, 0.12);">5' Missing: <strong style="color: #7dd3fc;">${metPct}% (Next Met: ${esc(metWhere)})</strong></span>`;
    }
}

if (res.parsed_data.junction_terminus_note && truncPill.indexOf('into 3') < 0 && truncPill.indexOf('early ORF PTC') < 0) {
    truncPill += `<span class="data-pill" title="${esc(res.parsed_data.junction_terminus_note)}" style="border-color:#fcd34d;color:#fde68a;background:rgba(251,191,36,0.10);">${esc(res.parsed_data.junction_terminus_note)}</span>`;
}

let spliceaiPill = '';
if (res.parsed_data.spliceai_ds_ag !== undefined && res.parsed_data.spliceai_ds_dg !== undefined) {
    let ag = res.parsed_data.spliceai_ds_ag.toFixed(2);
    let al = res.parsed_data.spliceai_ds_al.toFixed(2);
    let dg = res.parsed_data.spliceai_ds_dg.toFixed(2);
    let dl = res.parsed_data.spliceai_ds_dl.toFixed(2);
    
    let fmtDp = (val) => val === "" || val === undefined ? "" : ` (${val > 0 ? '+' : ''}${val}bp)`;
    let dpAG = fmtDp(res.parsed_data.spliceai_dp_ag);
    let dpAL = fmtDp(res.parsed_data.spliceai_dp_al);
    let dpDG = fmtDp(res.parsed_data.spliceai_dp_dg);
    let dpDL = fmtDp(res.parsed_data.spliceai_dp_dl);

    let cAG = ag > 0.20 ? '#fca5a5' : '#e2e8f0';
    let cAL = al > 0.20 ? '#fca5a5' : '#e2e8f0';
    let cDG = dg > 0.20 ? '#fca5a5' : '#e2e8f0';
    let cDL = dl > 0.20 ? '#fca5a5' : '#e2e8f0';

    spliceaiPill = `
    <span class="data-pill">SpliceAI Acc Gain (AG, 3\u2032): <strong style="color:${cAG};">${ag}${dpAG}</strong></span>
    <span class="data-pill">SpliceAI Acc Loss (AG, 3\u2032): <strong style="color:${cAL};">${al}${dpAL}</strong></span>
    <span class="data-pill">SpliceAI Don Gain (GT, 5\u2032): <strong style="color:${cDG};">${dg}${dpDG}</strong></span>
    <span class="data-pill">SpliceAI Don Loss (GT, 5\u2032): <strong style="color:${cDL};">${dl}${dpDL}</strong></span>
    `;
} else if (res.parsed_data.splice_api_error) {
    spliceaiPill = `<span class="data-pill">SpliceAI Deep-Learning: <strong style="color:var(--text-muted);">${res.parsed_data.splice_api_error}</strong></span>`;
}

let pangolinPill = '';
if (res.parsed_data.pangolin_ds_sg !== undefined && res.parsed_data.pangolin_ds_sl !== undefined) {
    let sg = res.parsed_data.pangolin_ds_sg.toFixed(2);
    let sl = res.parsed_data.pangolin_ds_sl.toFixed(2);
    
    let fmtDp = (val) => val === "" || val === undefined ? "" : ` (${val > 0 ? '+' : ''}${val}bp)`;
    let dpSG = fmtDp(res.parsed_data.pangolin_dp_sg);
    let dpSL = fmtDp(res.parsed_data.pangolin_dp_sl);

    let cSG = sg > 0.20 ? '#fca5a5' : '#e2e8f0';
    let cSL = sl > 0.20 ? '#fca5a5' : '#e2e8f0';

    pangolinPill = `
    <span class="data-pill">Pangolin Splice Gain: <strong style="color:${cSG};">${sg}${dpSG}</strong></span>
    <span class="data-pill">Pangolin Splice Loss: <strong style="color:${cSL};">${sl}${dpSL}</strong></span>
    `;
} else if (res.parsed_data.splice_api_error) {
    pangolinPill = `<span class="data-pill">Pangolin Sub-Net: <strong style="color:var(--text-muted);">${res.parsed_data.splice_api_error}</strong></span>`;
}

let autoPill = '';
let domainPill = '';
let skippedExonPill = '';
let deletedRegionPill = '';
let upstreamListHtml = '';

// Independent badge for the In-Frame Skipped-Exon ClinVar P/LP scan.
// Fires whenever the backend actually ran the GLOBAL_VCF.fetch lookup
// over the deleted-exon coordinates, so a "Not Found" result is
// affirmed instead of silently absent.
if (res.parsed_data.junction_partial_exon_primary) {
    skippedExonPill = '';
} else if (res.parsed_data.has_pathogenic_in_deleted_exon) {
    const skN = res.parsed_data.skipped_exon_pathogenic_clinvar_count || res.parsed_data.skipped_exon_pathogenic_hit_count || 1;
    const skLink = res.parsed_data.skipped_exon_pathogenic_clinvar_list_link || res.parsed_data.deleted_exon_pathogenic_link;
    const skLbl = skN > 1 ? `Skipped exon P/LP: ${skN} matched` : `Skipped exon P/LP: matched`;
    if (skLink) {
        skippedExonPill = `<span class="data-pill" style="border-color: #fca5a5; background: rgba(239, 68, 68, 0.1);"><a href="${skLink}" target="_blank" style="color:#fca5a5; text-decoration: underline; font-weight: bold;">${skLbl}</a></span>`;
    } else {
        skippedExonPill = `<span class="data-pill" style="border-color: #fca5a5; color: #fca5a5; background: rgba(239, 68, 68, 0.1);">⚠️ Skipped Exon P/LP: <strong>Found!</strong></span>`;
    }
} else if (res.parsed_data.skipped_exon_plp_checked) {
    skippedExonPill = `<span class="data-pill">Skipped Exon P/LP Search: <strong>Not Found</strong></span>`;
} else if (res.parsed_data.skipped_exon_plp_vcf_unavailable) {
    skippedExonPill = `<span class="data-pill" style="border-color:#fbbf24;color:#fcd34d;">Skipped Exon P/LP Search: <strong>VCF unavailable</strong></span>`;
} else if (
    res.parsed_data.spliceai_exon_skip_spliceai_primary
    || res.parsed_data.splice_deleted_coords
    || (res.parsed_data.splice_is_in_frame != null && res.parsed_data.splice_fraction_lost != null)
) {
    skippedExonPill = `<span class="data-pill" style="border-color:#fbbf24;color:#fcd34d;">Skipped Exon P/LP Search: <strong>Not run</strong></span>`;
}

if (res.parsed_data.junction_partial_exon_primary) {
    const jSpanHits = res.parsed_data.junction_span_plp_hits || [];
    const jSearch = String(res.parsed_data.junction_deleted_search_link || '').trim();
    const jLo = res.parsed_data.junction_exonic_c_lo;
    const jHi = res.parsed_data.junction_exonic_c_hi;
    const jIntron = res.parsed_data.junction_intronic_nt;
    const jWhere = (jLo && jHi)
        ? ('c.' + jLo + '–' + jHi + (jIntron ? ' plus ' + jIntron + ' intronic nt' : ''))
        : 'the deleted span';
    const jSearchA = jSearch
        ? ` <a href="${esc(jSearch)}" target="_blank" style="color:#5eead4; text-decoration:underline;">Matched variants</a>`
        : '';
    if (jSpanHits.length) {
        const jHgmdN = jSpanHits.filter((hit) => String(hit.source || '').toLowerCase() === 'hgmd').length;
        const jClinvarN = jSpanHits.length - jHgmdN;
        const jSplit = ` (${jClinvarN} ClinVar, ${jHgmdN} HGMD)`;
        const jLines = jSpanHits.map((hit) => `<div>${downstreamHitLine(hit)}</div>`).join('');
        deletedRegionPill = `<div class="eval-allele-wide"><div class="data-pill" style="border-color:#fca5a5; background: rgba(239, 68, 68, 0.1); color:#fca5a5; display:block !important; width:100%; max-width:100%; white-space:normal; height:auto; overflow:visible;">Deleted-region P/LP: <strong>${jSpanHits.length} inside ${esc(jWhere)}</strong>${jSplit}${jSearchA}<div style="display:block; font-size:12px; font-weight:normal; margin-top:4px; line-height:1.6;">${jLines}</div></div></div>`;
    } else if (res.parsed_data.junction_deleted_plp_checked) {
        deletedRegionPill = `<span class="data-pill" style="border-color:#5eead4; color:#5eead4;">Deleted-region P/LP Search (${esc(jWhere)}): <strong>Not Found</strong>${jSearchA}</span>`;
    } else if (res.parsed_data.junction_deleted_plp_vcf_unavailable) {
        deletedRegionPill = `<span class="data-pill" style="border-color:#fbbf24;color:#fcd34d;">Deleted-region P/LP Search: <strong>VCF unavailable</strong></span>`;
    }
}
const inframeHits = res.parsed_data.inframe_deleted_pathogenic_hits || [];
const inframeN = inframeHits.length || res.parsed_data.inframe_deleted_pathogenic_hit_count || 0;
if (!res.parsed_data.junction_partial_exon_primary && (inframeN > 0 || res.parsed_data.inframe_deleted_pathogenic_clinvar_list_link)) {
    const delLink = res.parsed_data.inframe_deleted_pathogenic_clinvar_list_link;
    const delLbl = inframeN > 1 ? `Deleted-region P/LP: ${inframeN} matched` : 'Deleted-region P/LP: matched';
    if (delLink) {
        deletedRegionPill = `<span class="data-pill" style="border-color:#fca5a5; background: rgba(239, 68, 68, 0.1);"><a href="${delLink}" target="_blank" style="color:#fca5a5; text-decoration: underline; font-weight: bold;">${delLbl}</a></span>`;
    } else {
        deletedRegionPill = `<span class="data-pill" style="border-color:#fca5a5; color:#fca5a5; background: rgba(239, 68, 68, 0.1);">${delLbl}</span>`;
    }
} else if (!res.parsed_data.junction_partial_exon_primary && res.parsed_data.inframe_deleted_plp_checked) {
    const search = res.parsed_data.inframe_deleted_pathogenic_clinvar_search_link;
    const label = 'Deleted-region P/LP Search: <strong>Not Found</strong>';
    deletedRegionPill = search
        ? `<span class="data-pill" style="border-color:#5eead4;"><a href="${search}" target="_blank" style="color:#5eead4; text-decoration: underline;">${label}</a></span>`
        : `<span class="data-pill" style="border-color:#5eead4; color:#5eead4;">${label}</span>`;
} else if (!res.parsed_data.junction_partial_exon_primary && res.parsed_data.inframe_deleted_plp_vcf_unavailable) {
    deletedRegionPill = `<span class="data-pill" style="border-color:#fbbf24;color:#fcd34d;">Deleted-region P/LP Search: <strong>VCF unavailable</strong></span>`;
}

// <10% rule: domain/downstream evidence pills; NMD-escape variants always show domain when checked.
const isUnder10 = truncFracVal > 0 && truncFracVal <= TRUNC_SEVERE_THRESHOLD;
const showTruncEvidencePills = isUnder10 || (
    !!res.parsed_data.nmd_escape && truncFracVal > 0
);
const downstreamScanDone = !!res.parsed_data.downstream_plp_scan_performed;
const upstreamScanDone = !!res.parsed_data.upstream_plp_scan_performed;

function pubmedLinks(list, color) {
    const ids = [];
    (list || []).forEach((raw) => {
        const id = String(raw).replace(/\.0$/, '').trim();
        if (/^\d+$/.test(id) && ids.indexOf(id) < 0) ids.push(id);
    });
    return ids.map((id) => (
        `<a href="https://pubmed.ncbi.nlm.nih.gov/${id}/" target="_blank" style="color:${color}; text-decoration:underline;">[PMID: ${id}]</a>`
    )).join(' ');
}

function hgvsDisplayLabel(label) {
    const text = String(label || '').trim();
    if (/^\d/.test(text)) return `c.${text}`;
    return text;
}

function mechanismBadge(h) {
    const badge = String((h && h.mechanism_badge) || '').trim();
    if (!badge) return '';
    const tier = String(h.mechanism_tier || '');
    const color = tier === 'strong' ? '#fca5a5' : (tier === 'weak' ? '#fcd34d' : '#94a3b8');
    return ` <span style="color:${color};font-weight:600;">${esc(badge)}</span>`;
}

function downstreamHitLine(h) {
    const label = esc(hgvsDisplayLabel(h.label || h.hgvs_c || ''));
    const hgmd = String(h.source || 'clinvar').toLowerCase() === 'hgmd';
    const aa = h.position != null && h.position !== '' ? ` · aa ${esc(h.position)}` : '';
    const papers = pubmedLinks(h.pmids, '#fca5a5');
    const paperBit = papers ? ` ${papers}` : '';
    if (hgmd) {
        return `${label}${aa}${mechanismBadge(h)}${paperBit}`;
    }
    const vid = String(h.clinvar_vid || h.vid || '').replace(/\.0$/, '').trim();
    let record = '';
    if (/^\d+$/.test(vid)) {
        record = ` <a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/${vid}/" target="_blank" style="color:#fca5a5; text-decoration:underline;">[VID: ${esc(vid)}]</a>`;
    } else if (String(h.link || '').trim() && !/hgmd\.cf\.ac\.uk/i.test(h.link)) {
        record = ` <a href="${esc(String(h.link).trim())}" target="_blank" style="color:#fca5a5; text-decoration:underline;">ClinVar</a>`;
    }
    return `${label}${aa}${mechanismBadge(h)}${record}${paperBit}`;
}

function codingAaFromLabel(label) {
    const match = String(label || '').match(/c\.(-?\d+)/i);
    if (!match) return null;
    const n = Number(match[1]);
    if (!Number.isFinite(n) || n < 1) return null;
    return Math.floor((n - 1) / 3) + 1;
}

function hitsUpstreamOfNextMet(hits) {
    const nextMet = Number(res.parsed_data.next_methionine_position);
    return (hits || []).reduce((kept, hit) => {
        const aa = codingAaFromLabel(hit.label || hit.hgvs_c || hit.c_dot_norm || '');
        if (nextMet > 1 && aa != null && aa >= nextMet) return kept;
        kept.push(aa != null ? Object.assign({}, hit, { position: aa }) : Object.assign({}, hit));
        return kept;
    }, []);
}

function upstreamHitLine(h) {
    const color = '#fca5a5';
    const label = esc(hgvsDisplayLabel(h.label || h.hgvs_c || ''));
    const hgmd = String(h.source || '').toLowerCase() === 'hgmd';
    const aa = h.position != null && h.position !== '' ? ` · aa ${esc(h.position)}` : '';
    const papers = pubmedLinks(h.pmids, color);
    const paperBit = papers ? ` ${papers}` : '';
    if (hgmd) {
        return `${label}${aa}${mechanismBadge(h)}${paperBit}`;
    }
    const vid = String(h.clinvar_vid || h.vid || '').replace(/\.0$/, '').trim();
    const record = /^\d+$/.test(vid)
        ? ` <a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/${vid}/" target="_blank" style="color:${color}; text-decoration:underline;">[VID: ${esc(vid)}]</a>`
        : '';
    return `${label}${aa}${mechanismBadge(h)}${record}${paperBit}`;
}

function upstreamListPill(hits) {
    if (!hits || !hits.length) return '';
    const gene = res.effective_gene || res.parsed_data.gene_symbol || res.parsed_data.gene || '';
    const cvHref = clinvarGenePlpSearch(gene);
    const searches = cvHref
        ? ` <a href="${esc(cvHref)}" target="_blank" style="color:#fca5a5; text-decoration:underline; margin-left:4px;">(Search ClinVar)</a>`
        : '';
    const ordered = hits.slice().sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
    const hgmdN = ordered.filter((h) => String(h.source || '').toLowerCase() === 'hgmd').length;
    const clinvarN = ordered.length - hgmdN;
    const split = clinvarN && hgmdN ? ` (${clinvarN} ClinVar, ${hgmdN} HGMD)` : '';
    const lines = ordered.map((hit) => `<div>${upstreamHitLine(hit)}</div>`).join('');
    return `<div class="eval-allele-wide"><div class="data-pill" style="border-color: #fca5a5; background: rgba(239, 68, 68, 0.1); color: #fca5a5; display: block !important; width: 100%; max-width: 100%; white-space: normal; height: auto; overflow: visible; align-items: stretch;">Upstream of Next Met P/LP: <strong>${ordered.length} matched</strong>${split}${searches}<div style="display:block; font-size:12px; font-weight:normal; opacity:0.9; margin-top:4px; line-height:1.6;">${lines}</div></div></div>`;
}

function unlinkDeadHgmd(html) {
    return String(html || '').replace(
        /<a\b[^>]*href=(["'])[^"']*hgmd\.cf\.ac\.uk[^"']*\1[^>]*>([\s\S]*?)<\/a>/gi,
        '$2'
    );
}

function clinvarGenePlpSearch(gene) {
    const symbol = String(gene || '').trim();
    if (!symbol) return '';
    const term = symbol + '[gene] AND (pathogenic[CLNSIG] OR "likely pathogenic"[CLNSIG])';
    return 'https://www.ncbi.nlm.nih.gov/clinvar/?term=' + encodeURIComponent(term);
}

function regionHitsBlock(title, hits, searches) {
    if (!hits || !hits.length) return '';
    const ordered = hits.slice().sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
    const hgmdN = ordered.filter((h) => String(h.source || '').toLowerCase() === 'hgmd').length;
    const clinvarN = ordered.length - hgmdN;
    const split = clinvarN && hgmdN ? ` (${clinvarN} ClinVar, ${hgmdN} HGMD)` : '';
    const lines = ordered.map(downstreamHitLine).join('<br>');
    return `<div class="eval-allele-wide"><span class="data-pill" style="border-color: #fca5a5; background: rgba(239, 68, 68, 0.1); color:#fca5a5; display: block; max-width: fit-content;">${title}: <strong>${ordered.length} matched</strong>${split}${searches || ''}<br><span style="font-size:12px; font-weight:normal; opacity:0.95; margin-top:4px; display:inline-block; line-height:1.6;">${lines}</span></span></div>`;
}

function downstreamHitsBlock(hits) {
    return regionHitsBlock('Downstream P/LP', hits, '');
}

function downstreamPlpNotFoundPill(dir) {
    const dsSearch = res.parsed_data.downstream_pathogenic_clinvar_search_link;
    if (dsSearch) {
        return `<span class="data-pill">${dir} P/LP Search: <strong>Not Found</strong> (<a href="${dsSearch}" target="_blank" style="color:#e2e8f0; text-decoration: underline;">ClinVar</a>)</span>`;
    }
    return `<span class="data-pill">${dir} P/LP Search: <strong>Not Found</strong></span>`;
}

if (showTruncEvidencePills) {
    const dir = (res.parsed_data.consequence === 'start_lost' || res.parsed_data.met_reinitiation) ? 'Upstream of Next Met' : 'Downstream';

    // Domain Badge
    if (res.parsed_data.has_critical_domain) {
        const dNames = res.parsed_data.critical_domain_names || 'Functional Region';
        if (res.parsed_data.critical_domain_link) {
            domainPill = `<span class="data-pill" style="border-color: #fca5a5; background: rgba(239, 68, 68, 0.1); color:#fca5a5;">Domain Search: Found (<a href="${res.parsed_data.critical_domain_link}" target="_blank" style="color:#fca5a5; text-decoration: underline; font-weight: bold;">${dNames}</a>)</span>`;
        } else {
            domainPill = `<span class="data-pill" style="border-color: #fca5a5; background: rgba(239, 68, 68, 0.1); color:#fca5a5;">Domain Search: <strong>Found (${dNames})</strong></span>`;
        }
    } else if (res.parsed_data.uniprot_domain_checked) {
        domainPill = `<span class="data-pill">Domain Search: <strong>Not Found</strong></span>`;
    }

    // P/LP Badge — matched ClinVar hits only (<10% requires explicit scan result)
    if (isUnder10 && res.parsed_data.auto_downstream_pathogenic && dir === 'Downstream') {
        const dsHits = res.parsed_data.downstream_pathogenic_hits || [];
        const dsN = dsHits.length || res.parsed_data.downstream_pathogenic_hit_count || res.parsed_data.downstream_pathogenic_clinvar_count || 0;
        const dsLink = res.parsed_data.downstream_pathogenic_clinvar_list_link || res.parsed_data.auto_downstream_pathogenic_link;
        const dsLbl = dsN > 1 ? `${dir} P/LP: ${dsN} matched` : `${dir} P/LP: matched`;
        if (dsLink) {
            autoPill = `<span class="data-pill" style="border-color: #fca5a5; background: rgba(239, 68, 68, 0.1);"><a href="${dsLink}" target="_blank" style="color:#fca5a5; text-decoration: underline; font-weight: bold;">${dsLbl}</a></span>`;
        } else {
            autoPill = `<span class="data-pill" style="border-color: #fca5a5; background: rgba(239, 68, 68, 0.1); color:#fca5a5;">${dir} P/LP Search: <strong>Found!</strong></span>`;
        }
    } else if (isUnder10 && dir.includes('Upstream')) {
        const upstreamHits = hitsUpstreamOfNextMet(res.parsed_data.upstream_pathogenic_hits);
        if (upstreamHits.length) {
            upstreamListHtml = upstreamListPill(upstreamHits);
        } else if (res.parsed_data.upstream_plp_scan_performed || res.parsed_data.auto_upstream_pathogenic) {
            autoPill = `<span class="data-pill">Upstream of Next Met P/LP Search: <strong>Not Found</strong></span>`;
        }
    } else if (isUnder10) {
        autoPill = downstreamPlpNotFoundPill(dir);
    }
} else if (downstreamScanDone && !res.parsed_data.auto_downstream_pathogenic) {
    autoPill = downstreamPlpNotFoundPill('Downstream');
} else if (upstreamScanDone && !res.parsed_data.auto_upstream_pathogenic) {
    autoPill = `<span class="data-pill">Upstream P/LP Search: <strong>Not Found</strong></span>`;
} else if (!res.parsed_data.junction_partial_exon_primary && res.parsed_data.has_pathogenic_in_deleted_exon) {
    const skN2 = res.parsed_data.skipped_exon_pathogenic_clinvar_count || res.parsed_data.skipped_exon_pathogenic_hit_count || 1;
    const skLink2 = res.parsed_data.skipped_exon_pathogenic_clinvar_list_link || res.parsed_data.deleted_exon_pathogenic_link;
    const skLbl2 = skN2 > 1 ? `Skipped exon P/LP: ${skN2} matched` : `Skipped exon P/LP: matched`;
    if (skLink2) {
        autoPill = `<span class="data-pill" style="border-color: #fca5a5; background: rgba(239, 68, 68, 0.1);"><a href="${skLink2}" target="_blank" style="color:#fca5a5; text-decoration: underline; font-weight: bold;">${skLbl2}</a></span>`;
    } else {
        autoPill = `<span class="data-pill" style="border-color: #fca5a5; color: #fca5a5; background: rgba(239, 68, 68, 0.1);">⚠️ Skipped Exon P/LP: <strong>Found!</strong></span>`;
    }
} else if (res.parsed_data.auto_downstream_pathogenic || res.parsed_data.auto_upstream_pathogenic) {
    const dsLinkFb = res.parsed_data.downstream_pathogenic_clinvar_list_link || res.parsed_data.auto_downstream_pathogenic_link;
    const dsHitsFb = res.parsed_data.downstream_pathogenic_hits || [];
    const dsNFb = dsHitsFb.length || res.parsed_data.downstream_pathogenic_hit_count || res.parsed_data.downstream_pathogenic_clinvar_count || 0;
    const upstreamHitsFb = hitsUpstreamOfNextMet(res.parsed_data.upstream_pathogenic_hits);
    if (upstreamHitsFb.length && (res.parsed_data.met_reinitiation || res.parsed_data.consequence === 'start_lost')) {
        upstreamListHtml = upstreamListPill(upstreamHitsFb);
    } else if (dsLinkFb) {
        const dsLblFb = dsNFb > 1 ? `Downstream P/LP: ${dsNFb} matched` : 'Downstream P/LP: matched';
        autoPill = `<span class="data-pill" style="border-color: #fca5a5; background: rgba(239, 68, 68, 0.1);"><a href="${dsLinkFb}" target="_blank" style="color:#fca5a5; text-decoration: underline; font-weight: bold;">${dsLblFb}</a></span>`;
    } else {
        autoPill = `<span class="data-pill" style="border-color: #fca5a5; color: #fca5a5; background: rgba(239, 68, 68, 0.1);">Found Pathogenic Variant Nearby</span>`;
    }
}

const severeCtermLoss = truncFracVal > TRUNC_SEVERE_THRESHOLD;
const downstreamHitsHtml = severeCtermLoss
    ? ''
    : downstreamHitsBlock(res.parsed_data.downstream_pathogenic_hits);
if (downstreamHitsHtml && /Downstream P\/LP:/i.test(autoPill)) {
    autoPill = '';
}

let scrambledPill = '';
const scramHits = res.parsed_data.scrambled_pathogenic_hits || [];
const scramLo = Number(res.parsed_data.scrambled_aa_lo) || 0;
const scramHi = Number(res.parsed_data.scrambled_aa_hi) || 0;
const scramSpan = scramLo > 0 && scramHi >= scramLo ? ` (aa ${scramLo}–${scramHi})` : '';
if (severeCtermLoss) {
    scrambledPill = '';
} else if (scramHits.length) {
    const listLink = res.parsed_data.scrambled_pathogenic_clinvar_list_link;
    const searches = listLink
        ? ` <a href="${esc(listLink)}" target="_blank" style="color:#fca5a5; text-decoration:underline; margin-left:4px;">(ClinVar list)</a>`
        : '';
    scrambledPill = regionHitsBlock('Scrambled C-terminus P/LP' + scramSpan, scramHits, searches);
} else if (res.parsed_data.scrambled_plp_scan_performed) {
    scrambledPill = `<span class="data-pill">Scrambled C-terminus${scramSpan} P/LP Search: <strong>Not Found</strong></span>`;
}

if (skippedExonPill && autoPill && /Skipped exon P\/LP/i.test(autoPill) && /Skipped exon P\/LP/i.test(skippedExonPill)) {
    skippedExonPill = '';
}

let mechanismAlertPill = '';
const clingenLof = clingenHaploScoreInt(res.parsed_data.clingen_haplo_score) === 3;
const clingenAbsent = !clingenHaploScorePresent(res.parsed_data.clingen_haplo_score);
const storedMech = String(res.parsed_data.disease_mechanism || '').trim();
let mech = clingenLof ? 'LOF' : (storedMech || 'Unknown');
const spliceLofPrimary = !codingLofOwnsPrimaryProduct(res.parsed_data) && !!(
    res.parsed_data.splice_lof_mechanism_established
    || res.parsed_data.spliceai_exon_skip_spliceai_primary
);
const isMechanismTruncating = (codingOwnsPrimary || !res.parsed_data.cryptic_natural_stop_preserved) && (
    csq.includes('nonsense') || csq.includes('stop_gain') || csq.includes('frameshift') || csq === 'start_lost' || (!codingOwnsPrimary && (res.parsed_data.is_splice_frameshift || res.parsed_data.splice_is_in_frame === false))
);
if (isMechanismTruncating) {
    if ((mech === 'Unknown' || mech === 'GOF') && (clingenAbsent || mech === 'GOF')) {
        if (spliceLofPrimary) {
            mechanismAlertPill = `<span class="data-pill" style="border-color: #10b981; background: rgba(16, 185, 129, 0.1); color:#34d399;">Mechanism Check: <strong>Splice LOF primary (whole-exon skip)</strong> — truncation expected even when gene mechanism is ${mech}</span>`;
        } else if (clingenAbsent || mech === 'GOF') {
            mechanismAlertPill = `<div class="eval-allele-wide"><span class="data-pill" style="border-color: #fca5a5; background: rgba(239, 68, 68, 0.2); color:#fca5a5;">⚠️ CRITICAL: TRUNCATING MUTATION WITHOUT ESTABLISHED LOF MECHANISM (${mech})</span></div>`;
        }
    } else if (mech === 'LOF' || mech === 'Both') {
        const mechLabel = clingenLof ? 'LOF (ClinGen haploinsufficiency score 3)' : mech;
        mechanismAlertPill = `<span class="data-pill" style="border-color: #10b981; background: rgba(16, 185, 129, 0.1); color:#34d399;">Mechanism Check: <strong>${mechLabel} (Safely matches Truncation)</strong></span>`;
    }
}

let altPill = '';
let ps1Pill = '';
let pm5LocalPill = '';
let hotspotPill = '';
if (res.parsed_data.c_allele_search_link || res.parsed_data.p_allele_search_link || res.parsed_data.hgmd_c_allele_search_link || res.parsed_data.hgmd_p_allele_search_link || (res.parsed_data.regional_hotspot && res.parsed_data.regional_hotspot.length)) {
    let fullTheoretical = "None found.";
    let search_c = res.parsed_data.c_allele_search_link || '#';
    let search_p = res.parsed_data.p_allele_search_link || '#';
    let search_hgmd_c = res.parsed_data.hgmd_c_allele_search_link || '';
    let search_hgmd_p = res.parsed_data.hgmd_p_allele_search_link || '';
    const hgmdSearch = () => '';
    const escHtml = (value) => String(value || '').replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
    const pmidIds = (list) => {
        const ids = [];
        (list || []).forEach((raw) => {
            const id = String(raw).replace(/\.0$/, '').trim();
            if (/^\d+$/.test(id) && ids.indexOf(id) < 0) ids.push(id);
        });
        return ids;
    };
    const pmidBrackets = (list, color) => pmidIds(list).map((id) => (
        `<a href="https://pubmed.ncbi.nlm.nih.gov/${id}/" target="_blank" style="color:${color}; text-decoration:underline;">[PMID: ${id}]</a>`
    )).join(' ');
    const cKey = (value) => {
        const raw = String(value || '').trim();
        return (raw.match(/c\.[^\s/]+/) || [raw])[0];
    };
    const hgmdAmino = res.parsed_data.hgmd_amino_acid_alternates || [];
    const pmidsForC = (cdot) => {
        const key = cKey(cdot);
        const ids = [];
        hgmdAmino.forEach((row) => {
            if (cKey(row && row.hgvs_c) !== key) return;
            pmidIds(row.pmids).forEach((id) => { if (ids.indexOf(id) < 0) ids.push(id); });
        });
        return ids;
    };
    const hgmdTrueAltRows = (rows) => (rows || []).map((a) => {
        const label = escHtml(a.hgvs_c);
        const name = label;
        const tag = escHtml(a.tag || 'DM');
        const papers = pmidBrackets(a.pmids, '#fbbf24');
        return `${name} (HGMD ${tag})${papers ? ` ${papers}` : ''}`;
    }).join('<br>');
    
    let pm5Badge = '';
    if (res.parsed_data.different_pathogenic) {
        if (res.parsed_data.different_pathogenic_details) {
            let det = res.parsed_data.different_pathogenic_details;
            let p_str = det.hgvs_p || det.hgvs_c || 'Pathogenic Colocalization';
            const hgmdPm5 = String(det.source || '') === 'HGMD' || (!det.vid && det.link);
            const pm5Href = hgmdPm5 ? '' : `https://www.ncbi.nlm.nih.gov/clinvar/variation/${det.vid}/`;
            const pm5Cite = hgmdPm5
                ? `HGMD ${escHtml(det.tag || 'DM')}`
                : `[VID: ${escHtml(det.vid)}]`;
            const pm5Link = pm5Href
                ? ` <a href="${pm5Href}" target="_blank" style="color:#fbbf24; text-decoration:underline;">${pm5Cite}</a>`
                : ` ${pm5Cite}`;
            pm5Badge = `<span style="background: rgba(251, 191, 36, 0.2); color: #fbbf24; padding: 2px 6px; border-radius: 4px; margin-left: 8px; border: 1px solid rgba(251, 191, 36, 0.5); font-size: 11px; font-weight: bold;">⚠️ PM5: ${escHtml(p_str)} (Pathogenic)${pm5Link}</span>`;
        } else {
            pm5Badge = `<span style="background: rgba(251, 191, 36, 0.2); color: #fbbf24; padding: 2px 6px; border-radius: 4px; margin-left: 8px; border: 1px solid rgba(251, 191, 36, 0.5); font-size: 11px; text-transform: uppercase; font-weight: bold; letter-spacing: 0.5px;">⚠️ External PM5 Detected <a href="${search_p}" target="_blank" style="color:#fbbf24; text-decoration:underline;">(Search)</a></span>`;
        }
    }
    const hgmdNucleotide = res.parsed_data.hgmd_nucleotide_alternates || [];
    if ((res.parsed_data.alternate_alleles && res.parsed_data.alternate_alleles.length > 0) || hgmdNucleotide.length > 0) {
        const clinvarAlts = res.parsed_data.alternate_alleles || [];
        let totalAlts = clinvarAlts.length + hgmdNucleotide.length;
        
        let altText = clinvarAlts.map(a => `${a.hgvs_c} (${a.significance}) [ClinVar Variation ID: ${a.vid || '?'}]`).join(', ');
        let uiAltText = clinvarAlts.map(a => `${a.hgvs_c} (${a.significance}) <a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/${a.vid}/" target="_blank" style="color:#fbbf24; text-decoration:underline;">[VID: ${a.vid || '?'}]</a>`).join('<br>');
        const hgmdPlain = hgmdNucleotide.map(a => `${a.hgvs_c} (HGMD ${a.tag || 'DM'})${pmidIds(a.pmids).length ? ` [PMID: ${pmidIds(a.pmids).join('] [PMID: ')}]` : ''}`).join(', ');
        if (hgmdPlain) altText = altText ? `${altText}, ${hgmdPlain}` : hgmdPlain;
        if (hgmdNucleotide.length) uiAltText = uiAltText ? `${uiAltText}<br>${hgmdTrueAltRows(hgmdNucleotide)}` : hgmdTrueAltRows(hgmdNucleotide);
        
        fullTheoretical = `True Alternate Alleles: ${altText}`;
        altPill = `<div class="eval-allele-wide"><span class="data-pill" style="border-color: #fbbf24; background: rgba(251, 191, 36, 0.1); color: #fbbf24; display: block; max-width: fit-content;">⚠️ True Alternate Alleles: <strong>Yes (${totalAlts} variants found)</strong> <a href="${search_c}" target="_blank" style="color:#fbbf24; text-decoration: underline; margin-left:4px;">(Search ClinVar)</a>${hgmdSearch(search_hgmd_c, '#fbbf24')}${pm5Badge}<br><span style="font-size:12px; font-weight:normal; opacity:0.9; margin-top:4px; display:inline-block; line-height:1.6;">${uiAltText}</span></span></div>`;
    } else if (res.parsed_data.vus_alternate_alleles && res.parsed_data.vus_alternate_alleles.length > 0) {
        let totalVus = res.parsed_data.vus_alternate_alleles.length;
        
        let altText = res.parsed_data.vus_alternate_alleles.map(a => `${a.hgvs_c} (${a.significance}) [ClinVar Variation ID: ${a.vid || '?'}]`).join(', ');
        let uiAltText = res.parsed_data.vus_alternate_alleles.map(a => `${a.hgvs_c} (${a.significance}) <a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/${a.vid}/" target="_blank" style="color:#d1d5db; text-decoration:underline;">[VID: ${a.vid || '?'}]</a>`).join('<br>');
        
        fullTheoretical = `VUS/Conflicting Alternate Alleles: ${altText}`;
        altPill = `<div class="eval-allele-wide"><span class="data-pill" style="border-color: #6b7280; background: rgba(107, 114, 128, 0.1); color: #d1d5db; display: block; max-width: fit-content;">True Alternate Alleles: <strong>None Pathogenic, but found ${totalVus} VUS/Conflicting</strong> <a href="${search_c}" target="_blank" style="color:#d1d5db; text-decoration: underline; margin-left:4px;">(Search ClinVar)</a>${hgmdSearch(search_hgmd_c, '#d1d5db')}${pm5Badge}<br><span style="font-size:12px; font-weight:normal; opacity:0.9; margin-top:4px; display:inline-block; line-height:1.6;">${uiAltText}</span></span></div>`;
    } else if ((res.parsed_data.same_protein_position_alleles && res.parsed_data.same_protein_position_alleles.length > 0)
        || (res.parsed_data.pm5_local_alleles && res.parsed_data.pm5_local_alleles.length > 0)) {
        altPill = `<div class="eval-allele-wide"><span class="data-pill" style="border-color: rgba(255,255,255,0.2); background: rgba(255, 255, 255, 0.05); color: #e2e8f0; display: block; max-width: fit-content;">True Alternate Alleles: <strong>None at this exact HGVSc allele</strong> <a href="${search_c}" target="_blank" style="color:#e2e8f0; text-decoration: underline;">(Search)</a>${hgmdSearch(search_hgmd_c, '#e2e8f0')}${pm5Badge}<br><span style="font-size:11px;font-weight:normal;opacity:0.85;margin-top:4px;display:inline-block;">Same-amino-acid / PM5 context is listed below.</span></span></div>`;
    } else {
        altPill = `<div class="eval-allele-wide"><span class="data-pill" style="border-color: rgba(255,255,255,0.2); background: rgba(255, 255, 255, 0.05); color: #e2e8f0; display: block; max-width: fit-content;">True Alternate Alleles: <strong>None (<a href="${search_c}" target="_blank" style="color:#e2e8f0; text-decoration: underline;">Search</a>)</strong>${hgmdSearch(search_hgmd_c, '#e2e8f0')}${pm5Badge}</span></div>`;
    }

    const sjAlts = res.parsed_data.splice_junction_alleles || [];
    if (sjAlts.length > 0) {
        const sjUi = sjAlts.map(a => `${a.hgvs_c} (${a.significance}) <a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/${a.vid}/" target="_blank" style="color:#fbbf24; text-decoration:underline;">[VID: ${a.vid || '?'}]</a>`).join('<br>');
        altPill += `<div class="eval-allele-wide"><span class="data-pill" style="border-color: #fbbf24; background: rgba(251, 191, 36, 0.1); color: #fbbf24; display: block; max-width: fit-content; margin-top:8px;">Splice junction allele(s): <strong>${sjAlts.length} P/LP at same donor/acceptor</strong><br><span style="font-size:12px; font-weight:normal; opacity:0.9; margin-top:4px; display:inline-block; line-height:1.6;">${sjUi}</span></span></div>`;
    }
    
    function _alleleLabel(a) {
        const c = (a.display_hgvs_c || a.hgvs_c || '');
        const p = (a.display_hgvs_p || a.hgvs_p || a.amino || '');
        const alias = visibleAlias(a.alias);
        const aliasText = alias ? ` ${alias}` : '';
        if (p && c && c !== p) return `${c} (${p})${aliasText}`;
        return (p || c || '?') + aliasText;
    }

    if (res.parsed_data.same_protein_position_alleles && res.parsed_data.same_protein_position_alleles.length > 0) {
        let totalSp = res.parsed_data.same_protein_position_alleles.length;
        const userNm = (res.parsed_data.transcript || '').trim();
        const nmLabel = userNm ? `<code>${userNm}</code>` : 'your curated NM';
        let spText = res.parsed_data.same_protein_position_alleles.map(a =>
            `${_alleleLabel(a)} (${a.significance}) [ClinVar Variation ID: ${a.vid || '?'}]`).join(', ');
        let uiSpText = res.parsed_data.same_protein_position_alleles.map(a =>
            `${_alleleLabel(a)} (${a.significance}) <a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/${a.vid}/" target="_blank" style="color:#c4b5fd; text-decoration:underline;">[VID: ${a.vid || '?'}]</a>`).join('<br>');
        if (fullTheoretical === "None found.") fullTheoretical = `Alternative HGVSc/p. on ${userNm || 'your NM'} (same aa): ${spText}`;
        else fullTheoretical += ` | Alternative on ${userNm || 'your NM'}: ${spText}`;
        pm5LocalPill = `<div class="eval-allele-wide"><span class="data-pill" style="border-color: #8b5cf6; background: rgba(139, 92, 246, 0.12); color: #c4b5fd; display: block; max-width: fit-content;">Alternative HGVSc/p. on ${nmLabel} (literature): <strong>${totalSp} at same aa ${res.parsed_data.protein_start || '?'}</strong><br><span style="font-size:11px; font-weight:normal; opacity:0.85;">Same transcript as your variant — different nucleotide and/or protein change (e.g. c.532 vs c.533).</span><br><span style="font-size:12px; font-weight:normal; opacity:0.9; margin-top:4px; display:inline-block; line-height:1.6;">${uiSpText}</span></span></div>`;
    }

    const userAaKey = aaChangeKey(res.parsed_data.hgvs_p);
    const storedPs1 = res.parsed_data.identical_pathogenic_alleles || [];
    const derivedPs1 = [];
    if (!storedPs1.length && userAaKey) {
      (res.parsed_data.alternate_alleles || []).forEach((row) => {
        if (aaChangeKey(row && row.hgvs_p) === userAaKey) derivedPs1.push(Object.assign({ source: 'ClinVar' }, row));
      });
      []
        .concat(res.parsed_data.hgmd_nucleotide_alternates || [])
        .concat(res.parsed_data.hgmd_amino_acid_alternates || [])
        .forEach((row) => {
          if (!row || aaChangeKey(row.display_hgvs_p || row.amino) !== userAaKey) return;
          if (String(row.tag || '').toUpperCase().indexOf('DM') !== 0) return;
          if (derivedPs1.some((have) => cKey(have.hgvs_c) === cKey(row.hgvs_c))) return;
          derivedPs1.push(Object.assign({ source: 'HGMD', hgvs_p: row.amino }, row));
        });
    }
    const ps1Alleles = storedPs1.length ? storedPs1 : derivedPs1;
    if (ps1Alleles.length || res.parsed_data.identical_pathogenic) {
      const ps1Lines = ps1Alleles.map((a) => {
        const cdot = escHtml(a.display_hgvs_c || a.hgvs_c || '');
        const protein = escHtml(a.display_hgvs_p || a.hgvs_p || a.amino || '');
        let name = cdot;
        if (protein && protein !== cdot) name += (name ? ' (' + protein + ')' : protein);
        if (!name) name = 'Same amino acid change';
        if (a.source === 'HGMD' || a.tag) {
          const papers = pmidBrackets(a.pmids, '#fb7185');
          return `${name} (HGMD ${escHtml(a.tag || 'DM')})${papers ? ` ${papers}` : ''}`;
        }
        const vid = String(a.vid || '').trim();
        const sig = escHtml(a.significance || 'Pathogenic');
        const vidLink = vid
          ? ` <a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/${encodeURIComponent(vid)}/" target="_blank" style="color:#fb7185; text-decoration:underline;">[VID: ${escHtml(vid)}]</a>`
          : '';
        return `${name} (${sig})${vidLink}`;
      });
      const rcv = String(res.parsed_data.identical_pathogenic_rcv || '').trim();
      if (!ps1Lines.length && rcv) {
        ps1Lines.push(`ClinVar ${escHtml(rcv)}`);
      }
      const ps1Count = ps1Alleles.length || (res.parsed_data.identical_pathogenic ? 1 : 0);
      if (ps1Lines.length) {
        ps1Pill = `<div class="eval-allele-wide"><span class="data-pill" style="border-color: #fb7185; background: rgba(251, 113, 133, 0.12); color: #fecdd3; display: block; max-width: fit-content;">⚠️ PS1 Same amino acid change: <strong>Yes (${ps1Count} variant${ps1Count === 1 ? '' : 's'})</strong><br><span style="font-size:12px; font-weight:normal; opacity:0.95; margin-top:4px; display:inline-block; line-height:1.6;">${ps1Lines.join('<br>')}</span></span></div>`;
      }
    }

    const pm5Alleles = res.parsed_data.pm5_local_alleles || [];
    const pm5C = {};
    pm5Alleles.forEach((a) => { pm5C[cKey(a.hgvs_c)] = true; });
        const hgmdSameAa = hgmdAmino.filter((row) => {
      const rowC = cKey(row.display_hgvs_c || row.c_dot_norm || row.hgvs_c);
      if (!row || !rowC || pm5C[rowC] || pm5C[cKey(row.hgvs_c)]) return false;
      const key = aaChangeKey(row.display_hgvs_p || row.amino);
      return !(userAaKey && key && key === userAaKey);
    });
    if (pm5Alleles.length > 0 || hgmdSameAa.length > 0) {
        let totalPM5 = pm5Alleles.length + hgmdSameAa.length;
        let hsText = pm5Alleles.map(a => `${_alleleLabel(a)} (${a.significance}) [ClinVar Variation ID: ${a.vid || '?'}]`).join(', ');
        const hgmdPlainAa = hgmdSameAa.map(a => {
            const acc = hgmdAccList(a).join(', ');
            const disease = hgmdDisease(a);
            return `${a.display_hgvs_c || a.hgvs_c}${(a.display_hgvs_p || a.amino) ? ` (${a.display_hgvs_p || a.amino})` : ''} (HGMD ${acc ? acc + ' ' : ''}${a.tag || 'DM'}${disease ? ', ' + disease : ''})${pmidIds(a.pmids).length ? ` [PMID: ${pmidIds(a.pmids).join('] [PMID: ')}]` : ''}${visibleAlias(a.alias) ? ` ${visibleAlias(a.alias)}` : ''}`;
        }).join(', ');
        if (hgmdPlainAa) hsText = hsText ? `${hsText}, ${hgmdPlainAa}` : hgmdPlainAa;
        let uiHsText = pm5Alleles.map(a => {
            const papers = pmidBrackets(pmidsForC(a.hgvs_c), '#a855f7');
            return `${_alleleLabel(a)} (${a.significance}) <a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/${a.vid}/" target="_blank" style="color:#a855f7; text-decoration:underline;">[VID: ${a.vid || '?'}]</a>${papers ? ` ${papers}` : ''}`;
        }).concat(hgmdSameAa.map((a) => {
            const label = escHtml(a.display_hgvs_c || a.hgvs_c);
            const name = label;
            const prot = (a.display_hgvs_p || a.amino) ? ` (${escHtml(a.display_hgvs_p || a.amino)})` : '';
            const alias = visibleAlias(a.alias) ? ` ${escHtml(visibleAlias(a.alias))}` : '';
            const papers = pmidBrackets(a.pmids, '#a855f7');
            const acc = hgmdAccList(a).join(', ');
            const disease = hgmdDisease(a);
            const hgmdName = acc ? `HGMD ${escHtml(acc)} ${escHtml(a.tag || 'DM')}` : `HGMD ${escHtml(a.tag || 'DM')}`;
            return `${name}${prot} (${hgmdName}${disease ? ', ' + escHtml(disease) : ''})${papers ? ` ${papers}` : ''}${alias}`;
        })).join('<br>');
        
        if (fullTheoretical === "None found.") fullTheoretical = `PM5 Local Alleles: ${hsText}`;
        else fullTheoretical += ` | PM5 Local Alleles: ${hsText}`;
        
        pm5LocalPill = `<div class="eval-allele-wide"><span class="data-pill" style="border-color: #a855f7; background: rgba(168, 85, 247, 0.1); color: #a855f7; display: block; max-width: fit-content;">⚠️ PM5 Structural Overlaps: <strong>Yes (${totalPM5} variant(s) at same amino acid)</strong> <a href="${search_p}" target="_blank" style="color:#a855f7; text-decoration: underline; margin-left:4px;">(Search ClinVar)</a>${hgmdSearch(search_hgmd_p, '#a855f7')}<br><span style="font-size:12px; font-weight:normal; opacity:0.9; margin-top:4px; display:inline-block; line-height:1.6;">${uiHsText}</span></span></div>`;
    }

    if (res.parsed_data.alternate_transcript_literature && res.parsed_data.alternate_transcript_literature.length > 0) {
        const curVid = (res.parsed_data.clinvar_rcv || '').trim();
        let totalLit = res.parsed_data.alternate_transcript_literature.length;
        const userNm = (res.parsed_data.transcript || '').trim();
        const litNote = `Alternate isoform HGVS (${totalLit} ClinVar name(s) on your VID${curVid ? ' ' + curVid : ''}) included in literature search`;
        if (fullTheoretical === "None found.") fullTheoretical = litNote;
        else fullTheoretical += ` | ${litNote}`;
        const isoBlock = `<div class="eval-allele-wide"><span class="data-pill" style="border-color: #0ea5e9; background: rgba(14, 165, 233, 0.12); color: #7dd3fc; display: block; max-width: fit-content;">Alternate isoform HGVS (your variant${curVid ? ', VID ' + curVid : ''}): <strong>${totalLit} other name(s)</strong><br><span style="font-size:11px; font-weight:normal; opacity:0.85;">Same ClinVar record${userNm ? ' — not ' + userNm + ' numbering' : ''}. Literature search includes these isoform / genomic HGVS aliases automatically.</span></span></div>`;
        hotspotPill = hotspotPill ? hotspotPill + isoBlock : isoBlock;
    }

    if (res.parsed_data.regional_hotspot && res.parsed_data.regional_hotspot.length > 0) {
        const regionalRows = res.parsed_data.regional_hotspot.slice().sort((a, b) => {
            const na = parseInt((String(a.hgvs_p || a.hgvs_c || '').match(/(\d+)/) || [])[1] || '0', 10);
            const nb = parseInt((String(b.hgvs_p || b.hgvs_c || '').match(/(\d+)/) || [])[1] || '0', 10);
            return na - nb;
        });
        let totalHS = regionalRows.length;
        let hsText = regionalRows.map(a => `${_alleleLabel(a)} (${a.significance}) [ClinVar Variation ID: ${a.vid || '?'}]`).join(', ');
        let uiHsText = regionalRows.map(a => {
            const papers = pubmedLinks(a.pmids, '#f43f5e');
            return `${_alleleLabel(a)} (${a.significance}) <a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/${a.vid}/" target="_blank" style="color:#f43f5e; text-decoration:underline;">[VID: ${a.vid || '?'}]</a>${papers ? ` ${papers}` : ''}`;
        }).join('<br>');
        
        if (fullTheoretical === "None found.") fullTheoretical = `Regional hotspot (your NM ±5 aa): ${hsText}`;
        else fullTheoretical += ` | Regional hotspot (your NM): ${hsText}`;
        
        const regionalBlock = `<div class="eval-allele-wide"><span class="data-pill" style="border-color: #f43f5e; background: rgba(244, 63, 94, 0.1); color: #f43f5e; display: block; max-width: fit-content;">Regional hotspot (your transcript ±5 aa): <strong>${totalHS} P/LP nearby</strong><br><span style="font-size:12px; font-weight:normal; opacity:0.9; margin-top:4px; display:inline-block; line-height:1.6;">${uiHsText}</span></span></div>`;
        hotspotPill = hotspotPill ? hotspotPill + regionalBlock : regionalBlock;
    }

}

function maneRoleText(row) {
  const role = String((row && row.mane_role) || '');
  const ref = String((row && row.refseq) || '').split('.')[0].toUpperCase();
  const mane = String((row && row.mane_select) || '').split('.')[0].toUpperCase();
  const plus = String((row && row.mane_plus_clinical) || '').split('.')[0].toUpperCase();
  const bits = [];
  if (role.indexOf('mane_select') !== -1 || (ref && mane && ref === mane)) bits.push('[MANE Select]');
  if (role.indexOf('mane_plus_clinical') !== -1 || (ref && plus && ref === plus)) bits.push('[MANE Plus Clinical]');
  return bits.join(' ');
}

function maneRoleRank(row) {
  const text = maneRoleText(row);
  if (text.indexOf('[MANE Select]') !== -1) return 0;
  if (text.indexOf('[MANE Plus Clinical]') !== -1) return 1;
  return 2;
}

function refseqSynonymBlock(pd) {
  const rows = (pd && pd.refseq_nm_synonyms) || [];
  const user = String((pd && pd.transcript) || '').split('.')[0].toUpperCase();
  const picked = [];
  const seen = {};
  rows.forEach((row) => {
    if (!row || typeof row !== 'object' || row.user_input) return;
    const id = String(row.refseq || '').split('.')[0].toUpperCase();
    if (!id || (user && id === user)) return;
    const full = String(row.full || ((row.refseq || '') + ':' + (row.hgvs_c || ''))).trim();
    if (!full || seen[full]) return;
    seen[full] = true;
    picked.push(row);
  });
  picked.sort((a, b) => maneRoleRank(a) - maneRoleRank(b));
  const mane = picked.filter((row) => maneRoleRank(row) < 2);
  const rest = picked.length - mane.length;
  // A short overlap list is the transcript set curators compare across tools.
  // A long list is the same allele repeated on every isoform, so only MANE is named.
  const named = rest <= 8 ? picked : mane;
  const hidden = rest <= 8 ? 0 : rest;
  const others = named.map((row) => {
    const full = String(row.full || ((row.refseq || '') + ':' + (row.hgvs_c || ''))).trim();
    const protein = String(row.hgvs_p || '').trim();
    const badges = maneRoleText(row);
    return esc(full) + (protein ? ' (' + esc(protein) + ')' : '') + (badges ? ' <strong>' + esc(badges) + '</strong>' : '');
  });
  if (hidden) {
    others.push(hidden + ' other transcript numbering' + (hidden === 1 ? '' : 's') + ' of this same allele are not listed.');
  }
  if (!others.length) return '';
  const links = (pd && pd.refseq_browser_links) || {};
  const linkHtml = ['ucsc', 'ensembl', 'ncbi'].map((key) => {
    const url = String(links[key] || '').trim();
    if (!url) return '';
    const label = key === 'ucsc' ? 'UCSC' : (key === 'ensembl' ? 'Ensembl' : 'NCBI');
    return '<a href="' + esc(url) + '" target="_blank" rel="noopener" style="color:#7dd3fc; text-decoration:underline;">' + label + '</a>';
  }).filter(Boolean).join(' · ');
  const title = mane.length
    ? 'Also reported as (alternate transcript numbering — search papers with these):'
    : 'Alternate transcripts:';
  return '<div class="eval-allele-wide"><span class="data-pill" style="border-color: #38bdf8; background: rgba(56, 189, 248, 0.1); color: #e0f2fe; display: block; max-width: fit-content;">' + title + '<br><span style="font-size:12px; font-weight:normal; line-height:1.55;">' + others.join('<br>') + '</span>'
    + '<br><span style="font-size:11px; font-weight:normal; opacity:0.85;">Same genomic allele under different numbering, not a different variant.</span>'
    + (linkHtml ? '<br><span style="font-size:11px; font-weight:normal;">Confirm the base: ' + linkHtml + '</span>' : '')
    + '</span></div>';
}
let refseqSynonymPill = refseqSynonymBlock(res.parsed_data);

let clinvarScanPill = buildLocalClinvarScanPill(res.parsed_data);

let junctionDelPill = '';
if (res.parsed_data.junction_partial_exon_label) {
    const jNote = String(res.parsed_data.junction_terminus_note || '').trim();
    junctionDelPill = `<div class="eval-allele-wide"><span class="data-pill" style="border-color: #38bdf8; background: rgba(56, 189, 248, 0.12); color: #7dd3fc; display: block; max-width: fit-content;">Primary mechanism: <strong>${esc(res.parsed_data.junction_partial_exon_label)}</strong>${jNote ? `<br><span style="font-size:11px;font-weight:normal;opacity:0.95;margin-top:4px;display:inline-block;line-height:1.5;">${esc(jNote)}</span>` : ''}</span></div>`;
}
let exonicFsPrimaryPill = '';
if (codingLofOwnsPrimaryProduct(res.parsed_data) && !res.parsed_data.junction_partial_exon_primary) {
    const _mechCsq = String(res.parsed_data.consequence || '').toLowerCase();
    let _mechStrong = 'coding nonsense / stop-gain → PTC';
    if (_mechCsq.includes('frameshift') || res.parsed_data.exonic_indel_frameshift_primary) {
        _mechStrong = 'exonic frameshift → PTC';
    } else if (_mechCsq.includes('inframe') || (res.parsed_data.inframe_coding_outcome && res.parsed_data.inframe_coding_outcome.kind)) {
        _mechStrong = 'coding in-frame indel (splice secondary)';
    } else if (_mechCsq.includes('stop_lost') || res.parsed_data.stop_lost_extension) {
        _mechStrong = 'coding stop-lost → 3′ extension';
    } else if (_mechCsq.includes('start_lost')) {
        _mechStrong = 'coding start-lost → next-Met / residual ORF';
    }
    exonicFsPrimaryPill = `<div class="eval-allele-wide"><span class="data-pill" style="border-color: #38bdf8; background: rgba(56, 189, 248, 0.12); color: #7dd3fc; display: block; max-width: fit-content;">Primary mechanism: <strong>${_mechStrong}</strong><br><span style="font-size:11px;font-weight:normal;opacity:0.9;margin-top:4px;display:inline-block;line-height:1.5;">SpliceAI cryptic / exon-skip models are secondary unless RNA confirms otherwise.</span></span></div>`;
}

let clingenPill = buildClinGenPill(res.parsed_data);


let grPill = `<span class="data-pill" style="border-color: rgba(255,255,255,0.2); background: rgba(255, 255, 255, 0.05); color: #e2e8f0;">GeneReviews: <strong><a href="${res.parsed_data.genereviews_link}" target="_blank" style="color:#e2e8f0; text-decoration: underline;">Search Title</a></strong></span>`;

let litPillId = "litPill_" + Date.now();
let litPill = false ? `<span id="${litPillId}" class="data-pill" style="border-color: #f59e0b; background: rgba(245, 158, 11, 0.1); color: #fcd34d;">PDF Download: <strong>In Progress...</strong></span>` : '';

let hgmdBadge = `<span class="data-pill">HGMD: <strong>Not found</strong></span>`;
if (res.parsed_data.hgmd_local && res.parsed_data.hgmd_local !== "HGMD: Not Found") {
    let hgmdText = res.parsed_data.hgmd_local.replace("HGMD: ", "");
    hgmdText = hgmdText.replace(/\[PMID: ([\d.]+)\]/, (match, pmid) => {
        let cleanPmid = pmid.replace(".0", "");
        return `[<a href="https://pubmed.ncbi.nlm.nih.gov/${cleanPmid}/" target="_blank" style="color:#fcd34d; text-decoration:underline;">PMID: ${cleanPmid}</a>]`;
    });
    hgmdBadge = `<span class="data-pill" style="border-color: #f59e0b; background: rgba(245, 158, 11, 0.1); color: #fcd34d;">HGMD: <strong>${hgmdText}</strong></span>`;
}
if (Array.isArray(res.parsed_data.hgmd_excel_pmids) && res.parsed_data.hgmd_excel_pmids.length > 0) {
    const seen = new Set();
    const uniq = [];
    for (const p of res.parsed_data.hgmd_excel_pmids) {
        const s = String(p).replace(/\.0$/, '').trim();
        if (s && !seen.has(s)) {
            seen.add(s);
            uniq.push(s);
        }
    }
    if (uniq.length > 0) {
        const links = uniq.map(p =>
            `<a href="https://pubmed.ncbi.nlm.nih.gov/${p}/" target="_blank" style="color:#fcd34d;text-decoration:underline;">${p}</a>`
        ).join(', ');
        const tail = ` · <span style="font-weight:600;">PMIDs</span> (${uniq.length}): ${links}`;
        if (res.parsed_data.hgmd_local && res.parsed_data.hgmd_local !== "HGMD: Not Found") {
            hgmdBadge = hgmdBadge.replace('</strong></span>', `${tail}</strong></span>`);
        } else {
            hgmdBadge = `<span class="data-pill" style="border-color: #f59e0b; background: rgba(245, 158, 11, 0.1); color: #fcd34d;">HGMD: <strong>${tail}</strong></span>`;
        }
    }
}

function buildLiteratureIndexSection(idx) {
    if (!idx || !idx.available || !(idx.hit_count > 0) || !Array.isArray(idx.papers) || !idx.papers.length) {
        return '';
    }
    const overlap = new Set((idx.hgmd_overlap_pmids || []).map(String));
    const cards = idx.papers.map((paper) => {
        const pmid = esc(paper.pmid || '');
        const url = esc(paper.pubmed_url || (`https://pubmed.ncbi.nlm.nih.gov/${paper.pmid}/`));
        const hgmdTag = overlap.has(String(paper.pmid))
            ? ' <span style="color:#fcd34d;font-weight:600;">(HGMD PMID for this variant)</span>'
            : '';
        const rawSummary = String(paper.summary || '').trim();
        const shortSummary = rawSummary.length > 180 ? (rawSummary.slice(0, 177) + '…') : rawSummary;
        const summaryHtml = `<p style="margin:0 0 0.35rem;font-size:0.95rem;line-height:1.4;color:#e2e8f0;font-weight:500;">${
            shortSummary ? esc(shortSummary) : 'No one-sentence summary for this PMID.'
        }</p>`;
        const abstract = String(paper.abstract || '').trim();
        const abstractHtml = abstract
            ? `<p style="margin:0 0 0.45rem;font-size:0.88rem;line-height:1.45;color:#94a3b8;">${esc(abstract)}</p>`
            : '';
        const lines = (paper.variants || []).map((v) => {
            const line = v.line || [
                v.variant || '',
                v.source ? `found in: ${v.source}` : '',
            ].filter(Boolean).join(' — ');
            return `<p style="margin:0.28rem 0 0;font-size:0.88rem;line-height:1.45;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#cbd5e1;">${esc(line)}</p>`;
        }).join('');
        const more = paper.extra
            ? `<p style="margin:0.28rem 0 0;font-size:0.85rem;color:#94a3b8;">${esc(String(paper.extra))} more in this paper</p>`
            : '';
        return `<article style="margin-bottom:14px;">
          <p style="margin:0 0 0.35rem;font-size:0.95rem;"><a href="${url}" target="_blank" rel="noopener" style="color:#38bdf8;text-decoration:underline;font-weight:600;">PMID ${pmid}</a>${hgmdTag}</p>
          ${summaryHtml}
          ${abstractHtml}
          ${lines}${more}
        </article>`;
    }).join('');
    const q = idx.query ? `<span style="color:#94a3b8;font-weight:400;"> · query ${esc(idx.query)}</span>` : '';
    return `<section class="eval-section" style="border-color: rgba(56, 189, 248, 0.35); background: rgba(56, 189, 248, 0.06);">
  <h3 class="eval-section-title" style="color:#7dd3fc;border-bottom-color: rgba(56,189,248,0.25);">Literature Index${q}</h3>
  <p style="margin:0 0 0.75rem;font-size:0.9rem;color:#cbd5e1;">${esc(idx.message || '')}</p>
  ${cards}
</section>`;
}
const literatureIndexHtml = buildLiteratureIndexSection(res.parsed_data.literature_index);

// Render Web Data
const displayCsq = res.parsed_data.original_consequence || res.parsed_data.consequence || '';
const _csqLow = String(displayCsq || '').toLowerCase();
const _isSpliceCtx = (
    _csqLow.includes('splice')
    || _csqLow === 'intron_variant'
    || !!(res.parsed_data.splice_frame_math || '').trim()
    || !!(res.parsed_data.splice_products_panel_html || '').trim()
    || res.parsed_data.canonical_splice_junction
);
let _svPayload = res.parsed_data.splice_viz || null;
if (_svPayload && res.parsed_data.met_reinitiation) {
    const loc = nextMetLocus(res.parsed_data);
    if (loc && loc.exon && loc.met > 1) {
        _svPayload = Object.assign({}, _svPayload, {
            next_met_reinitiation: true,
            next_met_exon_rank: loc.exon,
            next_met_aa: loc.met,
            next_met_nt_in_exon: loc.nt,
            first_mrna_utr: _svPayload.first_mrna_utr || !!res.parsed_data.first_mrna_exon_is_non_coding,
        });
    }
}
if (!_svPayload && _isSpliceCtx) {
    _svPayload = {
        eligible: false,
        reason: 'Splice exon map not in this saved run — re-run the batch entry after restarting workbench so maps are rebuilt.',
    };
}
const transcriptMapHtml = _svPayload && _svPayload.reference_only
    ? buildSpliceVizHtml(_svPayload, { section: 'reference' })
    : '';
const spliceMapHtml = _svPayload && !_svPayload.reference_only
    ? buildSpliceVizHtml(_svPayload)
    : (_svPayload && _svPayload.eligible === false && _svPayload.reason
        ? buildSpliceVizHtml(_svPayload)
        : '');
let _jaPayload = res.parsed_data.junction_align_viz || null;
if (!_jaPayload && _isSpliceCtx) {
    _jaPayload = {
        eligible: false,
        reason: 'Junction sequence map not in this saved run — re-run the batch entry after restarting workbench.',
    };
}
const junctionAlignHtml = (typeof buildJunctionAlignLauncher === 'function' && _jaPayload)
    ? buildJunctionAlignLauncher(_jaPayload)
    : (_jaPayload && _jaPayload.eligible === false && _jaPayload.reason
        ? `<div style="width:100%;margin-top:10px;padding:8px 10px;font-size:0.8rem;color:#94a3b8;border-radius:6px;border:1px dashed rgba(255,255,255,0.12);">Junction map: ${String(_jaPayload.reason).replace(/</g, '&lt;')}</div>`
        : '');
const _truncBp = (s, maxLen) => {
    const t = String(s || '');
    return t.length <= maxLen ? t : t.slice(0, maxLen) + '…';
};
let junctionInsertHtml = '';
if (res.parsed_data.cryptic_inserted_cdna) {
    const _jIns = String(res.parsed_data.cryptic_inserted_cdna);
    const _jShow = _truncBp(_jIns, 20);
    const _jGain = res.parsed_data.cryptic_insert_triplet_decode
        ? `<div style="margin-top:6px;color:#d1fae5;font-size:0.9em;"><strong>Gain math:</strong> ${String(res.parsed_data.cryptic_insert_triplet_decode).replace(/</g, '&lt;')}</div>`
        : ' <span style="color:#94a3b8;">(see Logic / Cryptic for frame and PTC)</span>';
    junctionInsertHtml = `<div style="padding: 8px 12px; background: rgba(236, 253, 245, 0.06); border-radius: 4px; font-size: 0.85em; color: #a7f3d0; line-height: 1.4;"><strong style="color:#6ee7b7;">Junction insert (resolved cDNA):</strong> <code style="color:#ecfdf5;">${_jShow}</code> <span style="color:#94a3b8;">(${_jIns.length} bp${_jIns.length > 20 ? ', first 20 shown' : ''})</span>${_jGain}</div>`;
}
const nmdNarrativeOnly = stripNmdMathCatalogue(res.parsed_data.nmd_math);
const nmdNarrativeHtml = nmdNarrativeOnly
    ? `<div style="padding: 10px; background: rgba(255, 255, 255, 0.05); border-radius: 4px; font-size: 0.9em; color: #e2e8f0; line-height: 1.4;"><strong>Truncation &amp; NMD math:</strong> ${nmdNarrativeOnly}</div>`
    : '';
const noncodingCurationHtml = buildNoncodingCurationHtml(res.parsed_data);
const noncodingTrackPill = res.parsed_data.noncoding_track
    ? `<span class="data-pill" style="border-color:#38bdf8;background:rgba(14,165,233,0.12);color:#7dd3fc;">Track: <strong>Noncoding RNA (${esc((res.parsed_data.hgvs_dna_kind || 'n').toUpperCase())}.)</strong></span>`
    : '';
function clinvarPillText(sig) {
  const text = String(sig || '');
  const low = text.toLowerCase();
  const found = [];
  if (/\blikely pathogenic\b/.test(low)) found.push('LP');
  if (/\bpathogenic\b/.test(low.replace(/\blikely pathogenic\b/g, ' '))) found.push('P');
  if (/\buncertain significance\b/.test(low)) found.push('VUS');
  if (/\blikely benign\b/.test(low)) found.push('LB');
  if (/\bbenign\b/.test(low.replace(/\blikely benign\b/g, ' '))) found.push('B');
  const labels = ['P', 'LP', 'VUS', 'LB', 'B'].filter((label) => found.indexOf(label) >= 0);
  if (labels.length) return labels.join(' / ');
  return text || 'Link';
}
const _seqMapExons = (res.parsed_data.splice_viz && (res.parsed_data.splice_viz.exons_full || res.parsed_data.splice_viz.exons)) || [];
const sequenceMapLauncher = (typeof buildSequenceMapLauncher === 'function')
  ? buildSequenceMapLauncher(res.parsed_data.sequence_map_viz, {
      gene: res.effective_gene || res.parsed_data.gene_symbol || res.parsed_data.gene || '',
      cDot: res.parsed_data.c_dot || res.parsed_data.hgvs_c || '',
      variantExon: res.parsed_data.variant_exon ?? res.parsed_data.snpeff_exon_rank ?? null,
      exons: _seqMapExons,
    })
  : '';
const panelHtml = `
<section class="eval-section">
  <h3 class="eval-section-title">Variant annotation</h3>
  <div class="eval-pill-row">
${noncodingTrackPill}
<span class="data-pill">Consequence: <strong>${esc(displayCsq)}</strong></span>
${(!res.parsed_data.noncoding_track && res.parsed_data.hgvs_p) ? `<span class="data-pill">p. Notation: <strong>${esc(res.parsed_data.hgvs_p)}</strong></span>` : ''}
<span class="data-pill">CADD: <strong>${res.parsed_data.cadd_phred}</strong></span>
<span class="data-pill">REVEL: <strong>${res.parsed_data.revel_score || 'N/A'}</strong></span>
<span class="data-pill">gnomAD AF: <strong>${res.parsed_data.gnomad_af != null ? Number(res.parsed_data.gnomad_af).toFixed(6) : 'N/A'}</strong>${res.parsed_data.gnomad_nhomalt != null ? ` · hom <strong>${res.parsed_data.gnomad_nhomalt}</strong>` : ''}</span>
${exonPill}
${nmdPill}
${truncPill}
${truncThresholdPill}
${nextMetPill}
${inframePreservedPill}
  </div>
  ${transcriptMapHtml}
  ${sequenceMapLauncher}
</section>
<section class="eval-section">
  <h3 class="eval-section-title eval-section-title--with-source">In silico splicing ${spliceInSilicoSourceLabel(res.parsed_data)}</h3>
  <div class="eval-spliceai-row">
${spliceaiPill}
  </div>
  <div class="eval-pangolin-row">
${pangolinPill}
  </div>
  <div class="eval-substack">
${res.parsed_data.spliceai_narrative ? `<div style="padding: 10px 12px; background: rgba(56, 189, 248, 0.08); border-radius: 4px; font-size: 0.9em; color: #e0f2fe; line-height: 1.45;"><strong style="color:#7dd3fc;">${codingLofOwnsPrimaryProduct(res.parsed_data) ? 'Alternate SpliceAI note:' : 'SpliceAI summary:'}</strong> ${res.parsed_data.spliceai_narrative.replace(/</g, '&lt;')}</div>` : ''}
${((res.parsed_data.spliceai_junction_model_preferred || res.parsed_data.spliceai_competing_splice_isoforms) && res.parsed_data.splice_model_interpretation) ? `<div style="padding: 10px 12px; background: rgba(16, 185, 129, 0.08); border-radius: 4px; font-size: 0.88em; color: #d1fae5; line-height: 1.45;"><strong style="color:#6ee7b7;">Splice model:</strong> ${String(res.parsed_data.splice_model_interpretation).replace(/</g, '&lt;')}</div>` : ''}
${junctionInsertHtml}
${(res.parsed_data.nmd_junction_model_truncation_fraction != null && res.parsed_data.nmd_junction_model_truncation_fraction !== undefined && !res.parsed_data.splice_suppress_parallel_junction_ui) ? `<div style="padding: 8px 12px; background: rgba(59, 130, 246, 0.08); border-radius: 4px; font-size: 0.85em; color: #dbeafe; line-height: 1.4;"><strong style="color:#93c5fd;">Cryptic junction isoform</strong> (acceptor/donor gain product): &approx; <strong>${(100 * res.parsed_data.nmd_junction_model_truncation_fraction).toFixed(1)}%</strong> C-term lost${res.parsed_data.junction_model_hgvs_p ? ` — ${res.parsed_data.junction_model_hgvs_p}` : ''}. <span style="color:#94a3b8;">Parallel to whole-exon skip when SpliceAI shows competing gain vs loss.</span></div>` : ''}
${res.parsed_data.splice_products_panel_html ? `<div class="splice-products-panel" style="padding: 10px 12px; background: rgba(255, 255, 255, 0.05); border-radius: 4px; font-size: 0.9em; color: var(--sv-ink, #e2e8f0); line-height: 1.5;"><strong style="color:#93c5fd;">Splice products</strong> <span style="color:var(--sv-muted,#94a3b8);font-size:0.82em;display:block;margin:4px 0 10px;">Each product uses the same field order: SpliceAI signal → geometry → frame → protein → PTC → length → NMD${res.parsed_data.early_oof_exon_skip_next_met ? ' → 5′ next Met' : ''}.</span>${(/Isoform summary/i.test(res.parsed_data.splice_products_panel_html) ? '' : (isoformSummaryHtml(res.parsed_data) ? isoformSummaryHtml(res.parsed_data) + '<br><br>' : ''))}${earlyOofNextMetNarrative(res.parsed_data.splice_products_panel_html, res.parsed_data)}</div>` : ''}
${!res.parsed_data.splice_products_panel_html && res.parsed_data.splice_frame_math ? `<div style="padding: 10px; background: rgba(255, 255, 255, 0.05); border-radius: 4px; font-size: 0.9em; color: #e2e8f0; line-height: 1.4;"><strong>Splice products:</strong> ${res.parsed_data.splice_frame_math}</div>` : ''}
${!res.parsed_data.splice_products_panel_html && res.parsed_data.spliceai_secondary_splice_frame_math ? `<div style="padding: 10px; background: rgba(251, 191, 36, 0.07); border-radius: 4px; font-size: 0.9em; color: #fef3c7; line-height: 1.45;"><strong style="color:#fcd34d;">Parallel whole-exon skip (second splice-site hypothesis)</strong>${res.parsed_data.spliceai_secondary_splice_frame_math}</div>` : ''}
${!res.parsed_data.splice_products_panel_html && res.parsed_data.deep_intronic_primary_splice_math ? `<div style="padding: 10px; background: rgba(16, 185, 129, 0.08); border-radius: 4px; font-size: 0.9em; color: #d1fae5; line-height: 1.45;"><strong style="color:#6ee7b7;">Splice products — primary</strong><div style="margin-top:8px;">${res.parsed_data.deep_intronic_primary_splice_math}</div></div>` : ''}
${!res.parsed_data.splice_products_panel_html && res.parsed_data.deep_intronic_alternate_splice_math ? `<div style="padding: 10px; background: rgba(251, 191, 36, 0.07); border-radius: 4px; font-size: 0.9em; color: #fef3c7; line-height: 1.45;"><strong style="color:#fcd34d;">Splice products — alternate</strong><div style="margin-top:8px;">${res.parsed_data.deep_intronic_alternate_splice_math}</div></div>` : ''}
${!res.parsed_data.splice_products_panel_html && res.parsed_data.deep_intronic_alternate2_splice_math ? `<div style="padding: 10px; background: rgba(251, 191, 36, 0.07); border-radius: 4px; font-size: 0.9em; color: #fef3c7; line-height: 1.45;"><strong style="color:#fcd34d;">Splice products — alternate (b)</strong><div style="margin-top:8px;">${res.parsed_data.deep_intronic_alternate2_splice_math}</div></div>` : ''}
${spliceMapHtml}
${junctionAlignHtml}
${res.parsed_data.splice_math_error ? `<div style="padding: 10px; background: rgba(245, 158, 11, 0.1); border-radius: 4px; font-size: 0.9em; color: #f59e0b; line-height: 1.4;"><strong>Splice Structural Math:</strong> ${res.parsed_data.splice_math_error}</div>` : ''}
  </div>
</section>
${(res.parsed_data.nmd_math || res.parsed_data.nmd_math_error || res.parsed_data.deep_intronic_splice_html) ? `
<section class="eval-section">
  <h3 class="eval-section-title">NMD & deep intronic context</h3>
  <div class="eval-substack">
${nmdNarrativeHtml}
${res.parsed_data.nmd_math_error ? `<div style="padding: 10px; background: rgba(245, 158, 11, 0.1); border-radius: 4px; font-size: 0.9em; color: #f59e0b; line-height: 1.4;"><strong>NMD Structural Math:</strong> ${res.parsed_data.nmd_math_error}</div>` : ''}
${res.parsed_data.deep_intronic_splice_html ? `<div style="padding: 10px; background: rgba(255, 255, 255, 0.05); border-radius: 4px; font-size: 0.9em; color: #e2e8f0; line-height: 1.45;"><strong>Deep intronic splice scan:</strong> ${res.parsed_data.deep_intronic_splice_html}</div>` : ''}
  </div>
</section>` : ''}
${noncodingCurationHtml}
<section class="eval-section">
  <h3 class="eval-section-title">ClinVar, HGMD & external links</h3>
  <div class="eval-pill-row">
<span class="data-pill">ClinVar: <strong>
    ${res.parsed_data.clinvar_rcv ? `<a href="https://www.ncbi.nlm.nih.gov/clinvar/variation/${res.parsed_data.clinvar_rcv}/" target="_blank" style="color:var(--primary); text-decoration:underline;">${clinvarPillText(res.parsed_data.clinvar_sig)}</a>` : `<a href="${res.parsed_data.clinvar_search_link || res.parsed_data.c_allele_search_link || '#'}" target="_blank" style="color:var(--text-muted); text-decoration:underline;">Search</a>`}
</strong></span>
${hgmdBadge}
${(() => {
  const note = String(res.parsed_data.ps4_hgmd_check || '').trim();
  if (!note) return '';
  return `<div class="eval-allele-wide" style="margin-top:8px;"><span class="data-pill" style="border-color:#38bdf8;background:rgba(14,165,233,0.12);color:#7dd3fc;display:block;max-width:fit-content;">PS4 suggestive — check papers. <strong>Not applied.</strong> ${esc(note)}</span></div>`;
})()}
${clingenPill}
${grPill}
${(!res.parsed_data.noncoding_track && res.parsed_data.uniprot_link) ? `<span class="data-pill">UniProt: <strong><a href="${res.parsed_data.uniprot_link}" target="_blank" style="color:var(--primary); text-decoration:underline;">View Target</a></strong></span>` : ''}
${(() => {
  const pd = res.parsed_data;
  if (pd.noncoding_track || !pd.uniprot_domain_checked || showTruncEvidencePills) return '';
  if (pd.has_critical_domain) {
    const aa = Number(pd.uniprot_residue || pd.protein_start || 0);
    const note = String(pd.uniprot_coordinate_note || '').trim();
    const structures = (pd.uniprot_secondary_structure || []).map((item) => String(item || '').trim()).filter(Boolean);
    let text = String(pd.critical_domain_names || 'Functional region');
    if (aa > 0) text += ' at aa ' + aa;
    if (note) text += ' [' + note + ']';
    if (structures.length) text += '. Secondary structure: ' + structures.join('; ');
    return `<span class="data-pill" style="border-color:#fca5a5;background:rgba(239,68,68,0.1);color:#fca5a5;">UniProt feature: <strong>${esc(text)}</strong></span>`;
  }
  return `<span class="data-pill">UniProt feature: <strong>None at this residue</strong></span>`;
})()}
${(() => {
  const md = res.parsed_data;
  if (md.noncoding_track || !md.metadome_checked || md.metadome_status === 'skipped') return '';
  const href = esc(md.metadome_link || 'https://stuart.radboudumc.nl/metadome/');
  if (md.metadome_status === 'ready' && md.metadome_summary) {
    const intolerant = md.metadome_intolerant;
    const border = intolerant ? '#fca5a5' : '#7dd3fc';
    const bg = intolerant ? 'rgba(239,68,68,0.1)' : 'rgba(14,165,233,0.1)';
    const color = intolerant ? '#fca5a5' : '#7dd3fc';
    return `<span class="data-pill" style="border-color:${border};background:${bg};color:${color};">MetaDome: <strong>${esc(md.metadome_summary)}</strong> <a href="${href}" target="_blank" style="color:${color};text-decoration:underline;">Open</a></span>`;
  }
  if (md.metadome_status === 'processing') {
    return `<span class="data-pill" style="border-color:#fbbf24;background:rgba(251,191,36,0.1);color:#fbbf24;">MetaDome: <strong>building…</strong> <a href="${href}" target="_blank" style="color:#fbbf24;text-decoration:underline;">Open</a></span>`;
  }
  if (md.metadome_link) {
    return `<span class="data-pill">MetaDome: <strong><a href="${href}" target="_blank" style="color:var(--primary);text-decoration:underline;">Open</a></strong>${md.metadome_error ? ` <span style="opacity:0.75;">(${esc(md.metadome_error)})</span>` : ''}</span>`;
  }
  return '';
})()}
<span class="data-pill">Google Scholar: <strong><a href="${res.parsed_data.google_scholar_link}" target="_blank" style="color:var(--primary); text-decoration:underline;">Search</a></strong></span>
  </div>
</section>
<section class="eval-section">
  <h3 class="eval-section-title">Allele context, automation & literature status</h3>
  <div class="eval-allele-stack">
${refseqSynonymPill}
${clinvarScanPill}
${junctionDelPill}
${exonicFsPrimaryPill}
${altPill}
${ps1Pill}
${pm5LocalPill}
${hotspotPill}
${upstreamListHtml}
${autoPill}
${downstreamHitsHtml}
${scrambledPill}
${skippedExonPill}
${deletedRegionPill}
${domainPill}
${litPill}${mechanismAlertPill}
  </div>
</section>
${literatureIndexHtml}
${(res.parsed_data && res.parsed_data.clinical_publication_summary_html) ? `<section class="eval-section" style="border-color: rgba(251, 191, 36, 0.35); background: rgba(251, 191, 36, 0.06);"><h3 class="eval-section-title" style="color:#fcd34d;border-bottom-color: rgba(251,191,36,0.25);">Clinical summary (for reports)</h3><div style="font-size: 0.95em;">${res.parsed_data.clinical_publication_summary_html}</div></section>` : ''}
${(res.literature && res.literature.clinical_summary) ? literatureReviewSection('Clinical Literature Review', '#c084fc', 'rgba(192, 132, 252, 0.35)', 'rgba(139, 92, 246, 0.08)', res.literature.clinical_summary, clinicalLiteratureSpecHtml()) : (res.literature && res.literature.clinical_error ? `<section class="eval-section"><p class="banner warn">Literature clinical summary: ${esc(res.literature.clinical_error)}</p></section>` : '')}
${(res.literature && res.literature.functional_summary) ? literatureReviewSection('Functional Studies Review', '#34d399', 'rgba(16, 185, 129, 0.35)', 'rgba(16, 185, 129, 0.06)', res.literature.functional_summary, '') : ''}
${res.parsed_data.logic_explanation ? `<section class="eval-section logic-evidence-section"><h3 class="eval-section-title">Evidence</h3>${presentLogicEvidence(res.parsed_data.logic_explanation, res.parsed_data)}</section>` : ''}
      `;
    return {
      html: unlinkDeadHgmd(panelHtml),
      copyText: buildReviewCopyText(res, { csq, displayCsq }),
    };
  }

  function buildReviewCopyText(res, ctx) {
    if (typeof CopyPasteBuilder !== 'undefined' && CopyPasteBuilder.buildCopyPasteText) {
      return CopyPasteBuilder.buildCopyPasteText(res, ctx);
    }
    const pd = res.parsed_data || {};
    const displayCsq = ctx.displayCsq || ctx.csq || '';
    if (pd.logic_explanation_plaintext) return String(pd.logic_explanation_plaintext).trim();
    return 'Consequence: ' + displayCsq;
  }

  global.ClassifierParsedPanel = { renderClassifierParsedPanel, stripHtmlForCopy, buildReviewCopyText };
})(typeof window !== 'undefined' ? window : this);
