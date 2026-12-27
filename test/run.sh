#!/bin/bash
# For GitHub: runs one test, and puts what failed on the public page of the run, because the log needs a sign-in.
# usage: bash test/run.sh node test/site.mjs
set -o pipefail
log=$(mktemp)
"$@" 2>&1 | tee "$log"
code=$?
if [ $code -ne 0 ]; then
  grep -A4 '^FAIL' "$log" | cut -c1-900 | head -40 | sed 's/%/%25/g' | awk '{printf "%s%%0A", $0} END {print ""}' | sed 's/^/::error::/'
fi
rm -f "$log"
exit $code
