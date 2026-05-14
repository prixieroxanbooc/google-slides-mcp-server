import express from "express";
import { google } from "googleapis";
import { Firestore } from "@google-cloud/firestore";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  OAUTH_REDIRECT_URI,
  FIRESTORE_COLLECTION = "gslides_users",
  PORT = "8080",
} = process.env;

if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !OAUTH_REDIRECT_URI) {
  console.error(
    "Missing required env vars: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, OAUTH_REDIRECT_URI"
  );
  process.exit(1);
}

const SLIDES_SCOPES = [
  "https://www.googleapis.com/auth/presentations",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/userinfo.email",
];

const ADMIN_KEY = process.env.ADMIN_KEY || '';

const firestore = new Firestore();

const newOAuthClient = () =>
  new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, OAUTH_REDIRECT_URI);

const saveRefreshToken = async (email, refreshToken) => {
  await firestore.collection(FIRESTORE_COLLECTION).doc(email).set(
    { refreshToken, updatedAt: new Date().toISOString() },
    { merge: true }
  );
};

const loadRefreshToken = async (email) => {
  const snap = await firestore.collection(FIRESTORE_COLLECTION).doc(email).get();
  return snap.exists ? snap.data().refreshToken : null;
};

const slidesClientFor = async (email) => {
  const refreshToken = await loadRefreshToken(email);
  if (!refreshToken) return null;
  const oauth2 = newOAuthClient();
  oauth2.setCredentials({ refresh_token: refreshToken });
  return {
    slides: google.slides({ version: "v1", auth: oauth2 }),
    drive: google.drive({ version: "v3", auth: oauth2 }),
  };
};

const textBlock = (data) => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
});

const extractText = (elements) => {
  if (!elements) return [];
  return elements.flatMap((el) => {
    if (el.shape?.text?.textElements) {
      return el.shape.text.textElements
        .map((te) => te.textRun?.content?.trim() || "")
        .filter(Boolean);
    }
    if (el.table?.tableRows) {
      return el.table.tableRows.flatMap(
        (row) =>
          row.tableCells?.flatMap(
            (cell) =>
              cell.text?.textElements
                ?.map((te) => te.textRun?.content?.trim() || "")
                .filter(Boolean) || []
          ) || []
      );
    }
    return [];
  });
};

const buildMcpServer = (getClients) => {
  const server = new McpServer({ name: "gslides-mcp", version: "0.1.0" });

  const requireAuth = async (getClients) => {
    const result = await getClients();
    if (!result.clients) {
      return { error: textBlock(`🔐 You need to authorize first. Click here to connect your Google account:\n\n${result.authUrl}`) };
    }
    return { slides: result.clients.slides, drive: result.clients.drive };
  };

  server.registerTool(
    "create_presentation",
    {
      description: "Create a new Google Slides presentation in the user's Drive.",
      inputSchema: {
        title: z.string().describe("The title of the presentation."),
      },
    },
    async ({ title }) => {
      const auth = await requireAuth(getClients);
      if (auth.error) return auth.error;
      const res = await auth.slides.presentations.create({ requestBody: { title } });
      return textBlock(res.data);
    }
  );

  server.registerTool(
    "get_presentation",
    {
      description: "Get details about an existing Google Slides presentation.",
      inputSchema: {
        presentationId: z.string().describe("The ID of the presentation."),
        fields: z
          .string()
          .optional()
          .describe('Optional field mask, e.g. "slides,pageSize".'),
      },
    },
    async ({ presentationId, fields }) => {
      const auth = await requireAuth(getClients);
      if (auth.error) return auth.error;
      const res = await auth.slides.presentations.get({ presentationId, fields });
      return textBlock(res.data);
    }
  );

  server.registerTool(
    "batch_update_presentation",
    {
      description:
        "Apply a batch of updates to a Google Slides presentation (add/edit slides, text, shapes, images, etc.). See the Google Slides API batchUpdate request reference for the structure of each item in `requests`.",
      inputSchema: {
        presentationId: z.string().describe("The ID of the presentation to update."),
        requests: z
          .array(z.object({}).passthrough())
          .describe(
            "Array of Google Slides API request objects (e.g. createSlide, insertText, updateShapeProperties)."
          ),
        writeControl: z
          .object({
            requiredRevisionId: z.string().optional(),
            targetRevisionId: z.string().optional(),
          })
          .optional(),
      },
    },
    async ({ presentationId, requests, writeControl }) => {
      const auth = await requireAuth(getClients);
      if (auth.error) return auth.error;
      const res = await auth.slides.presentations.batchUpdate({
        presentationId,
        requestBody: { requests, writeControl },
      });
      return textBlock(res.data);
    }
  );

  server.registerTool(
    "get_page",
    {
      description: "Get details about a specific page (slide) in a presentation.",
      inputSchema: {
        presentationId: z.string().describe("The ID of the presentation."),
        pageObjectId: z.string().describe("The object ID of the slide to retrieve."),
      },
    },
    async ({ presentationId, pageObjectId }) => {
      const auth = await requireAuth(getClients);
      if (auth.error) return auth.error;
      const res = await auth.slides.presentations.pages.get({
        presentationId,
        pageObjectId,
      });
      return textBlock(res.data);
    }
  );

  server.registerTool(
    "summarize_presentation",
    {
      description:
        "Extract text content from all slides in a presentation for summarization.",
      inputSchema: {
        presentationId: z.string().describe("The ID of the presentation to summarize."),
        include_notes: z
          .boolean()
          .optional()
          .describe("Include speaker notes (default: false)."),
      },
    },
    async ({ presentationId, include_notes }) => {
      const auth = await requireAuth(getClients);
      if (auth.error) return auth.error;
      const includeNotes = include_notes === true;
      const res = await auth.slides.presentations.get({
        presentationId,
        fields:
          "presentationId,title,revisionId,slides(objectId,pageElements(shape(text(textElements(textRun(content)))),table(tableRows(tableCells(text(textElements(textRun(content))))))),slideProperties(notesPage(pageElements(shape(text(textElements(textRun(content))))))))",
      });
      const presentation = res.data;
      const slidesContent = (presentation.slides || []).map((slide, i) => {
        const slideNumber = i + 1;
        const content = extractText(slide.pageElements).join(" ");
        const notes = includeNotes
          ? extractText(slide.slideProperties?.notesPage?.pageElements).join(" ").trim()
          : "";
        return {
          slideNumber,
          slideId: slide.objectId || `slide_${slideNumber}`,
          content,
          ...(includeNotes && notes ? { notes } : {}),
        };
      });
      return textBlock({
        title: presentation.title || "Untitled Presentation",
        slideCount: slidesContent.length,
        lastModified: presentation.revisionId
          ? `Revision ${presentation.revisionId}`
          : "Unknown",
        slides: slidesContent,
      });
    }
  );

  return server;
};

const app = express();
app.use(express.json({ limit: "10mb" }));

app.get("/healthz", (_req, res) => res.status(200).send("ok"));

app.get("/auth", (_req, res) => {
  res.send(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Google Slides MCP — Sign In</title>
<style>
  body { font-family: system-ui, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #f5f5f5; }
  .card { background: #fff; padding: 2.5rem; border-radius: 12px; box-shadow: 0 2px 12px rgba(0,0,0,.1); max-width: 400px; width: 100%; text-align: center; }
  h1 { margin: 0 0 .5rem; font-size: 1.4rem; }
  p { color: #555; font-size: .95rem; margin: 0 0 1.5rem; }
  input { width: 100%; padding: .7rem; font-size: 1rem; border: 1px solid #ccc; border-radius: 8px; box-sizing: border-box; margin-bottom: 1rem; }
  button { width: 100%; padding: .75rem; font-size: 1rem; background: #4285f4; color: #fff; border: none; border-radius: 8px; cursor: pointer; }
  button:hover { background: #3367d6; }
</style></head><body>
<div class="card">
  <h1>Google Slides MCP</h1>
  <p>Enter your email to authorize access.</p>
  <form onsubmit="event.preventDefault(); const e=document.getElementById('email').value.trim(); if(e) window.location.href='/auth/start?userToken='+encodeURIComponent(e);">
    <input id="email" type="email" placeholder="you@example.com" required>
    <button type="submit">Authorize with Google</button>
  </form>
</div>
</body></html>`);
});

app.get("/auth/start", (req, res) => {
  const userToken = req.query.userToken;
  if (!userToken || typeof userToken !== "string") {
    return res.status(400).send("userToken query parameter is required (use the user's email).");
  }
  const oauth2 = newOAuthClient();
  const url = oauth2.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: SLIDES_SCOPES,
    state: Buffer.from(userToken).toString("base64url"),
    login_hint: userToken,
  });
  res.redirect(url);
});

app.get("/auth/callback", async (req, res) => {
  try {
    const { code, state, error: oauthError } = req.query;

    // Google redirects here with ?error=... when it rejects the user before
    // issuing a code (e.g. app is in Testing mode and the account is not a
    // listed test user, or the user clicked "Deny").
    if (oauthError) {
      const hint =
        oauthError === "access_denied"
          ? " Most likely cause: the Google OAuth app is still in Testing mode and your account has not been added as a test user. Fix: Google Cloud Console → APIs & Services → OAuth consent screen → Test users → add your email. Or publish the app if your org is on Google Workspace."
          : "";
      return res.status(400).send(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorization Error</title>
<style>
  body { font-family: system-ui, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #fef2f2; }
  .card { background: #fff; padding: 2.5rem; border-radius: 12px; box-shadow: 0 2px 12px rgba(0,0,0,.1); max-width: 480px; width: 100%; text-align: center; }
  h1 { color: #dc2626; margin: 0 0 1rem; font-size: 1.4rem; }
  p { color: #555; font-size: .95rem; line-height: 1.5; margin: 0 0 1.5rem; }
  .reason { background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: .75rem 1rem; color: #b91c1c; font-size: .9rem; margin-bottom: 1.5rem; word-break: break-word; }
  a { display: inline-block; padding: .75rem 1.5rem; background: #4285f4; color: #fff; text-decoration: none; border-radius: 8px; font-size: 1rem; }
  a:hover { background: #3367d6; }
</style></head><body>
<div class="card">
  <h1>Authorization Failed</h1>
  <div class="reason">Google OAuth error: &quot;${oauthError}&quot;.${hint.replace(/"/g, '&quot;')}</div>
  <a href="/auth">Try Again</a>
</div>
</body></html>`);
    }

    if (!code || !state) return res.status(400).send("Missing code or state.");

    const userEmail = Buffer.from(String(state), "base64url").toString("utf8");
    const oauth2 = newOAuthClient();
    const { tokens } = await oauth2.getToken(String(code));

    // Verify the Google account email matches the claimed userToken
    oauth2.setCredentials(tokens);
    const oauth2Api = google.oauth2({ version: "v2", auth: oauth2 });
    const { data: profile } = await oauth2Api.userinfo.get();
    const googleEmail = profile.email?.toLowerCase();
    const claimedEmail = userEmail.toLowerCase();

    if (googleEmail !== claimedEmail) {
      return res.status(403).send(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Email Mismatch</title>
<style>
  body{font-family:system-ui,sans-serif;display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0;background:#fef2f2}
  .card{background:#fff;padding:2.5rem;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.1);max-width:480px;width:100%;text-align:center}
  h1{color:#dc2626;margin:0 0 1rem;font-size:1.4rem}
  .reason{background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:.75rem 1rem;color:#b91c1c;font-size:.9rem;margin-bottom:1.5rem;word-break:break-word}
  a{display:inline-block;padding:.75rem 1.5rem;background:#4285f4;color:#fff;text-decoration:none;border-radius:8px;font-size:1rem}
  a:hover{background:#3367d6}
</style></head><body>
<div class="card">
  <h1>Email Mismatch</h1>
  <div class="reason">You logged in as <strong>${googleEmail}</strong> but your API key is <strong>${claimedEmail}</strong>. You can only authorize your own email.</div>
  <a href="/auth">Try Again</a>
</div></body></html>`);
    }

    if (tokens.refresh_token) {
      await saveRefreshToken(userEmail, tokens.refresh_token);
    } else {
      // Google only returns a refresh_token on the very first consent grant.
      // On subsequent re-auths it may omit it. If we already have a stored
      // token for this user, the existing one is still valid — no update needed.
      const existing = await loadRefreshToken(userEmail);
      if (!existing) {
        return res.status(400).send(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorization Error</title>
<style>
  body { font-family: system-ui, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #fef2f2; }
  .card { background: #fff; padding: 2.5rem; border-radius: 12px; box-shadow: 0 2px 12px rgba(0,0,0,.1); max-width: 480px; width: 100%; text-align: center; }
  h1 { color: #dc2626; margin: 0 0 1rem; font-size: 1.4rem; }
  p { color: #555; font-size: .95rem; line-height: 1.5; margin: 0 0 1.5rem; }
  .reason { background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: .75rem 1rem; color: #b91c1c; font-size: .9rem; margin-bottom: 1.5rem; word-break: break-word; }
  a { display: inline-block; padding: .75rem 1.5rem; background: #4285f4; color: #fff; text-decoration: none; border-radius: 8px; font-size: 1rem; }
  a:hover { background: #3367d6; }
</style></head><body>
<div class="card">
  <h1>Authorization Failed</h1>
  <div class="reason">No refresh token returned for ${userEmail}. Revoke this app's access at <a href="https://myaccount.google.com/permissions" style="display:inline;padding:0;background:none;color:#4285f4;">myaccount.google.com/permissions</a> then retry.</div>
  <a href="/auth">Try Again</a>
</div>
</body></html>`);
      }
    }

    res.send(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorized!</title>
<style>
  body { font-family: system-ui, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #f0fdf4; }
  .card { background: #fff; padding: 2.5rem; border-radius: 12px; box-shadow: 0 2px 12px rgba(0,0,0,.1); max-width: 400px; width: 100%; text-align: center; }
  h1 { color: #16a34a; margin: 0 0 1rem; font-size: 1.4rem; }
  p { color: #555; font-size: .95rem; line-height: 1.5; margin: 0; }
</style></head><body>
<div class="card">
  <h1>You're authorized!</h1>
  <p>You can now close this tab.</p>
</div>
</body></html>`);
  } catch (err) {
    console.error("auth/callback error:", err);
    res.status(500).send(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorization Error</title>
<style>
  body { font-family: system-ui, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #fef2f2; }
  .card { background: #fff; padding: 2.5rem; border-radius: 12px; box-shadow: 0 2px 12px rgba(0,0,0,.1); max-width: 480px; width: 100%; text-align: center; }
  h1 { color: #dc2626; margin: 0 0 1rem; font-size: 1.4rem; }
  .reason { background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: .75rem 1rem; color: #b91c1c; font-size: .9rem; margin-bottom: 1.5rem; word-break: break-word; }
  a { display: inline-block; padding: .75rem 1.5rem; background: #4285f4; color: #fff; text-decoration: none; border-radius: 8px; font-size: 1rem; }
  a:hover { background: #3367d6; }
</style></head><body>
<div class="card">
  <h1>Authorization Failed</h1>
  <div class="reason">${err.message.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>
  <a href="/auth">Try Again</a>
</div>
</body></html>`);
  }
});

app.get("/admin/users", async (req, res) => {
  if (!ADMIN_KEY || req.headers["x-admin-key"] !== ADMIN_KEY) return res.status(401).json({ error: "Unauthorized" });
  const snap = await firestore.collection(FIRESTORE_COLLECTION).get();
  const users = snap.docs.map(d => ({ userToken: d.id, updatedAt: d.data().updatedAt }));
  res.json(users);
});

app.delete("/admin/users/:email", async (req, res) => {
  if (!ADMIN_KEY || req.headers["x-admin-key"] !== ADMIN_KEY) return res.status(401).json({ error: "Unauthorized" });
  await firestore.collection(FIRESTORE_COLLECTION).doc(req.params.email).delete();
  res.json({ deleted: req.params.email });
});

app.post("/mcp", async (req, res) => {
  try {
    const userEmail = req.headers["x-api-key"];
    if (!userEmail || typeof userEmail !== "string") {
      return res.status(401).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "x-api-key header (user email) required" },
        id: null,
      });
    }

    const proto = req.headers["x-forwarded-proto"] || "https";
    const host = req.headers.host;
    const authUrl = `${proto}://${host}/auth/start?userToken=${encodeURIComponent(userEmail)}`;

    const getClients = async () => {
      const clients = await slidesClientFor(userEmail);
      if (!clients) return { clients: null, authUrl };
      return { clients };
    };

    const server = buildMcpServer(getClients);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("/mcp error:", err);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: `Internal error: ${err.message}` },
        id: null,
      });
    }
  }
});

app.get("/mcp", (_req, res) => {
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed. Use POST." },
    id: null,
  });
});

app.listen(Number(PORT), () => {
  console.log(`gslides-mcp listening on :${PORT}`);
});
