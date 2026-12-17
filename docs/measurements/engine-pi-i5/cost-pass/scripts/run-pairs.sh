#!/bin/sh
# I5 step 10: the harness's runners on trees in turn, each run's folder, load and time recorded.
#
#   run-pairs.sh <out folder> <label>=<tree root> ...
#
# Runs, for each argument in the order given (A, B, B, A for a pair), the node, preset, scene, modulated-parameter and allocation
# runners (`npm run measure -- <files>`, one process a file) in that tree with MEASURE_OUT_DIR=<out>/<n>-<label>, and the flagship
# at `normal` and `high` (`flagship-quality.ts`, when the tree has it). Each tree has `node_modules` linked to one checkout's.
# Name the trees' folders with paths of the same length (gotchas.md, "The folder a tree runs in can move a timing").
set -eu
out=$1
shift
mkdir -p "$out"
n=0
for pair in "$@"; do
  n=$((n + 1))
  label=${pair%%=*}
  root=${pair#*=}
  dir="$out/$n-$label"
  mkdir -p "$dir"
  {
    echo "run $n: $label in $root"
    echo "start $(date '+%Y-%m-%d %H:%M:%S')  $(uptime)"
  } | tee -a "$out/runs.txt"
  (cd "$root" && MEASURE_OUT_DIR="$dir" npm run measure -- ${FILES:-tests/measure/engine-nodes.measure.test.ts tests/measure/engine-presets.measure.test.ts tests/measure/engine-cpu.measure.test.ts tests/measure/engine-modulation.measure.test.ts tests/measure/engine-alloc.measure.test.ts} > "$dir/measure.log" 2>&1) || echo "run $n: measure FAILED (see $dir/measure.log)" | tee -a "$out/runs.txt"
  if [ -z "${SKIP_FLAGSHIP:-}" ] && [ -f "$root/docs/measurements/engine-pi-i5/cost-pass/scripts/flagship-quality.ts" ]; then
    (cd "$root" && node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs docs/measurements/engine-pi-i5/cost-pass/scripts/flagship-quality.ts "$dir/flagship-quality.json" > "$dir/flagship-quality.log" 2>&1) || echo "run $n: flagship FAILED" | tee -a "$out/runs.txt"
  fi
  echo "end   $(date '+%Y-%m-%d %H:%M:%S')  $(uptime)" | tee -a "$out/runs.txt"
done
