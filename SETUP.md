# Setup guide

End-to-end deploy of `gslides-mcp` to Cloud Run from Cloud Shell.

## 0. Prerequisites

- A GCP project where you have Owner (or Editor + Cloud Run Admin) access.
- Billing enabled on the project.
- Cloud Shell (https://shell.cloud.google.com) — everything below runs there.

## 1. Clone the repo in Cloud Shell

```bash
git clone https://github.com/your-username/google-slides-mcp-server.git
cd my-google-slides-mcp
```

## 2. Enable APIs and create Firestore

```bash
chmod +x setup.sh create-webclient.sh gslides-mcp/cloudshell-deploy.template.sh
./setup.sh <your-project-id> asia-southeast1
```

This enables: Slides, Drive, Firestore, Cloud Run, Cloud Build. It also
creates a Firestore (Native) database in the chosen region if one does not
already exist.

## 3. Create the OAuth Web client

```bash
./create-webclient.sh <your-project-id>
```

The script prints instructions; follow them in the Cloud Console:

1. Configure the OAuth consent screen (External). Add scopes:
   - `https://www.googleapis.com/auth/presentations`
   - `https://www.googleapis.com/auth/drive.file`
2. **APIs & Services → Credentials → + CREATE CREDENTIALS → OAuth client ID →
   Web application**, name it `gslides-mcp`.
3. Leave Authorized redirect URIs empty for now.
4. Copy the **Client ID** and **Client secret**.

## 4. First deploy

```bash
cp gslides-mcp/cloudshell-deploy.template.sh gslides-mcp/cloudshell-deploy.sh
# Edit cloudshell-deploy.sh: set PROJECT_ID, REGION, GOOGLE_CLIENT_ID,
# GOOGLE_CLIENT_SECRET. Leave OAUTH_REDIRECT_URI as the placeholder for now.
cd gslides-mcp
./cloudshell-deploy.sh
```

After it succeeds, copy the printed service URL, e.g.
`https://gslides-mcp-abc123-as.a.run.app`.

## 5. Add the redirect URI and re-deploy

1. Back in **Cloud Console → Credentials**, edit the `gslides-mcp` OAuth client.
2. Under **Authorized redirect URIs**, add `<service-url>/auth/callback`.
3. Save.
4. Edit `gslides-mcp/cloudshell-deploy.sh` so `OAUTH_REDIRECT_URI` is the real
   `<service-url>/auth/callback`.
5. Re-run `./cloudshell-deploy.sh` so the env var is updated on the service.

## 6. Authorize a user

In a browser:

```
https://<service-url>/auth/start?userToken=user@example.com
```

Sign in as `user@example.com`, grant the requested scopes, and you should see
`Authorized. user@example.com can now use the MCP server.`

The refresh token is now stored in Firestore at
`gslides_users/user@example.com`.

## 7. Connect a client

Add this to your Claude (or other MCP client) config; see
`configs/claude-code.json` for the shape:

```json
{
  "mcpServers": {
    "gslides": {
      "type": "http",
      "url": "https://<service-url>/mcp",
      "headers": { "x-api-key": "user@example.com" }
    }
  }
}
```

Restart your MCP client. The five Slides tools should appear.

## 8. Quick verification

Health check:

```bash
curl -s https://<service-url>/healthz
```

A direct MCP `tools/list` call (replace `<email>`):

```bash
curl -s -X POST https://<service-url>/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "x-api-key: <email>" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Notes

- **Cloud Run service account** needs `roles/datastore.user` to read/write
  Firestore. The default Compute service account usually has it; if not:
  ```bash
  gcloud projects add-iam-policy-binding <project-id> \
    --member="serviceAccount:$(gcloud projects describe <project-id> --format='value(projectNumber)')-compute@developer.gserviceaccount.com" \
    --role="roles/datastore.user"
  ```
- **Multiple users**: just send each user through `/auth/start?userToken=<email>`
  once. Each gets their own row in Firestore.
- **Re-auth a user**: re-visit `/auth/start?userToken=<email>` and re-consent;
  the new refresh token overwrites the old one.
