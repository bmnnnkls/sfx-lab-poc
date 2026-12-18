#!/bin/bash
# trees.sh <out file> <step 9 root> <A root> <B root> <script>...: each script on each tree, in the order S9 A B B A S9. Every run's folder is written to the file.
D=$(cd "$(dirname "$0")" && pwd); out=$1; s9=$2; a=$3; b=$4; shift 4; : > "$out"
for s in "$@"; do for t in S9 A B B A S9; do
  case $t in S9) root=$s9;; A) root=$a;; B) root=$b;; esac
  arg=; [ $s = vp ] && arg=101; [ $s = rest ] && arg=41
  { echo "--- $(date +%H:%M:%S) $s $t root: $root"; echo "    load before: $(uptime | sed 's/.*averages: //')"; bash "$D/run.sh" "$D/$s.ts" "$root" $arg; echo "    load after: $(uptime | sed 's/.*averages: //')"; } >> "$out" 2>&1
done; done
