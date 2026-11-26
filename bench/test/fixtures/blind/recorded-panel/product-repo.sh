#!/bin/sh
# The throwaway product repo the recorded blind fixture was judged on. Same bytes, same dates, same
# commit id every time (the test builds it the same way).
set -e
dir="$1"
mkdir -p "$dir/src"
printf 'export const product = 1;\n' > "$dir/src/product.ts"
cd "$dir"
git init -q --object-format=sha1
export GIT_AUTHOR_NAME=bench GIT_AUTHOR_EMAIL=bench@example.com GIT_AUTHOR_DATE="2026-11-23T09:00:00Z"
export GIT_COMMITTER_NAME=bench GIT_COMMITTER_EMAIL=bench@example.com GIT_COMMITTER_DATE="2026-11-23T09:00:00Z"
git add -A
git -c commit.gpgsign=false commit -q -m "the product the fixture panel judged"
git rev-parse HEAD
