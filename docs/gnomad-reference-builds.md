# gnomAD reference builds

The local catalogs are separated by reference assembly:

- GRCh37: gnomAD v2.1.1 in `/data/reference/annotation/gnomad37`.
- GRCh38: gnomAD v3.1.2 in `/data/reference/annotation/gnomad`, and v4.1 in `/data/reference/annotation/gnomad4`.

These directories share the same parent. `VC_GNOMAD_DIR` identifies the existing v3 directory; `VC_GNOMAD_GRCH37_DIR` can override the GRCh37 directory.

Settings shows GRCh37 separately from the GRCh38 engine-source selector. GRCh37 becomes available automatically after the full installation is verified. Changing the GRCh38 source never makes GRCh38 coordinates eligible for a GRCh37 VCF lookup.

## GRCh37 installation

Official gnomAD GRCh37 resources currently identify v2.1.1 as the latest native GRCh37 release:
https://broadinstitute.github.io/gnomad_methods/_modules/gnomad/resources/grch37/gnomad.html

Run `python3 scripts/gnomad_grch37_download.py -j 24`. The downloader fetches 24 exome chromosome VCFs and 23 genome chromosome VCFs (the official genome release has no Y shard), together with 47 tabix indexes. Total transfer is approximately 558 GB, excluding any later derived indexes.

Files download to `.partial` paths. Exact GCS size and MD5 must match before publication. Every VCF header must identify GRCh37 and every tabix index must be readable. Only then is `INSTALLATION_COMPLETE.json` written. Settings and GRCh37 lookup require this marker; a partial installation cannot be used as a complete reference. Re-running the script resumes incomplete downloads and skips verified files. The manifest retains official URLs, sizes and checksums.

Settings reports downloaded bytes and refreshes while installation is in progress. The progress count includes data awaiting verification; Ready requires completion of validation.

## Filtering behavior

GVI first uses recognized population frequencies already present in the VCF (including VEP CSQ gnomAD fields). Missing values can be filled from a local catalog of the same assembly. GRCh37 uses the fully verified v2.1.1 catalog; GRCh38 continues using its existing selected local release. No coordinate liftover is performed in this lookup.

This does not replace existing VEP frequencies or make all cases use the same gnomAD release. A missing lookup result remains unknown if the catalog cannot be read; it must not be confused with a queried allele absent from a readable reference. Indels with different equivalent representations may not match an exact allele lookup.

Installing a reference does not rerun existing cases or change their status. In particular, GVI-2026-0026 remains Failed until explicitly rerun after installation.

Missing population frequencies are resolved before filtering, not only after the other filters have selected candidates. Analysis notes record the requested reference build, how many values were resolved, and how many remain unknown. Existing VCF population AF values are never overwritten. A record with missing AF is not converted to zero; an unreadable cohort also prevents an absent result from being reported as zero. Index contigs are checked before region queries, including chr-prefixed versus bare chromosome names.
