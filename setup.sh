#!/usr/bin/env bash
# One-time setup: enable required GCP APIs and create a Firestore database.
# Run this in Cloud Shell with the target project selected (gcloud config set project ...).

set -euo pipefail

PROJECT_ID="${1:-$(gcloud config get-value project 2>/dev/null)}"
REGION="${2:-asia-southeast1}"

if [[ -z "${PROJECT_ID}" || "${PROJECT_ID}" == "(unset)" ]]; then
  echo "Usage: $0 <project-id> [region]" >&2
  echo "Or run: gcloud config set project <project-id> first." >&2
  exit 1
fi

echo "Project: ${PROJECT_ID}"
echo "Region:  ${REGION}"

gcloud config set project "${PROJECT_ID}"

echo "Enabling APIs..."
gcloud services enable \
  slides.googleapis.com \
  drive.googleapis.com \
  firestore.googleapis.com \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  iamcredentials.googleapis.com

echo "Creating Firestore database (Native mode) if it does not exist..."
if ! gcloud firestore databases describe --database='(default)' >/dev/null 2>&1; then
  gcloud firestore databases create --location="${REGION}" --type=firestore-native
else
  echo "Firestore (default) already exists. Skipping."
fi

echo
echo "Done. Next steps:"
echo "  1. ./create-webclient.sh    (or create an OAuth Web client in the Console)"
echo "  2. Edit gslides-mcp/cloudshell-deploy.template.sh -> cloudshell-deploy.sh and deploy."
