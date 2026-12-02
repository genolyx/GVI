/**
 * Sequence map — CDS bases + amino acids around the allele.
 * Payload: parsed_data.sequence_map_viz from analyze API.
 * Opens in its own modal window (not inline).
 */
(function (global) {
    'use strict';

    const CELL_W = 16;
    const AA_COLORS = {
        changed: { bg: 'rgba(239,68,68,0.45)', border: '#ef4444', color: '#fee2e2' },
        stop: { bg: 'rgba(244,63,94,0.75)', border: '#fb7185', color: '#fff' },
        normal: { bg: 'rgba(99,102,241,0.28)', border: '#818cf8', color: '#e0e7ff' },
        exon: { bg: 'rgba(59,130,246,0.35)', border: '#3b82f6', color: '#dbeafe' },
        intron: { bg: 'rgba(100,116,139,0.35)', border: '#94a3b8', color: '#cbd5e1' },
        splice_ag: { bg: 'rgba(245,158,11,0.4)', border: '#fbbf24', color: '#fef3c7' },
        splice_gt: { bg: 'rgba(245,158,11,0.4)', border: '#fbbf24', color: '#fef3c7' },
        variant: { bg: 'rgba(239,68,68,0.55)', border: '#ef4444', color: '#fee2e2' },
        gap: { bg: 'rgba(15,23,42,0.35)', border: '#f43f5e', color: '#fb7185' },
        utr: { bg: 'rgba(45,212,191,0.28)', border: '#2dd4bf', color: '#ccfbf1' },
    };
    const PLP_KIND = {
        same_aa: { color: '#fbbf24', label: 'Same AA change (PS1)', short: 'PS1' },
        same_residue: { color: '#fb923c', label: 'Same residue · other change (PM5)', short: 'PM5' },
        same_nt: { color: '#f472b6', label: 'Same nucleotide / locus P/LP', short: 'nt' },
        nearby: { color: '#2dd4bf', label: 'Nearby residue P/LP (±5 aa)', short: 'near' },
    };

    function esc(s) {
        return String(s || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function ensureModalShell() {
        let el = document.getElementById('sequenceMapModal');
        if (el) return el;
        el = document.createElement('div');
        el.id = 'sequenceMapModal';
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        el.style.cssText = [
            'display:none', 'position:fixed', 'inset:0', 'z-index:12100',
            'background:rgba(2,6,23,0.9)', 'align-items:center', 'justify-content:center',
            'padding:16px', 'box-sizing:border-box',
        ].join(';');
        el.innerHTML = [
            '<div id="sequenceMapPanel" style="',
            'max-width:min(1180px,98vw);min-height:min(560px,86vh);max-height:94vh;overflow:auto;',
            'background:linear-gradient(165deg,#0b1220,#152033);',
            'border:1px solid rgba(125,211,252,0.25);border-radius:14px;',
            'padding:16px 18px 22px;box-shadow:0 24px 60px rgba(0,0,0,0.65);',
            'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#e2e8f0;',
            '">',
            '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:10px;">',
            '<div>',
            '<div id="smModalTitle" style="font-family:Outfit,system-ui,sans-serif;font-size:1.08rem;font-weight:600;color:#7dd3fc;"></div>',
            '<div id="smModalSubtitle" style="font-family:Outfit,system-ui,sans-serif;font-size:0.76rem;color:#94a3b8;margin-top:3px;"></div>',
            '</div>',
            '<button type="button" id="smModalClose" aria-label="Close" style="',
            'flex:0 0 auto;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.06);',
            'color:#f8fafc;border-radius:8px;padding:6px 12px;cursor:pointer;font-size:0.85rem;',
            'font-family:Outfit,system-ui,sans-serif;',
            '">Close</button>',
            '</div>',
            '<div id="smModalBody"></div>',
            '<div id="smModalLegend" style="margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08);',
            'font-family:Outfit,system-ui,sans-serif;font-size:0.7rem;color:#94a3b8;display:flex;flex-wrap:wrap;gap:10px;"></div>',
            '</div>',
        ].join('');
        document.body.appendChild(el);
        el.addEventListener('click', function (ev) {
            if (ev.target === el) closeSequenceMapModal();
        });
        document.getElementById('smModalClose').addEventListener('click', closeSequenceMapModal);
        document.addEventListener('keydown', function (ev) {
            if (ev.key === 'Escape') closeSequenceMapModal();
        });
        return el;
    }

    function renderGeneStrip(strip) {
        if (!strip || !(strip.exons || []).length) return '';
        const pin = strip.variant_exon != null ? parseInt(strip.variant_exon, 10) : null;
        const stopEx = strip.stop_exon != null ? parseInt(strip.stop_exon, 10) : null;
        const parts = [];
        parts.push('<div style="margin-bottom:12px;padding:10px 12px;border-radius:8px;'
            + 'background:rgba(15,23,42,0.55);border:1px solid rgba(148,163,184,0.2);">');
        let head = 'Transcript context';
        if (strip.gene) head += ' · <strong style="color:#e2e8f0;">' + esc(strip.gene) + '</strong>';
        if (strip.c_dot) head += ' · <span style="color:#7dd3fc;">' + esc(strip.c_dot) + '</span>';
        if (pin) head += ' · <span style="color:#fbbf24;">variant E' + pin + '</span>';
        if (stopEx) {
            head += (pin && stopEx === pin)
                ? ' · <span style="color:#fb7185;">PTC in E' + stopEx + '</span>'
                : ' · <span style="color:#fb7185;">PTC E' + stopEx
                    + (strip.new_stop_aa ? (' (aa ' + esc(String(strip.new_stop_aa)) + ')') : '')
                    + '</span>';
        }
        parts.push('<div style="font-family:Outfit,sans-serif;font-size:0.72rem;color:#94a3b8;margin-bottom:8px;">'
            + head + '</div>');
        parts.push('<div style="display:flex;align-items:flex-end;gap:3px;overflow-x:auto;">');
        strip.exons.forEach(function (ex, idx) {
            const r = parseInt(ex.rank, 10);
            const len = Math.max(1, parseInt(ex.len_bp, 10) || 40);
            const w = Math.max(16, Math.min(48, Math.round(Math.sqrt(len) * 2)));
            const isPin = pin != null && r === pin;
            const isStop = stopEx != null && r === stopEx;
            let bg = 'rgba(59,130,246,0.25)';
            let bd = '1px solid rgba(99,179,237,0.4)';
            let tip = 'E' + r;
            if (isPin && isStop) {
                bg = 'rgba(251,191,36,0.35)';
                bd = '2px solid #fb7185';
                tip = 'E' + r + ' · variant + PTC';
            } else if (isPin) {
                bg = 'rgba(251,191,36,0.4)';
                bd = '2px solid #fbbf24';
                tip = 'E' + r + ' · variant';
            } else if (isStop) {
                bg = 'rgba(244,63,94,0.35)';
                bd = '2px solid #fb7185';
                tip = 'E' + r + ' · PTC / Ter'
                    + (strip.new_stop_aa ? (' at aa ' + strip.new_stop_aa) : '');
            }
            parts.push('<div title="' + esc(tip) + '" style="flex:0 0 ' + w + 'px;height:20px;border-radius:3px;'
                + 'background:' + bg + ';border:' + bd + ';'
                + 'display:flex;align-items:center;justify-content:center;position:relative;">'
                + '<span style="font-family:Outfit,sans-serif;font-size:0.55rem;font-weight:700;color:#e2e8f0;">'
                + r + '</span></div>');
            if (idx < strip.exons.length - 1) {
                parts.push('<div style="flex:0 0 5px;height:2px;margin-bottom:9px;background:rgba(148,163,184,0.35);"></div>');
            }
        });
        parts.push('</div></div>');
        return parts.join('');
    }

    function renderDnaRow(label, bases, spans) {
        const parts = [];
        parts.push('<div style="display:flex;align-items:flex-start;gap:8px;margin-bottom:4px;">');
        parts.push('<div style="flex:0 0 88px;font-family:Outfit,sans-serif;font-size:0.72rem;font-weight:600;'
            + 'color:#a7f3d0;padding-top:4px;">' + esc(label) + '</div>');
        parts.push('<div style="white-space:nowrap;line-height:1;">');
        (bases || []).forEach(function (b, i) {
            const isGap = b.kind === 'gap' || b.nt === '·';
            const isVar = !isGap && (b.kind === 'variant' || (spans || []).some(function (sp) {
                return sp.kind === 'variant' && i >= sp.start && i < sp.end;
            }));
            const excised = !isGap && (b.kind === 'exon_deleted' || (spans || []).some(function (sp) {
                return (sp.kind === 'exon_skip' || sp.kind === 'exon_deleted') && i >= sp.start && i < sp.end;
            }));
            let st = AA_COLORS.exon;
            if (isGap) st = AA_COLORS.gap;
            else if (excised) st = { bg: 'transparent', border: 'rgba(244,63,94,0.75)', color: '#fecdd3' };
            else if (isVar) st = AA_COLORS.variant;
            else if (b.kind === 'intron') st = AA_COLORS.intron;
            else if (b.kind === 'splice_ag') st = AA_COLORS.splice_ag;
            else if (b.kind === 'splice_gt') st = AA_COLORS.splice_gt;
            else if (b.kind === 'utr') st = AA_COLORS.utr;
            const under = (isVar || isGap || b.deleted) ? 'border-bottom:3px solid #ef4444;' : '';
            const extra = (isGap || excised)
                ? 'opacity:0.95;background:repeating-linear-gradient(135deg,rgba(244,63,94,0.28),rgba(244,63,94,0.28) 3px,rgba(15,23,42,0.45) 3px,rgba(15,23,42,0.45) 6px);'
                : '';
            parts.push('<span title="' + esc((b.hgvs || '') + ' · ' + b.nt) + '" style="display:inline-block;width:'
                + CELL_W + 'px;text-align:center;box-sizing:border-box;padding:3px 0;margin:0;border-radius:2px;'
                + 'background:' + st.bg + ';border:1px solid ' + st.border + ';color:' + st.color + ';'
                + under + extra + '">' + esc(isGap ? '·' : b.nt) + '</span>');
        });
        parts.push('</div></div>');
        return parts.join('');
    }

    function aaIndexOnDna(a, dnaBases) {
        if (!dnaBases || !dnaBases.length) return -1;
        let idx = dnaBases.findIndex(function (b) {
            return b.cds_pos === a.cds_start || b.ref_cds_pos === a.cds_start;
        });
        if (idx >= 0) return idx;
        // Prefer codon_role 0 when present (junction maps often start mid-codon).
        idx = dnaBases.findIndex(function (b) {
            return b.aa_pos === a.aa_pos && b.codon_role === 0;
        });
        if (idx >= 0) return idx;
        idx = dnaBases.findIndex(function (b) { return b.aa_pos === a.aa_pos; });
        return idx;
    }

    /** Span AA over exon DNA cells for this residue. Incomplete edge codons are omitted. */
    function aaSpanOnDna(a, dnaBases) {
        if (!dnaBases || !dnaBases.length || a == null) return null;
        const hits = [];
        dnaBases.forEach(function (b, i) {
            // Only true exon/CDS cells — never intron, AG/GT, or splice-site variant paint.
            if (b.aa_pos !== a.aa_pos) return;
            if (b.kind === 'intron' || b.kind === 'splice_ag' || b.kind === 'splice_gt'
                || b.kind === 'gap') return;
            if (b.kind === 'variant' && (b.cds_pos == null)) return;
            if (b.cds_pos == null && b.kind !== 'exon' && b.kind !== 'variant' && b.kind !== 'utr') return;
            hits.push(i);
        });
        if (hits.length) {
            // Junction / window edges often start mid-codon (e.g. 2 nt of Gln).
            // Don't draw a 1–2 bp "amino acid" — only complete codons.
            if (hits.length < 3) return null;
            var spanBases = hits[hits.length - 1] - hits[0] + 1;
            var spansJunction = spanBases !== hits.length;
            return {
                startIdx: hits[0],
                nBases: spansJunction ? spanBases : 3,
                partial: spansJunction,
                junction: spansJunction
            };
        }
        const idx = aaIndexOnDna(a, dnaBases);
        if (idx < 0) return null;
        // Require the next two cells to also belong to this codon / be exon.
        if (idx + 2 >= dnaBases.length) return null;
        const b0 = dnaBases[idx];
        const b1 = dnaBases[idx + 1];
        const b2 = dnaBases[idx + 2];
        if (!b0 || !b1 || !b2) return null;
        if (b0.aa_pos !== a.aa_pos || b1.aa_pos !== a.aa_pos || b2.aa_pos !== a.aa_pos) return null;
        return { startIdx: idx, nBases: 3, partial: false };
    }

    function renderAaRow(label, aas, dnaBases) {
        if (!(aas || []).length || !(dnaBases || []).length) return '';
        const parts = [];
        const fsMode = aas.some(function (a) { return a.fs_peptide; });
        parts.push('<div style="display:flex;align-items:flex-start;gap:8px;margin-bottom:10px;">');
        parts.push('<div style="flex:0 0 88px;font-family:Outfit,sans-serif;font-size:0.72rem;font-weight:600;'
            + 'color:#c4b5fd;padding-top:4px;">' + esc(label) + '</div>');

        // Frameshift peptide: lay out changed AAs sequentially after the junction
        // so the new ORF (and Ter) is readable instead of fake-aligned to ref codons.
        if (fsMode) {
            const prefix = aas.filter(function (a) { return !a.changed && !a.fs_peptide; });
            const peptide = aas.filter(function (a) { return a.changed || a.fs_peptide; });
            parts.push('<div style="white-space:nowrap;line-height:1.1;">');
            prefix.forEach(function (a) {
                parts.push('<span title="' + esc('p.' + a.aa3 + a.aa_pos) + '" style="display:inline-block;width:'
                    + (3 * CELL_W) + 'px;text-align:center;box-sizing:border-box;padding:3px 0;margin:0 1px;border-radius:3px;'
                    + 'background:' + AA_COLORS.normal.bg + ';border:1px solid ' + AA_COLORS.normal.border
                    + ';color:' + AA_COLORS.normal.color + ';font-family:Outfit,sans-serif;font-size:0.68rem;font-weight:700;">'
                    + esc(a.aa1)
                    + '<div style="font-size:0.55rem;font-weight:500;opacity:0.85;">' + esc(String(a.aa_pos)) + '</div></span>');
            });
            if (peptide.length) {
                parts.push('<span style="display:inline-block;width:10px;height:28px;margin:0 4px;border-left:2px dashed #f43f5e;vertical-align:top;" title="frameshift junction"></span>');
            }
            peptide.forEach(function (a) {
                const st = a.is_stop ? AA_COLORS.stop : AA_COLORS.changed;
                const tip = a.is_stop
                    ? ('PTC / Ter at aa ' + a.aa_pos + (a.off_window ? ' (from HGVS)' : '') + ' · ' + (a.codon || ''))
                    : ('FS aa ' + a.aa_pos + ' · ' + (a.codon || ''));
                parts.push('<span title="' + esc(tip) + '" style="display:inline-block;width:'
                    + (3 * CELL_W) + 'px;text-align:center;box-sizing:border-box;padding:3px 0;margin:0 1px;border-radius:3px;'
                    + 'background:' + st.bg + ';border:1px solid ' + st.border + ';color:' + st.color + ';'
                    + (a.is_stop ? 'box-shadow:0 0 10px rgba(244,63,94,0.55);' : '')
                    + 'font-family:Outfit,sans-serif;font-size:0.68rem;font-weight:700;">'
                    + esc(a.is_stop ? 'Ter' : a.aa1)
                    + '<div style="font-size:0.55rem;font-weight:500;opacity:0.9;">' + esc(String(a.aa_pos)) + '</div></span>');
            });
            parts.push('</div></div>');
            return parts.join('');
        }

        parts.push('<div style="position:relative;height:32px;white-space:nowrap;">');
        aas.forEach(function (a) {
            const span = aaSpanOnDna(a, dnaBases);
            if (!span || span.nBases < 3) return;
            const left = span.startIdx * CELL_W;
            const width = span.nBases * CELL_W;
            let st = AA_COLORS.normal;
            if (a.is_stop) st = AA_COLORS.stop;
            else if (a.changed) st = AA_COLORS.changed;
            const tip = a.is_stop
                ? ('PTC / Ter at aa ' + a.aa_pos + ' · codon ' + (a.codon || ''))
                : ('p.' + a.aa3 + a.aa_pos + ' · ' + (a.codon || '')
                    + (span.junction ? ' · codon spans the exon|intron junction' : '')
                    + (span.partial && !span.junction ? ' · codon continues outside this window' : ''));
            const plpKinds = a.plp_kinds || [];
            const plpBorder = plpKinds.length
                ? ('border-bottom:3px solid ' + (PLP_KIND[plpKinds[0]] || PLP_KIND.nearby).color + ';')
                : '';
            const partialStyle = span.partial
                ? 'border-style:dashed;opacity:0.92;'
                : '';
            parts.push('<div title="' + esc(tip) + '" style="position:absolute;left:'
                + left + 'px;width:' + width + 'px;top:0;box-sizing:border-box;padding:2px 0;border-radius:3px;'
                + 'text-align:center;background:' + st.bg + ';border:1px solid ' + st.border + ';color:' + st.color + ';'
                + plpBorder + partialStyle
                + (a.is_stop ? 'box-shadow:0 0 10px rgba(244,63,94,0.55);font-size:0.72rem;' : 'font-size:0.68rem;')
                + 'font-family:Outfit,sans-serif;font-weight:700;line-height:1.15;">'
                + esc(a.is_stop ? 'Ter' : a.aa1)
                + '<div style="font-size:0.55rem;font-weight:500;opacity:0.9;">' + esc(String(a.aa_pos)) + '</div>'
                + '</div>');
        });
        parts.push('</div></div>');
        return parts.join('');
    }

    function markerDnaIndex(m, dnaBases) {
        if (!dnaBases || !dnaBases.length) return -1;
        if (m.cds_pos != null) {
            const i = dnaBases.findIndex(function (b) {
                return b.cds_pos === m.cds_pos || b.ref_cds_pos === m.cds_pos;
            });
            if (i >= 0) return i;
        }
        if (m.aa_pos != null) {
            const i = dnaBases.findIndex(function (b) {
                return b.aa_pos === m.aa_pos && (b.codon_role === 0 || b.codon_role == null);
            });
            if (i >= 0) return i;
            return dnaBases.findIndex(function (b) { return b.aa_pos === m.aa_pos; });
        }
        return -1;
    }

    function renderPlpMarkerTrack(markers, dnaBases) {
        if (!(markers || []).length || !(dnaBases || []).length) return '';
        const n = dnaBases.length;
        const kindOrder = ['same_aa', 'same_residue', 'same_nt', 'nearby'];

        // Group by residue (or DNA index). Pin on the exact cds when known
        // (e.g. c.710), not the codon start (c.709) — so the flag sits on the mutated base.
        const groups = {};
        markers.forEach(function (m) {
            const pinCds = (m.pin_at_cds != null) ? m.pin_at_cds : m.cds_pos;
            let idx = -1;
            if (pinCds != null) {
                idx = dnaBases.findIndex(function (b) {
                    return b.cds_pos === pinCds || b.ref_cds_pos === pinCds;
                });
            }
            if (idx < 0) idx = markerDnaIndex(m, dnaBases);
            if (idx < 0 && m.aa_pos != null) {
                idx = dnaBases.findIndex(function (b) {
                    return b.aa_pos === m.aa_pos && b.codon_role === 0;
                });
                if (idx < 0) {
                    idx = dnaBases.findIndex(function (b) { return b.aa_pos === m.aa_pos; });
                }
            }
            if (idx < 0) return;
            const gkey = (m.aa_pos != null ? 'aa:' + m.aa_pos : 'i:' + idx);
            if (!groups[gkey]) groups[gkey] = { idx: idx, byKind: {} };
            // Prefer the more specific mutated-base index (higher cds within codon)
            // so c.710 wins over codon-start c.709 when both are present.
            const curCds = (dnaBases[groups[gkey].idx] || {}).cds_pos;
            const newCds = (dnaBases[idx] || {}).cds_pos;
            if (newCds != null && (curCds == null || newCds > curCds)) {
                groups[gkey].idx = idx;
            }
            const kinds = (m.kinds && m.kinds.length) ? m.kinds : [m.kind || 'nearby'];
            kinds.forEach(function (k) {
                if (!groups[gkey].byKind[k]) groups[gkey].byKind[k] = [];
                groups[gkey].byKind[k].push(m);
            });
        });

        const gkeys = Object.keys(groups);
        if (!gkeys.length) return '';
        let maxStack = 1;
        gkeys.forEach(function (gk) {
            maxStack = Math.max(maxStack, Object.keys(groups[gk].byKind).length);
        });
        const laneH = 16;
        const padTop = 8;
        const padBot = 6;
        const trackH = padTop + padBot + maxStack * laneH;

        const parts = [];
        parts.push('<div style="display:flex;align-items:flex-end;gap:8px;margin:8px 0 10px;">');
        parts.push('<div style="flex:0 0 88px;font-family:Outfit,sans-serif;font-size:0.72rem;font-weight:600;'
            + 'color:#fcd34d;padding-bottom:4px;">P/LP</div>');
        parts.push('<div style="position:relative;width:' + (n * CELL_W) + 'px;height:' + trackH
            + 'px;overflow:visible;">');
        gkeys.forEach(function (gk) {
            const g = groups[gk];
            const kinds = kindOrder.filter(function (k) { return g.byKind[k]; });
            // Any unexpected kinds last
            Object.keys(g.byKind).forEach(function (k) {
                if (kinds.indexOf(k) < 0) kinds.push(k);
            });
            kinds.forEach(function (k, stack) {
                const list = g.byKind[k];
                const meta = PLP_KIND[k] || PLP_KIND.nearby;
                const tipLines = [meta.label + (list.length > 1 ? (' ×' + list.length) : '')];
                list.slice(0, 8).forEach(function (m) {
                    tipLines.push(
                        [m.hgvs_c, m.hgvs_p, m.significance].filter(Boolean).join(' · ')
                    );
                });
                if (list.length > 8) tipLines.push('… +' + (list.length - 8) + ' more');
                const top = trackH - padBot - 12 - stack * laneH;
                const left = g.idx * CELL_W + Math.floor(CELL_W / 2) - 5;
                parts.push('<div title="' + esc(tipLines.join('\n')) + '" style="position:absolute;left:'
                    + left + 'px;top:' + top + 'px;width:10px;height:10px;border-radius:50%;'
                    + 'background:' + meta.color + ';'
                    + 'box-shadow:0 0 0 1px rgba(15,23,42,0.5);cursor:default;z-index:'
                    + (10 + stack) + ';">'
                    + '<span style="position:absolute;left:50%;bottom:-5px;width:0;height:0;'
                    + 'border-left:4px solid transparent;border-right:4px solid transparent;'
                    + 'border-top:5px solid ' + meta.color + ';transform:translateX(-50%);"></span>'
                    + '</div>');
            });
        });
        parts.push('</div></div>');
        return parts.join('');
    }

    function renderPlpChipList(markers) {
        if (!(markers || []).length) {
            return '<div style="margin-top:12px;padding:10px 12px;border-radius:8px;'
                + 'background:rgba(15,23,42,0.45);border:1px solid rgba(148,163,184,0.2);'
                + 'font-family:Outfit,sans-serif;font-size:0.74rem;color:#94a3b8;">'
                + 'No ClinVar/HGMD P/LP neighbors in this window (same AA, same residue, or ±5 aa).'
                + '</div>';
        }
        const parts = [];
        parts.push('<div style="margin-top:14px;padding:12px 14px;border-radius:10px;'
            + 'background:rgba(15,23,42,0.55);border:1px solid rgba(251,191,36,0.28);">');
        parts.push('<div style="font-family:Outfit,sans-serif;font-size:0.78rem;font-weight:600;color:#fde68a;margin-bottom:8px;">'
            + 'P/LP variants of interest in this window'
            + ' <span style="font-weight:500;color:#94a3b8;">(' + markers.length + ')</span></div>');
        parts.push('<div style="display:flex;flex-wrap:wrap;gap:8px;">');
        markers.forEach(function (m) {
            const kinds = (m.kinds && m.kinds.length) ? m.kinds : [m.kind || 'nearby'];
            const primary = PLP_KIND[kinds[0]] || PLP_KIND[m.kind] || PLP_KIND.nearby;
            const badges = kinds.map(function (k) {
                const meta = PLP_KIND[k] || PLP_KIND.nearby;
                return '<span style="display:inline-block;padding:2px 6px;border-radius:4px;margin-right:4px;'
                    + 'background:' + meta.color + ';color:#0f172a;font-size:0.62rem;font-weight:800;">'
                    + esc(meta.short) + '</span>';
            }).join('');
            const label = [m.hgvs_c, m.hgvs_p].filter(Boolean).join(' · ') || 'P/LP allele';
            const srcBits = [];
            if (m.sources && m.sources.length) {
                srcBits.push(m.sources.map(function (s) { return String(s).toUpperCase(); }).join(' · '));
            } else if (m.source) {
                srcBits.push(String(m.source).toUpperCase());
            }
            if (m.significances && m.significances.length) {
                srcBits.unshift(m.significances.join(' / '));
            } else if (m.significance) {
                srcBits.unshift(m.significance);
            }
            if (m.vids && m.vids.length) {
                srcBits.push('VID ' + m.vids.join(', '));
            } else if (m.vid) {
                srcBits.push('VID ' + m.vid);
            }
            const sub = srcBits.filter(Boolean).join(' · ');
            const inner = badges
                + '<span style="font-weight:600;color:#e2e8f0;">' + esc(label) + '</span>'
                + (sub ? ('<span style="display:block;margin-top:2px;margin-left:2px;font-size:0.66rem;color:#94a3b8;">'
                    + esc(sub) + '</span>') : '');
            if (m.link) {
                parts.push('<a href="' + esc(m.link) + '" target="_blank" rel="noopener" style="'
                    + 'display:block;min-width:220px;max-width:100%;padding:8px 10px;border-radius:8px;'
                    + 'background:rgba(30,41,59,0.85);border:1px solid ' + primary.color + '55;'
                    + 'text-decoration:none;font-family:Outfit,sans-serif;font-size:0.72rem;line-height:1.35;">'
                    + inner + '</a>');
            } else {
                parts.push('<div style="display:block;min-width:220px;max-width:100%;padding:8px 10px;border-radius:8px;'
                    + 'background:rgba(30,41,59,0.85);border:1px solid ' + primary.color + '55;'
                    + 'font-family:Outfit,sans-serif;font-size:0.72rem;line-height:1.35;">'
                    + inner + '</div>');
            }
        });
        parts.push('</div></div>');
        return parts.join('');
    }

    function renderRuler(ruler, nBases) {
        if (!(ruler || []).length) return '';
        const parts = ['<div style="display:flex;margin-bottom:6px;padding-left:96px;">'];
        parts.push('<div style="position:relative;width:' + (nBases * CELL_W) + 'px;height:16px;">');
        ruler.forEach(function (tick) {
            parts.push('<div style="position:absolute;left:' + (tick.index * CELL_W) + 'px;top:0;'
                + 'font-size:9px;color:#64748b;font-family:Outfit,sans-serif;transform:translateX(-2px);">'
                + esc(tick.label) + '</div>');
        });
        parts.push('</div></div>');
        return parts.join('');
    }

    function openSequenceMapModal(payload) {
        if (!payload || !payload.eligible) return;
        ensureModalShell();
        const modal = document.getElementById('sequenceMapModal');
        document.getElementById('smModalTitle').textContent = payload.title || 'Sequence map';
        document.getElementById('smModalSubtitle').textContent = payload.subtitle || '';

        const body = document.getElementById('smModalBody');
        const parts = [];
        parts.push(renderGeneStrip(payload.gene_strip));
        if (payload.cryptic_splice_product) {
            parts.push('<div style="margin-bottom:10px;padding:9px 12px;border-radius:8px;'
                + 'background:rgba(251,191,36,0.12);border:1px solid rgba(251,191,36,0.5);color:#fde68a;'
                + 'font-family:Outfit,sans-serif;font-size:0.78rem;font-weight:700;">'
                + 'Cryptic splice product</div>');
        }
        if (payload.note || payload.frame_note) {
            const banner = payload.note || payload.frame_note || '';
            const isJunction = payload.layout === 'intron_exon_junction' || payload.allele_kind === 'intronic_snv';
            const bannerBg = isJunction
                ? 'background:rgba(251,191,36,0.1);border:1px solid rgba(251,191,36,0.45);color:#fde68a;'
                : 'background:rgba(244,63,94,0.12);border:1px solid rgba(244,63,94,0.45);color:#fecdd3;';
            const bannerLabel = isJunction ? 'Splice junction:' : 'Reading frame:';
            const bannerLabelColor = isJunction ? '#fbbf24' : '#fb7185';
            parts.push('<div style="margin-bottom:10px;padding:9px 12px;border-radius:8px;'
                + bannerBg
                + 'font-family:Outfit,sans-serif;font-size:0.78rem;line-height:1.45;">'
                + '<strong style="color:' + bannerLabelColor + ';">' + bannerLabel + '</strong> ' + esc(banner)
                + '</div>');
        }
        if (payload.hgvs_p) {
            parts.push('<div style="margin-bottom:8px;font-family:Outfit,sans-serif;font-size:0.8rem;color:#fde68a;">'
                + 'Protein: <strong>' + esc(payload.hgvs_p) + '</strong></div>');
        }
        const n = (payload.ref_bases || []).length;
        const plpMarkers = payload.plp_markers || [];
        parts.push('<div style="overflow-x:auto;padding-bottom:6px;">');
        parts.push(renderPlpMarkerTrack(plpMarkers, payload.ref_bases));
        parts.push(renderRuler(payload.ruler, n));
        parts.push(renderDnaRow('Ref DNA', payload.ref_bases, payload.ref_spans));
        // Align both AA rows to ref DNA coordinates (alt DNA may contain gap cells).
        parts.push(renderAaRow('Ref AA', payload.ref_aa, payload.ref_bases));
        parts.push(renderDnaRow('Alt DNA', payload.alt_bases, payload.alt_spans));
        parts.push(renderAaRow('Alt AA', payload.alt_aa, payload.alt_bases));
        parts.push('</div>');
        parts.push(renderPlpChipList(plpMarkers));
        body.innerHTML = parts.join('');

        const legendItems = (payload.layout === 'intron_exon_junction' || payload.allele_kind === 'intronic_snv')
            ? [
                ['intron', 'Intron'],
                ['splice_ag', 'Splice AG/GT'],
                ['exon', 'Exon (CDS)'],
                ['variant', 'Variant base'],
                ['gap', 'Excised / deleted'],
                ['utr', "3′ UTR"],
                ['variant', 'Variant base'],
                ['normal', 'Amino acid'],
            ]
            : [
                ['exon', 'CDS base'],
                ['variant', 'Deleted / variant bases'],
                ['gap', 'Deletion gap (alt)'],
                ['normal', 'Amino acid'],
                ['changed', 'Changed AA'],
                ['stop', 'Stop (Ter)'],
            ];
        const plpLegend = Object.keys(PLP_KIND).map(function (k) {
            const meta = PLP_KIND[k];
            return '<span><span style="display:inline-block;width:12px;height:10px;border-radius:2px;vertical-align:middle;'
                + 'background:' + meta.color + ';margin-right:4px;"></span>'
                + esc(meta.label) + '</span>';
        }).join('');
        document.getElementById('smModalLegend').innerHTML = legendItems.map(function (pair) {
            const st = AA_COLORS[pair[0]] || AA_COLORS.exon;
            return '<span><span style="display:inline-block;width:12px;height:10px;border-radius:2px;vertical-align:middle;'
                + 'background:' + st.bg + ';border:1px solid ' + st.border + ';margin-right:4px;"></span>'
                + esc(pair[1]) + '</span>';
        }).join('') + plpLegend;

        modal.style.display = 'flex';
        document.body.style.overflow = 'hidden';
    }

    function closeSequenceMapModal() {
        const modal = document.getElementById('sequenceMapModal');
        if (modal) {
            modal.style.display = 'none';
            document.body.style.overflow = '';
        }
    }

    function buildSequenceMapLauncher(payload) {
        if (!payload || !payload.eligible) return '';
        if (!global.__smPayloadStore) global.__smPayloadStore = {};
        const storeId = 'sm_' + Math.random().toString(36).slice(2, 11);
        global.__smPayloadStore[storeId] = payload;
        return '<button type="button" onclick="openSequenceMapModal(window.__smPayloadStore[\'' + storeId + '\'])" '
            + 'style="margin-top:10px;margin-right:8px;padding:8px 14px;border-radius:8px;border:1px solid #a78bfa;'
            + 'background:rgba(167,139,250,0.12);color:#c4b5fd;cursor:pointer;font-family:Outfit,system-ui,sans-serif;'
            + 'font-size:0.82rem;font-weight:600;">'
            + 'Sequence map'
            + '</button>'
            + '<span style="display:inline-block;margin-top:4px;font-size:0.72rem;color:#64748b;font-family:Outfit,sans-serif;">'
            + esc(payload.launcher_hint || 'CDS bases + amino acids — opens in its own window.')
            + '</span>';
    }

    global.openSequenceMapModal = openSequenceMapModal;
    global.closeSequenceMapModal = closeSequenceMapModal;
    global.buildSequenceMapLauncher = buildSequenceMapLauncher;
})(typeof window !== 'undefined' ? window : globalThis);

/* Saved runs from before the window payload still carry one base list.
   Turn that into the ref/alt tracks this window reads. */
(function (global) {
    var CODON = {
        TTT: "F", TTC: "F", TTA: "L", TTG: "L", CTT: "L", CTC: "L", CTA: "L", CTG: "L",
        ATT: "I", ATC: "I", ATA: "I", ATG: "M", GTT: "V", GTC: "V", GTA: "V", GTG: "V",
        TCT: "S", TCC: "S", TCA: "S", TCG: "S", CCT: "P", CCC: "P", CCA: "P", CCG: "P",
        ACT: "T", ACC: "T", ACA: "T", ACG: "T", GCT: "A", GCC: "A", GCA: "A", GCG: "A",
        TAT: "Y", TAC: "Y", TAA: "*", TAG: "*", CAT: "H", CAC: "H", CAA: "Q", CAG: "Q",
        AAT: "N", AAC: "N", AAA: "K", AAG: "K", GAT: "D", GAC: "D", GAA: "E", GAG: "E",
        TGT: "C", TGC: "C", TGA: "*", TGG: "W", CGT: "R", CGC: "R", CGA: "R", CGG: "R",
        AGT: "S", AGC: "S", AGA: "R", AGG: "R", GGT: "G", GGC: "G", GGA: "G", GGG: "G"
    };
    var AA3 = {
        A: "Ala", R: "Arg", N: "Asn", D: "Asp", C: "Cys", E: "Glu", Q: "Gln", G: "Gly",
        H: "His", I: "Ile", L: "Leu", K: "Lys", M: "Met", F: "Phe", P: "Pro", S: "Ser",
        T: "Thr", W: "Trp", Y: "Tyr", V: "Val", "*": "Ter"
    };

    function aaPos(cds) { return Math.floor((cds - 1) / 3) + 1; }

    function viewBase(base, alt) {
        var cds = typeof base.cds === "number" && base.cds > 0 ? base.cds : null;
        var kind = base.kind || "exon";
        var nt = alt ? (base.nt || "") : (base.ref_nt || base.nt || "");
        if (alt && base.changed) {
            if (kind === "deleted") { kind = "gap"; nt = "·"; }
            else kind = "variant";
        } else if (kind === "deleted") {
            kind = base.region || "exon";
        }
        var drawn = { nt: nt, kind: kind, hgvs: base.hgvs || "" };
        if (cds) {
            drawn.cds_pos = cds;
            drawn.aa_pos = aaPos(cds);
            drawn.codon_role = (cds - 1) % 3;
        }
        return drawn;
    }

    function acid(letter, cds, changed, stop, codon, fs) {
        var shown = stop || letter === "Ter" || letter === "*" ? "*" : (letter || "X");
        return {
            aa1: shown,
            aa3: AA3[shown] || shown,
            aa_pos: aaPos(cds),
            cds_start: cds,
            changed: !!changed,
            is_stop: shown === "*",
            codon: codon || "",
            fs_peptide: !!fs
        };
    }

    function referenceAcids(bases) {
        var grouped = {};
        var order = [];
        bases.forEach(function (base) {
            if (typeof base.cds !== "number" || base.cds <= 0) return;
            var index = Math.floor((base.cds - 1) / 3);
            if (!grouped[index]) { grouped[index] = []; order.push(index); }
            grouped[index].push(base);
        });
        var acids = [];
        order.forEach(function (index) {
            var group = grouped[index];
            var positions = group.map(function (base) { return base.cds; });
            var expected = [index * 3 + 1, index * 3 + 2, index * 3 + 3];
            if (group.length !== 3 || positions.join(",") !== expected.join(",")) return;
            var codon = group.map(function (base) { return base.ref_nt || base.nt || "N"; }).join("");
            var letter = CODON[codon] || "X";
            acids.push(acid(letter, expected[0], false, letter === "*", codon, false));
        });
        return acids;
    }

    function ruler(bases) {
        var ticks = [];
        var previousExon = false;
        bases.forEach(function (base, index) {
            var hgvs = String(base.hgvs || "");
            var intron = hgvs.match(/^c\.(-?\d+)([+-])(\d+)$/);
            if (intron && Number(intron[3]) % 10 === 0) {
                ticks.push({ index: index, label: intron[1] + intron[2] + intron[3] });
                previousExon = false;
                return;
            }
            var coding = hgvs.match(/^c\.(-?\d+)$/);
            if (coding && base.kind === "exon") {
                var pos = Number(coding[1]);
                if (!previousExon || (pos > 0 && (pos % 10 === 0 || pos % 10 === 5))) {
                    ticks.push({ index: index, label: String(pos) });
                }
                previousExon = true;
            } else {
                previousExon = false;
            }
        });
        return ticks;
    }

    function markers(list) {
        return (list || []).map(function (marker) {
            var copy = {};
            Object.keys(marker).forEach(function (key) { copy[key] = marker[key]; });
            copy.hgvs_c = marker.hgvs_c || marker.c || "";
            copy.hgvs_p = marker.hgvs_p || marker.protein || "";
            if (copy.pin_at_cds != null) {
                if (copy.cds_pos == null) copy.cds_pos = copy.pin_at_cds;
                if (copy.aa_pos == null && copy.pin_at_cds > 0) copy.aa_pos = aaPos(copy.pin_at_cds);
            }
            return copy;
        });
    }

    function synthesize(payload) {
        var bases = payload.bases || [];
        var kind = payload.kind || "";
        var changed = null;
        bases.forEach(function (base) { if (base.changed) changed = base; });
        var acceptor = bases.some(function (base) { return base.kind === "splice_ag"; });
        var locus = (changed && changed.hgvs) || "";
        var note;
        var subtitle;
        if (kind === "intronic_snv") {
            var where = changed
                ? (changed.hgvs + "(" + (changed.ref_nt || "") + ">" + (changed.nt || "") + ")")
                : "";
            note = "intronic splice-proximal SNV at " + where + " on the "
                + (acceptor ? "acceptor (AG)" : "donor (GT)")
                + ". Grey = intron · gold = canonical splice dinucleotide · blue = exon. Junction map shows splice products.";
            subtitle = (acceptor ? "intron→exon junction" : "exon→intron junction")
                + " · " + locus + " · mRNA/cDNA sense";
        } else if (kind === "frameshift") {
            note = "the window runs through the premature stop. Deleted bases are gaps on the alt track, and the alt peptide runs to Ter.";
            subtitle = "frameshift · " + locus + " · mRNA/cDNA sense";
        } else {
            note = "only a residue whose amino acid changes is marked. A synonymous codon stays unmarked.";
            subtitle = "coding sequence · " + locus + " · mRNA/cDNA sense";
        }
        var refAa;
        var altAa;
        if (kind === "frameshift") {
            refAa = referenceAcids(bases);
            var changedFrom = null;
            (payload.aa || []).forEach(function (item) {
                if (item.changed && item.cds) {
                    var pos = aaPos(item.cds);
                    if (changedFrom == null || pos < changedFrom) changedFrom = pos;
                }
            });
            var prefix = refAa.filter(function (item) {
                return changedFrom == null || item.aa_pos < changedFrom;
            });
            var peptide = (payload.aa || []).filter(function (item) { return item.cds; }).map(function (item) {
                return acid(item.aa, item.cds, true, !!item.stop, item.codon, true);
            });
            altAa = prefix.concat(peptide);
        } else {
            refAa = [];
            altAa = [];
            (payload.aa || []).forEach(function (item) {
                if (!item.cds) return;
                refAa.push(acid(item.ref_aa || item.aa, item.cds, false, item.ref_aa === "Ter" || item.ref_aa === "*", item.codon, false));
                altAa.push(acid(item.aa, item.cds, !!item.changed, !!item.stop || item.aa === "Ter" || item.aa === "*", item.codon, false));
            });
        }
        var next = {};
        Object.keys(payload).forEach(function (key) { next[key] = payload[key]; });
        next.allele_kind = kind;
        next.layout = kind === "intronic_snv" ? "intron_exon_junction" : "coding";
        next.subtitle = subtitle;
        next.note = note;
        next.launcher_hint = kind === "intronic_snv"
            ? "Intron + splice site + exon around the allele (opens in its own window)."
            : "CDS bases + amino acids — opens in its own window.";
        next.ref_bases = bases.map(function (base) { return viewBase(base, false); });
        next.alt_bases = bases.map(function (base) { return viewBase(base, true); });
        next.ref_aa = refAa;
        next.alt_aa = altAa;
        next.ruler = ruler(bases);
        next.plp_markers = markers(payload.plp_markers);
        return next;
    }

    function applyContext(payload, context) {
        if (!payload) return payload;
        var ctx = context || {};
        var strip = {};
        var source = payload.gene_strip || {};
        Object.keys(source).forEach(function (key) { strip[key] = source[key]; });
        if (!strip.gene && ctx.gene) strip.gene = ctx.gene;
        if (!strip.c_dot && ctx.cDot) strip.c_dot = ctx.cDot;
        if (!strip.variant_exon && ctx.variantExon) strip.variant_exon = Number(ctx.variantExon);
        if ((ctx.exons || []).length > (strip.exons || []).length) {
            strip.exons = ctx.exons.map(function (exon) {
                return { rank: Number(exon.rank || exon.anatomical_rank || 0), len_bp: Number(exon.len_bp || 40) };
            }).filter(function (exon) { return exon.rank > 0; });
        }
        var next = {};
        Object.keys(payload).forEach(function (key) { next[key] = payload[key]; });
        next.gene_strip = strip;
        if (!next.title) next.title = [strip.gene, strip.c_dot].filter(Boolean).join(" ") || "Sequence map";
        return next;
    }

    function adapt(payload, context) {
        if (!payload || payload.eligible !== true) return payload;
        var ready = payload.ref_bases ? payload : synthesize(payload);
        return applyContext(ready, context || payload.context);
    }

    var open = global.openSequenceMapModal;
    var launch = global.buildSequenceMapLauncher;
    global.openSequenceMapModal = function (payload) {
        open(adapt(payload, payload && payload.context));
    };
    global.buildSequenceMapLauncher = function (payload, context) {
        var ready = adapt(payload, context);
        if (ready && context) ready.context = context;
        return launch(ready);
    };
})(typeof window !== 'undefined' ? window : globalThis);
