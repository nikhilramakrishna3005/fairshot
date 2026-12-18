#!/usr/bin/env bash
# Packs the raw k6 output of a results set for storage outside Git, in parts small enough for a GitHub
# release (2 GiB per file). Only local files are read and written; nothing is uploaded or deleted.
#
# Usage: benchmarks/archive-raw.sh pack <results-set>     -> benchmarks/raw-archive/<results-set>/
#        benchmarks/archive-raw.sh verify <results-set>   check the parts, then every file inside them
#        benchmarks/archive-raw.sh restore <results-set>  put the raw files back into the results set
set -euo pipefail
BENCH_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PART_SIZE="${RAW_PART_SIZE:-1900m}"
fail() { echo "[archive] ERROR: $*" >&2; exit 2; }
usage() { sed -n '2,8p' "$0"; exit 2; }
[ $# -eq 2 ] || usage
SET="$2"
[[ "$SET" =~ ^[A-Za-z0-9._-]+$ ]] || fail "invalid results set name"
RESULTS="$BENCH_DIR/results/$SET"
ARCHIVE="$BENCH_DIR/raw-archive/$SET"
if command -v sha256sum >/dev/null; then SHA=(sha256sum); else SHA=(shasum -a 256); fi
[ -d "$RESULTS" ] || fail "no results set $SET"

# Every raw file below $1 must match the checksum committed in the results set.
check_files() {
    local manifest relative count=0
    while IFS= read -r manifest; do
        relative="${manifest#"$RESULTS"/}"
        relative="$(dirname "$relative")/k6-raw.json.gz"
        [ -f "$1/$relative" ] || fail "missing $relative"
        [ "$("${SHA[@]}" < "$1/$relative" | cut -d' ' -f1)" = "$(cut -d' ' -f1 "$manifest")" ] || fail "checksum mismatch: $relative"
        count=$((count + 1))
    done < <(find "$RESULTS" -name k6-raw.sha256 | sort)
    [ "$count" -gt 0 ] || fail "$SET has no raw output"
    echo "[archive] $count raw files match their committed checksums"
}

unpack() {
    (cd "$ARCHIVE" && "${SHA[@]}" -c SHA256SUMS >/dev/null) || fail "a part is damaged or missing"
    cat "$ARCHIVE"/raw.tar.part-* | tar -xf - -C "$1"
}

case "$1" in
    pack)
        [ ! -e "$ARCHIVE" ] || fail "$ARCHIVE exists"
        check_files "$RESULTS"
        mkdir -p "$ARCHIVE"
        (cd "$RESULTS" && find . -name k6-raw.json.gz | sort | tar -cf - -T -) | split -b "$PART_SIZE" - "$ARCHIVE/raw.tar.part-"
        (cd "$ARCHIVE" && "${SHA[@]}" raw.tar.part-* > SHA256SUMS)
        ls -l "$ARCHIVE"
        ;;
    verify|restore)
        [ -f "$ARCHIVE/SHA256SUMS" ] || fail "no archive in $ARCHIVE"
        temporary="$(mktemp -d)"
        trap 'rm -rf "$temporary"' EXIT
        unpack "$temporary"
        check_files "$temporary"
        if [ "$1" = restore ]; then
            while IFS= read -r file; do
                [ -e "$RESULTS/$file" ] || cp "$temporary/$file" "$RESULTS/$file"
            done < <(cd "$temporary" && find . -name k6-raw.json.gz)
            check_files "$RESULTS"
        fi
        ;;
    *) usage ;;
esac
