#!/usr/bin/env bash
# Keep an Artifact Registry repository inside the free 0.5 GB: keep the two newest
# images (the running one and one to roll back to), delete older ones after a day.
#
#   PROJECT_ID=my-project [REGION=us-central1] scripts/set-registry-cleanup.sh REPOSITORY
#
# deploy-cloudrun.sh runs it for `cloud-run-source-deploy` (source deploys); run it
# once yourself for the `asl-app` repository the GitHub deploy pushes to.
set -euo pipefail

: "${PROJECT_ID:?Set PROJECT_ID to your Google Cloud project id}"
REGION="${REGION:-us-central1}"
REPOSITORY="${1:?Usage: set-registry-cleanup.sh REPOSITORY}"

POLICY="$(mktemp)"
trap 'rm -f "$POLICY"' EXIT
cat > "$POLICY" <<'JSON'
[
  {"name": "keep-newest-two", "action": {"type": "Keep"}, "mostRecentVersions": {"keepCount": 2}},
  {"name": "delete-older", "action": {"type": "Delete"}, "condition": {"tagState": "any", "olderThan": "1d"}}
]
JSON
gcloud artifacts repositories set-cleanup-policies "$REPOSITORY" \
  --project "$PROJECT_ID" \
  --location "$REGION" \
  --policy "$POLICY" \
  --no-dry-run
