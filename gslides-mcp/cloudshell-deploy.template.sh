#!/usr/bin/env bash
# Deploy gslides-mcp to Cloud Run from Cloud Shell.
# Copy this file to cloudshell-deploy.sh, fill in the placeholders, then run it.
#
# Prereqs (run once per project):
#   ../setup.sh              # enables Slides + Drive + Firestore + Cloud Run APIs
#   ../create-webclient.sh   # creates the OAuth Web client (or do it in the Console)
#
# After the first deploy, copy the printed service URL and:
#   1. Add "<URL>/auth/callback" as an Authorized redirect URI on the OAuth client.
#   2. Re-run this script with OAUTH_REDIRECT_URI set to that URL.

set -euo pipefail

# ---- fill these in ---------------------------------------------------------
PROJECT_ID="your-gcp-project-id"
REGION="asia-southeast1"
SERVICE_NAME="gslides-mcp"
GOOGLE_CLIENT_ID="your-oauth-client-id.apps.googleusercontent.com"
GOOGLE_CLIENT_SECRET="your-oauth-client-secret"
# Set this AFTER the first deploy (re-deploy with the real Cloud Run URL):
OAUTH_REDIRECT_URI="https://${SERVICE_NAME}-XXXXXXXX-${REGION}.a.run.app/auth/callback"
# ---------------------------------------------------------------------------

gcloud config set project "${PROJECT_ID}"

gcloud run deploy "${SERVICE_NAME}" \
  --source . \
  --region "${REGION}" \
  --platform managed \
  --allow-unauthenticated \
  --memory 512Mi \
  --cpu 1 \
  --timeout 300 \
  --min-instances 0 \
  --max-instances 5 \
  --set-env-vars "GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID},GOOGLE_CLIENT_SECRET=${GOOGLE_CLIENT_SECRET},OAUTH_REDIRECT_URI=${OAUTH_REDIRECT_URI},FIRESTORE_COLLECTION=gslides_users"

URL="$(gcloud run services describe "${SERVICE_NAME}" --region "${REGION}" --format='value(status.url)')"
echo
echo "Deployed: ${URL}"
echo "MCP endpoint:    ${URL}/mcp"
echo "Auth start URL:  ${URL}/auth/start?userToken=<email>"
echo "OAuth redirect:  ${URL}/auth/callback   <-- add this to the OAuth client"
