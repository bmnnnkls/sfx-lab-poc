#!/bin/bash
# run.sh <script> <root> args...
s=$1; shift
exec node --experimental-transform-types --disable-warning=ExperimentalWarning --import "$1/scripts/review-benchmark/loader.mjs" "$s" "$@"
