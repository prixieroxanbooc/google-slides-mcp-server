#!/usr/bin/env bash
# Helper: open the GCP Console to create an OAuth 2.0 Web Application client.
# The gcloud CLI does NOT support creating OAuth client IDs directly; you must
# create the Web client in the Console once, then copy the client ID/secret
# into gslides-mcp/cloudshell-deploy.sh.

set -euo pipefail

PROJECT_ID="${1:-$(gcloud config get-value project 2>/dev/null)}"
if [[ -z "${PROJECT_ID}" || "${PROJECT_ID}" == "(unset)" ]]; then
  echo "Usage: $0 <project-id>" >&2
  exit 1
fi

cat <<EOF
Open this page and create an OAuth 2.0 Client ID of type "Web application":

  https://console.cloud.google.com/apis/credentials?project=${PROJECT_ID}

Steps:
  1. Configure the OAuth consent screen (External, add scopes
     'https://www.googleapis.com/auth/presentations' and
     'https://www.googleapis.com/auth/drive.file').
  2. Credentials -> + CREATE CREDENTIALS -> OAuth client ID -> Web application.
  3. Name it "gslides-mcp".
  4. Authorized redirect URIs: leave empty for now; add
     "<CLOUD_RUN_URL>/auth/callback" after the first deploy.
  5. Copy the Client ID and Client Secret into
     gslides-mcp/cloudshell-deploy.sh.

After deploy, edit the OAuth client again and add:
  https://<your-cloud-run-service-url>/auth/callback
EOF
