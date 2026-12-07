# HGMD bundle to GVI XLTX

The licensed `hgmd_pro-<release>.dump.gz` contains the `allmut` table used by the legacy workbook. Converting this table avoids restricting the new reference to only the two Advanced CSV exports (substitutions and micro lesions).

Run on the GVI server:

```
engine/.venv/bin/python scripts/convert_hgmd_bundle.py \
  /home/ken/gx-daemon/data/HGMD_Bundle_2026.2.tar.gz \
  /data/reference/annotation/hgmd/HGMD_2026_V2_hg38.xltx \
  --release 2026.2
```

The converter verifies the outer gzip stream and hashes the entire bundle. It reads, but never executes, the MySQL SQL. It extracts the actual `allmut` column schema and every INSERT row, requires unique accessions and the fields used by GVI, and checks that the table's dump section finishes normally. GRCh38 coordinates are copied from the table's existing hg38 fields; no coordinate/HGVS conversion or inferred classification is applied.

The output has a single `allmut` sheet and the original unique data-column names. Legacy duplicate headers and SQL index metadata columns are not generated. All nonempty SQL literals are stored as Excel text, preserving identifiers, precision, tags, transcripts and PMIDs. SQL NULL and empty strings become blank cells. Formulalike strings remain literal text. Unsupported SQL, malformed rows, invalid XML characters, values beyond Excel's text limit and duplicate accessions stop conversion instead of silently discarding data.

A genuine XLTX template is written to a `.partial.xltx` file, read back in full, and compared to the source via row count and canonical SHA256 of all cell values. Workbook ZIP CRC and template content type are also checked. Only a successful validation publishes the target and its `.validation.json` report. Existing files are never overwritten and no active GVI source setting is changed.

An independent audit compares the workbook against the two source CSV exports:

```
engine/.venv/bin/python scripts/audit_hgmd_workbook_csv.py \
  /home/ken/gx-daemon/data/HGMD_Bundle_2026.2.tar.gz \
  /data/reference/annotation/hgmd/HGMD_2026_V2_hg38.xltx
```

This reads workbook XML independently, checks accession coverage and gene/HGVS/tag/PMID fields, and writes aggregate results to `.csv-audit.json`. It does not print variant records. Differences must be investigated rather than automatically rewriting the database's values.

Parser and template tests: `engine/.venv/bin/python scripts/test_convert_hgmd_bundle.py`.

## Select a release in Settings

Settings → Reference databases → GXDB offers 2025.4 and 2026.2. Both workbook files are retained in `VC_HGMD_DIR` (on this server, `/data/reference/annotation/hgmd`). Selection is an administrator-only action and is stored atomically as the release token in `<VC_DATA_ROOT>/hgmd-source`. The API accepts only these release tokens and refuses absent/empty workbook files.

The Python worker resolves this saved choice before loading the engine; it overrides the legacy `VC_HGMD_PATH`. With no saved choice, the existing environment path remains the fallback. Disabling `ENGINE_HGMD_ENABLED` still disables the mount regardless of the saved choice.

Between variants, a warm worker compares the desired workbook's path/mtime/size with its loaded reference. If changed, it completes its current variant, closes its probe server and re-executes itself before claiming another variant. A restart clears the old in-memory reference and loads the selected workbook. Invalid or missing selected data prevents the worker from claiming another variant rather than silently using the previous reference. The worker startup log and analysis-start events identify the workbook used. Existing results are not reclassified automatically.

The initial selection remains 2025.4. The migration to the common reference directory verified that the old and copied 2025.4 workbooks have matching SHA256 values.

Tests: `pnpm exec vitest run server/domain/hgmdReference.test.ts server/domain/referenceData.test.ts server/routers/referenceData.test.ts` and `engine/.venv/bin/python -m unittest engine.tests.test_hgmd_reference`.
