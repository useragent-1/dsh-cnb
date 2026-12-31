# OpenRung client v0.5.6

The five gzip files contain the unmodified official client executables from
https://github.com/openrung/openrung/releases/tag/client-v0.5.6 .
They run as separate programs. The accompanying LICENSE (GPL-3.0-or-later)
and THIRD_PARTY_NOTICES.md apply to OpenRung, separately from dsh-cnb.

The corresponding source with build scripts and module manifests is included
as openrung-client-v0.5.6-source.tar.gz, from
https://github.com/openrung/openrung/archive/refs/tags/client-v0.5.6.tar.gz .

To reproduce the bundle from the dsh-cnb repository, put the five upstream
release archives and the tag source archive (named src.tar.gz) in a directory
and run `python3 scripts/bundle-openrung.py DIRECTORY`. The script checks
release hashes before extracting the executables. The plugin verifies the
executable's SHA-256 against manifest.json before use.
