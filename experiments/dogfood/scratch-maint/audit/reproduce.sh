#!/bin/sh
set -eu
# Rerun this audit against a live base URL.
# Token comes from LOCKSTEP_TOKEN. Do not put it on the command line.
# Usage: LOCKSTEP_TOKEN=... ./reproduce.sh https://sandbox.example.com
BASE="${1:?base url}"
: "${LOCKSTEP_TOKEN:?set LOCKSTEP_TOKEN}"
pnpm lockstep audit --config "lockstep.yaml" --base-url "$BASE" --out ./lockstep-audit
