#!/usr/bin/env bash
# Deploy to Cloud Run: by default build this repo with Cloud Build (a source
# deploy), or deploy an image that is already built.
#
#   PROJECT_ID=my-project scripts/deploy-cloudrun.sh
#   PROJECT_ID=my-project IMAGE=us-central1-docker.pkg.dev/.../asl-app@sha256:... scripts/deploy-cloudrun.sh
#
# Optional: REGION (default us-central1), SERVICE (default asl-app). The GitHub
# workflow (.github/workflows/deploy.yml) uses IMAGE, so both share these settings.
# One-time setup (secrets, APIs, permissions) is in README.md under "Hosting on Cloud Run".
#
# Sized to stay inside the free tiers: scales to zero when idle, and at most one
# container, because the per-minute rate limit, admin lockout and translation
# cache live in the container's memory.
set -euo pipefail

: "${PROJECT_ID:?Set PROJECT_ID to your Google Cloud project id}"
REGION="${REGION:-us-central1}"
SERVICE="${SERVICE:-asl-app}"
# Source deploys build as this account (README: "Google Cloud, one time"), not the
# default compute account the app runs as, which only needs to read the secrets
BUILD_SERVICE_ACCOUNT="${BUILD_SERVICE_ACCOUNT:-cloud-build@${PROJECT_ID}.iam.gserviceaccount.com}"

# 169.254.0.0/16 (and fe80::/10, its IPv6 counterpart) is where Cloud Run's front
# end connects from; X-Forwarded-For is only believed from there (and the usual
# private ranges). Uses @ as the list
# separator because the JSON value contains commas.
ENV_VARS="^@^ENVIRONMENT=production"
ENV_VARS+="@RATE_LIMIT=100/minute"
ENV_VARS+="@TRUSTED_PROXY_HOPS=1"
ENV_VARS+='@TRUSTED_PROXY_NETWORKS=["169.254.0.0/16","fe80::/10","10.0.0.0/8","172.16.0.0/12","192.168.0.0/16","127.0.0.0/8","::1/128","fc00::/7"]'
ENV_VARS+="@LOG_FORMAT=json"

if [[ -n "${IMAGE:-}" ]]; then
  FROM=(--image "$IMAGE")
else
  FROM=(--source . --build-service-account "projects/${PROJECT_ID}/serviceAccounts/${BUILD_SERVICE_ACCOUNT}")
fi

gcloud run deploy "$SERVICE" \
  --project "$PROJECT_ID" \
  --region "$REGION" \
  "${FROM[@]}" \
  --allow-unauthenticated \
  --min-instances 0 \
  --max-instances 1 \
  --memory 512Mi \
  --cpu 1 \
  --timeout 60 \
  --set-env-vars "$ENV_VARS" \
  --set-secrets "GOOGLE_API_KEY=google-api-key:latest,DATABASE_URL=database-url:latest,ADMIN_PASSWORD=admin-password:latest,IP_HASH_SALT=ip-hash-salt:latest"

# Source deploys push every image to the cloud-run-source-deploy repository, and
# Artifact Registry's free storage is 0.5 GB (one image is ~0.13 GB compressed).
# An IMAGE deploy's repository gets its policy once, at setup (README).
if [[ -z "${IMAGE:-}" ]]; then
  "$(dirname "$0")/set-registry-cleanup.sh" cloud-run-source-deploy \
    || echo "Warning: could not set the Artifact Registry cleanup policy; old images will accumulate" >&2
fi
