#!/bin/sh
# usage: build.sh <canonical-dir> <app-repo> <out-dir> [workers=8]
# Needs node >= 24 (type stripping). The dump has 32M rows; run times depend heavily on machine load.
set -e
C=$1; R=$2; O=$3; W=${4:-8}
mkdir -p "$O"
D=$(cd "$(dirname "$0")" && pwd)
B="node --experimental-strip-types --max-old-space-size=8000 $D/build.mjs"
[ -f "$O/counts.bin" ] || $B counts "$C" "$R" "$O"
i=0; while [ $i -lt $W ]; do $B part "$C" "$R" "$O" $i $W & i=$((i+1)); done; wait
i=0; while [ $i -lt $W ]; do $B agg "$C" "$R" "$O" $i $W & i=$((i+1)); done; wait
$B merge "$C" "$R" "$O"
