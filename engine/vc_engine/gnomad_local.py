"""Local gnomAD allele frequency.

When ``VC_GNOMAD_DIR`` (a directory of per-chromosome files) or
``VC_GNOMAD_PATH`` (one indexed VCF) is set, frequency comes from those
files. A chromosome file in ``<release>/af-index`` is used instead of the
sites VCF. MyVariant ``gnomad_exomes`` / ``gnomad_genomes`` fields are not used.
"""
from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any, Optional

_AF_KEYS = ("AF", "AF_total", "AF_joint", "AF_popmax", "AF_POPMAX")
_NHOM_KEYS = ("nhomalt", "nhomalt_joint")
_DEFAULT_GENOMES_GLOB = "gnomad.genomes.v*.sites*.bgz"
_DEFAULT_EXOMES_GLOB = "gnomad.exomes.v*.sites*.bgz"
_CHR_IN_NAME = re.compile(r"(?:^|[._])chr([0-9]+|[xyxm])(?:[._]|$)", re.I)
_RELEASE_IN_NAME = re.compile(r"\.v(\d+(?:\.\d+)*)", re.I)

_annotator: Optional["LocalGnomad"] = None
_annotator_key: Optional[tuple] = None
_env_loaded = False


def _load_repo_env() -> None:
    """Pick up VC_GNOMAD_* from the repo env files when the process did not export them."""
    global _env_loaded
    if _env_loaded:
        return
    _env_loaded = True
    if (os.environ.get("VC_GNOMAD_DIR") or "").strip() or (os.environ.get("VC_GNOMAD_PATH") or "").strip():
        return
    try:
        from dotenv import load_dotenv
    except ImportError:
        return
    root = Path(__file__).resolve().parents[2]
    load_dotenv(root / ".env", override=False)
    load_dotenv(root / ".env.local", override=False)


def _env_dir() -> str:
    _load_repo_env()
    raw = (os.environ.get("VC_GNOMAD_DIR") or "").strip()
    return os.path.expanduser(raw) if raw else ""


def release_directories() -> dict[str, str]:
    """v3.1.2 is ``VC_GNOMAD_DIR``. v4.1 is the ``gnomad4`` directory beside it."""
    v3 = _env_dir().rstrip("/")
    if not v3:
        return {"v3.1.2": "", "v4.1": ""}
    return {"v3.1.2": v3, "v4.1": os.path.join(os.path.dirname(v3), "gnomad4")}


def configured_path() -> str:
    _load_repo_env()
    raw = (os.environ.get("VC_GNOMAD_PATH") or "").strip()
    return os.path.expanduser(raw) if raw else ""


def selected_release() -> Optional[str]:
    """Installed release to read. ``None`` means MyVariant.

    ``gnomad-source`` may be ``myvariant``, ``v3.1.2``, ``v4.1``, or the older
    ``local`` token, which means v3.1.2.
    """
    from vc_engine.source_mode import data_root

    try:
        value = Path(data_root(), "gnomad-source").read_text(encoding="utf-8").strip().lower()
    except OSError:
        value = ""
    if value == "myvariant":
        return None
    if value in ("v3.1.2", "v4.1"):
        return value
    return "v3.1.2" if (_env_dir() or configured_path()) else None


def configured_dir() -> str:
    if selected_release() is None:
        return ""
    return release_directories().get(selected_release() or "", "")


def gnomad_mode() -> str:
    """``local`` reads the selected sites VCF. ``myvariant`` leaves those files unused."""
    return "myvariant" if selected_release() is None else "local"


def local_gnomad_configured() -> bool:
    return gnomad_mode() == "local" and bool(configured_dir() or configured_path())


def release_from_names(names: list[str]) -> Optional[str]:
    for name in names:
        match = _RELEASE_IN_NAME.search(name)
        if match:
            return f"v{match.group(1)}"
    return None


def pick_file_for_chrom(paths: list[str], chrom: str) -> Optional[str]:
    """Choose the sites file for one chromosome.

    ``chr1`` must not match ``chr10``. A single indexed file is treated as a
    whole-genome sites VCF.
    """
    token = str(chrom or "").strip().lower()
    if token.startswith("chr"):
        token = token[3:]
    if not token:
        return None
    matches = []
    for path in paths:
        found = _CHR_IN_NAME.search(Path(path).name)
        if found and found.group(1).lower() == token:
            matches.append(path)
    if matches:
        return sorted(matches)[0]
    if len(paths) == 1:
        return paths[0]
    return None


def first_numeric(value: Any) -> Optional[float]:
    if value is None:
        return None
    if isinstance(value, (list, tuple)):
        value = value[0] if value else None
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def af_for_alt(value: Any, alts: Any, alt: str) -> Optional[float]:
    if value is None:
        return None
    if isinstance(value, (list, tuple)):
        alt_list = list(alts or [])
        try:
            index = alt_list.index(alt)
        except ValueError:
            return None
        if index >= len(value):
            return None
        return first_numeric(value[index])
    return first_numeric(value)


def _has_index(path: str) -> bool:
    return os.path.exists(path + ".tbi") or os.path.exists(path + ".csi")


def parse_af_index_line(line: str) -> Optional[dict[str, Any]]:
    """One allele row from the compact index: chrom, pos, ref, alt, af, nhomalt."""
    parts = line.rstrip("\n").split("\t")
    if len(parts) < 6 or parts[0].startswith("#"):
        return None
    chrom, pos_text, ref, alt, af_text, nhom_text = parts[:6]
    try:
        position = int(pos_text)
    except ValueError:
        return None
    af = None if af_text in ("", ".") else first_numeric(af_text)
    nhom = None if nhom_text in ("", ".") else first_numeric(nhom_text)
    if af is None and nhom is None:
        return None
    return {
        "chrom": chrom,
        "pos": position,
        "ref": ref.upper(),
        "alt": alt.upper(),
        "af": af,
        "nhomalt": None if nhom is None else int(nhom),
    }


class LocalGnomad:
    def __init__(self, directory: str = "", single_path: str = "", genomes_glob: str = "", exomes_glob: str = ""):
        self.directory = directory
        self.single_path = single_path
        self.genomes_glob = genomes_glob or os.environ.get("VC_GNOMAD_GENOMES_GLOB") or _DEFAULT_GENOMES_GLOB
        self.exomes_glob = exomes_glob or os.environ.get("VC_GNOMAD_EXOMES_GLOB") or _DEFAULT_EXOMES_GLOB
        self._handles: dict[str, Any] = {}
        self._chr_prefix: dict[str, bool] = {}

    def indexed_files(self, dataset: str) -> list[str]:
        if self.single_path:
            return [self.single_path] if _has_index(self.single_path) else []
        if not self.directory or not os.path.isdir(self.directory):
            return []
        pattern = self.exomes_glob if dataset == "exomes" else self.genomes_glob
        found = [str(path) for path in Path(self.directory).glob(pattern) if _has_index(str(path))]
        return sorted(found)

    def index_files(self, dataset: str) -> list[str]:
        if not self.directory:
            return []
        directory = Path(self.directory) / "af-index"
        if not directory.is_dir():
            return []
        token = "exomes" if dataset == "exomes" else "genomes"
        found = [
            str(path)
            for path in directory.glob(f"*{token}*.af.tsv.gz")
            if _has_index(str(path))
        ]
        return sorted(found)

    def lookup(self, chrom: str, pos: int, ref: str, alt: str) -> dict[str, Any]:
        exomes_files = self.indexed_files("exomes")
        genomes_files = self.indexed_files("genomes")
        exome_index = self.index_files("exomes")
        genome_index = self.index_files("genomes")
        queried = bool(exomes_files or genomes_files or exome_index or genome_index)
        exomes = self._lookup_dataset("exomes", exome_index, exomes_files, chrom, pos, ref, alt)
        genomes = self._lookup_dataset("genomes", genome_index, genomes_files, chrom, pos, ref, alt)
        return {
            "queried": queried,
            "exomes": None if exomes is None else exomes.get("af"),
            "genomes": None if genomes is None else genomes.get("af"),
            "exomes_nhomalt": None if exomes is None else exomes.get("nhomalt"),
            "genomes_nhomalt": None if genomes is None else genomes.get("nhomalt"),
        }

    def _lookup_dataset(
        self,
        dataset: str,
        index_paths: list[str],
        vcf_paths: list[str],
        chrom: str,
        pos: int,
        ref: str,
        alt: str,
    ) -> Optional[dict[str, Any]]:
        del dataset
        index_path = pick_file_for_chrom(index_paths, chrom)
        if index_path:
            return self._lookup_index(index_path, chrom, pos, ref, alt)
        if not vcf_paths:
            return None
        return self._lookup_one(vcf_paths, chrom, pos, ref, alt)

    def _lookup_index(self, path: str, chrom: str, pos: int, ref: str, alt: str) -> Optional[dict[str, Any]]:
        try:
            handle = self._open(path)
            query_chrom = self._contig(path, chrom)
            for line in handle.fetch(query_chrom, pos - 1, pos):
                parsed = parse_af_index_line(line)
                if not parsed or parsed["pos"] != pos or parsed["ref"] != ref or parsed["alt"] != alt:
                    continue
                return {"af": parsed["af"], "nhomalt": parsed["nhomalt"]}
        except Exception as exc:
            print(f"[gnomad-local] index lookup failed {chrom}:{pos} {ref}>{alt}: {exc}")
        return None

    def _lookup_one(self, files: list[str], chrom: str, pos: int, ref: str, alt: str) -> Optional[dict[str, Any]]:
        path = pick_file_for_chrom(files, chrom)
        if not path:
            return None
        try:
            handle = self._open(path)
            query_chrom = self._contig(path, chrom)
            for record in handle.fetch(query_chrom, pos - 1, pos):
                if record.pos != pos:
                    continue
                record_ref = str(record.ref or "").upper()
                if record_ref != ref:
                    continue
                alts = [str(item).upper() for item in (record.alts or [])]
                if alt not in alts:
                    continue
                af = None
                for key in _AF_KEYS:
                    if key not in record.info:
                        continue
                    af = af_for_alt(record.info[key], alts, alt)
                    if af is not None:
                        break
                nhomalt = None
                for key in _NHOM_KEYS:
                    if key not in record.info:
                        continue
                    count = af_for_alt(record.info[key], alts, alt)
                    if count is not None:
                        nhomalt = int(count)
                        break
                if af is None and nhomalt is None:
                    continue
                return {"af": af, "nhomalt": nhomalt}
        except Exception as exc:
            print(f"[gnomad-local] lookup failed {chrom}:{pos} {ref}>{alt}: {exc}")
        return None

    def _open(self, path: str):
        handle = self._handles.get(path)
        if handle is None:
            import pysam
            if path.endswith(".tsv.gz"):
                handle = pysam.TabixFile(path)
                contigs = list(handle.contigs)
            else:
                handle = pysam.VariantFile(path)
                contigs = list(handle.header.contigs)
            self._handles[path] = handle
            self._chr_prefix[path] = any(str(contig).startswith("chr") for contig in contigs)
        return handle

    def _contig(self, path: str, chrom: str) -> str:
        token = str(chrom).strip()
        bare = token[3:] if token.lower().startswith("chr") else token
        if self._chr_prefix.get(path, True):
            return token if token.lower().startswith("chr") else f"chr{bare}"
        return bare


def _annotator_for_env() -> LocalGnomad:
    global _annotator, _annotator_key
    key = (
        configured_dir(),
        configured_path(),
        os.environ.get("VC_GNOMAD_GENOMES_GLOB") or _DEFAULT_GENOMES_GLOB,
        os.environ.get("VC_GNOMAD_EXOMES_GLOB") or _DEFAULT_EXOMES_GLOB,
    )
    if _annotator is None or _annotator_key != key:
        _annotator = LocalGnomad(directory=key[0], single_path=key[1], genomes_glob=key[2], exomes_glob=key[3])
        _annotator_key = key
        where = key[1] or key[0]
        print(f"[gnomad-local] using {where}")
    return _annotator


def _parse_vep_vcf_string(vcf_string):
    """Ensembl ``vcf_string`` (``X-101357543-GT-G``) as chr, pos, ref, alt.

    A coding deletion's ``allele_string`` is ``A/-``. gnomAD is indexed as the
    left-aligned VCF allele, one base upstream.
    """
    parts = str(vcf_string or "").strip().split("-")
    if len(parts) < 4:
        return None
    alt = (parts[-1] or "").upper()
    ref = (parts[-2] or "").upper()
    pos_s = parts[-3]
    chrom = "-".join(parts[:-3]).strip()
    if not chrom or not pos_s.isdigit() or not ref or not alt:
        return None
    if ref in "-." or alt in "-.":
        return None
    if not chrom.lower().startswith("chr"):
        chrom = "chr" + chrom
    return chrom, int(pos_s), ref, alt


def apply_local_gnomad(parsed_data: dict, lookup=None) -> bool:
    """Fill gnomad_af from the configured files. Returns False when no path is set."""
    if not local_gnomad_configured():
        return False
    if parsed_data.get("_gnomad_local_applied"):
        return True
    parsed_data["_gnomad_local_applied"] = True

    vcf_allele = _parse_vep_vcf_string(parsed_data.get("vep_vcf_string"))
    if vcf_allele:
        chrom, pos_i, ref, alt = vcf_allele
    else:
        chrom = parsed_data.get("grch38_chrom") or parsed_data.get("chrom")
        pos = parsed_data.get("grch38_start") or parsed_data.get("pos")
        ref = str(parsed_data.get("ref") or "").upper()
        alt = str(parsed_data.get("alt") or "").upper()
        try:
            pos_i = int(pos)
        except (TypeError, ValueError):
            pos_i = 0
        if not chrom or pos_i <= 0 or not ref or not alt or ref in "-." or alt in "-.":
            parsed_data["gnomad_af_source"] = "local_unmapped"
            return True

    found = (lookup or _annotator_for_env().lookup)(str(chrom), pos_i, ref, alt)
    if not found.get("queried"):
        parsed_data["gnomad_af_source"] = "local_missing"
        return True

    exomes = found.get("exomes")
    genomes = found.get("genomes")
    # Same preference as the MyVariant path: exomes, then genomes when exomes are missing or zero.
    if exomes not in (None, 0, 0.0):
        parsed_data["gnomad_af"] = exomes
        parsed_data["gnomad_af_source"] = "exomes-file"
    elif genomes is not None:
        parsed_data["gnomad_af"] = genomes
        parsed_data["gnomad_af_source"] = "genomes-file"
    elif exomes is not None:
        parsed_data["gnomad_af"] = exomes
        parsed_data["gnomad_af_source"] = "exomes-file"
    else:
        parsed_data["gnomad_af"] = 0
        parsed_data["gnomad_af_source"] = "absent"
    homozygotes = homozygote_total(found.get("exomes_nhomalt"), found.get("genomes_nhomalt"))
    if homozygotes is not None:
        parsed_data["gnomad_nhomalt"] = homozygotes
    parsed_data["gnomad_checked"] = True
    return True


def homozygote_count(block: Any) -> Optional[int]:
    """Read a gnomAD homozygous-genotype count from a MyVariant block."""
    if not isinstance(block, dict):
        return None
    hom = block.get("hom")
    raw = hom.get("hom") if isinstance(hom, dict) else hom
    if raw is None:
        raw = block.get("nhomalt")
    number = first_numeric(raw)
    if number is None:
        return None
    return int(number)


def homozygote_total(*counts: Any) -> Optional[int]:
    """Highest homozygous count across gnomAD datasets. Missing counts are skipped."""
    found = [int(count) for count in counts if isinstance(count, (int, float)) and not isinstance(count, bool)]
    if not found:
        return None
    return max(found)
