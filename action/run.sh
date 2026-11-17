#!/usr/bin/env bash
# Run one Lockstep gate for the composite action and keep its report.
set -euo pipefail

mode="${1:?usage: run.sh verify|check}"
report="${LOCKSTEP_REPORT_DIR:?LOCKSTEP_REPORT_DIR is not set}"
mkdir -p "$report"

if ! command -v lockstep >/dev/null 2>&1; then
  echo "::error title=lockstep ${mode}::lockstep is not on PATH; the install step did not run" >&2
  exit 127
fi

args=()
if [ -n "${LOCKSTEP_CONFIG_INPUT:-}" ]; then args+=(--config "$LOCKSTEP_CONFIG_INPUT"); fi

status=0
case "$mode" in
  verify)
    lockstep verify ${args[@]+"${args[@]}"} --report "$report" || status=$?
    if [ -n "${GITHUB_STEP_SUMMARY:-}" ] && [ -f "$report/verify.md" ]; then
      cat "$report/verify.md" >> "$GITHUB_STEP_SUMMARY"
    fi
    if [ "$status" -ne 0 ]; then
      echo "::error title=lockstep verify::the committed kit is out of sync with the spec. Run lockstep verify locally for the file list, then lockstep generate."
    fi
    ;;
  check)
    set +e
    lockstep check ${args[@]+"${args[@]}"} 2>&1 | tee "$report/check.txt"
    status=${PIPESTATUS[0]}
    set -e
    if [ "$status" -ne 0 ]; then
      echo "::error title=lockstep check::sampled checks failed against the reference server. See check.txt in the report artifact."
    fi
    ;;
  *)
    echo "unknown mode $mode" >&2
    exit 2
    ;;
esac
exit "$status"
