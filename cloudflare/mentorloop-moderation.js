const PROJECT = "mentorloop-55a37";
const API_KEY = "AIzaSyBOP356DMuNyWQyHDbksw0i_dWXfXsbQvI";
const ALLOWED_ORIGIN = "https://armaanshashvat2014-dot.github.io";

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const headers = {
      "Access-Control-Allow-Origin": origin === ALLOWED_ORIGIN ? origin : ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Vary": "Origin"
    };
    if (request.method === "OPTIONS") return new Response(null, { headers });
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return Response.json({ service: "MentorLoop moderation", status: "online" }, { headers });
    }
    if (request.method !== "POST" || url.pathname !== "/report") {
      return Response.json({ error: "Not found" }, { status: 404, headers });
    }
    try {
      const authHeader = request.headers.get("Authorization") || "";
      const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
      if (!idToken) return Response.json({ error: "Sign-in required." }, { status: 401, headers });
      const identity = await verifyFirebaseToken(idToken);
      const body = await request.json();
      const targetId = String(body.targetId || "").trim();
      const reason = String(body.reason || "").trim().slice(0, 500);
      const source = body.source === "chat" ? "chat" : "user";
      if (!/^[A-Za-z0-9_-]{3,40}$/.test(targetId) || reason.length < 8) {
        return Response.json({ error: "Enter a valid user ID and a reason of at least 8 characters." }, { status: 400, headers });
      }
      const reporter = await getDoc(env, "user_map/" + encodeURIComponent(identity.localId));
      const reporterId = reporter?.fields?.publicId?.stringValue || "";
      if (!reporterId) return Response.json({ error: "Your account mapping was not found." }, { status: 403, headers });
      if (reporterId === targetId) return Response.json({ error: "You cannot report yourself." }, { status: 400, headers });
      const target = await getDoc(env, "leaderboard/" + encodeURIComponent(targetId));
      if (!target) return Response.json({ error: "That user ID was not found." }, { status: 404, headers });

      const report = {
        reporterPublicId: { stringValue: reporterId },
        reportedUID: { stringValue: targetId },
        reason: { stringValue: reason },
        source: { stringValue: source },
        time: { timestampValue: new Date().toISOString() }
      };
      await firestore(env, "POST", "reports", { fields: report });

      const recent = await recentReports(env, targetId);
      const ownCount = recent.filter(x => x.fields?.reporterPublicId?.stringValue === reporterId).length;
      const uniqueReporters = new Set(recent.map(x => x.fields?.reporterPublicId?.stringValue).filter(Boolean));
      const currentFields = target.fields || {};
      const autoBanned = String(currentFields.banReason?.stringValue || "").startsWith("auto-report:");
      let decision = "recorded";

      if (uniqueReporters.size >= 4 || ownCount >= 4) {
        if (autoBanned) {
          await patchDoc(env, "leaderboard/" + encodeURIComponent(targetId), {
            banned: { booleanValue: false },
            banType: { stringValue: "none" },
            unbanAt: { nullValue: null },
            banReason: { stringValue: "" },
            moderationStatus: { stringValue: "case-dropped" },
            moderationUpdatedAt: { timestampValue: new Date().toISOString() }
          });
        }
        decision = "case-dropped";
      } else {
        const alreadyBanned = currentFields.banned?.booleanValue === true;
        if (!alreadyBanned || autoBanned) {
          const days = recent.length >= 3 ? 2 : 1;
          const until = new Date(Date.now() + days * 86400000);
          await patchDoc(env, "leaderboard/" + encodeURIComponent(targetId), {
            banned: { booleanValue: true },
            banType: { stringValue: "temporary" },
            unbanAt: { timestampValue: until.toISOString() },
            banReason: { stringValue: "auto-report: " + reason.slice(0, 160) },
            moderationStatus: { stringValue: "temporarily-restricted" },
            moderationUpdatedAt: { timestampValue: new Date().toISOString() }
          });
          decision = "temporary-restriction";
        }
      }

      const note = decision === "case-dropped"
        ? "A report case involving your account was dropped by the automatic safety checks. Any restriction placed by this report system was lifted."
        : "A report about your account was received and recorded. The moderation system may temporarily restrict accounts when its report thresholds are reached.";
      await firestore(env, "POST", "notifications", {
        fields: {
          recipientPublicId: { stringValue: targetId },
          type: { stringValue: "moderation-report" },
          title: { stringValue: "MentorLoop safety update" },
          message: { stringValue: note },
          createdAt: { timestampValue: new Date().toISOString() },
          read: { booleanValue: false }
        }
      });
      return Response.json({ ok: true, decision }, { headers });
    } catch (error) {
      return Response.json({ error: error.message || "Moderation request failed." }, { status: 500, headers });
    }
  }
};

async function verifyFirebaseToken(idToken) {
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + API_KEY, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken })
  });
  const data = await response.json();
  if (!response.ok || !data.users?.[0]?.localId) throw new Error("Your sign-in session is invalid. Please sign in again.");
  return data.users[0];
}
async function getAccessToken(env) {
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON || "{}");
  if (!sa.client_email || !sa.private_key || sa.project_id !== PROJECT) throw new Error("Cloudflare service-account secret is missing or invalid.");
  const now = Math.floor(Date.now() / 1000);
  const enc = value => btoa(String.fromCharCode(...new TextEncoder().encode(value))).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const header = enc(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = enc(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const unsigned = header + "." + claim;
  const pem = sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const bytes = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", bytes, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));
  const signed = unsigned + "." + btoa(String.fromCharCode(...signature)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signed })
  });
  const tokenData = await tokenResponse.json();
  if (!tokenResponse.ok) throw new Error("Google could not authorize the moderation service account.");
  return tokenData.access_token;
}
async function firestore(env, method, path, body) {
  const token = await getAccessToken(env);
  const response = await fetch("https://firestore.googleapis.com/v1/projects/" + PROJECT + "/databases/(default)/documents/" + path, {
    method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.message || "Firestore request failed.");
  return data;
}
async function getDoc(env, path) {
  try { return await firestore(env, "GET", path); }
  catch (e) { if (/NOT_FOUND|not found/i.test(e.message)) return null; throw e; }
}
async function patchDoc(env, path, fields) {
  const names = Object.keys(fields);
  const token = await getAccessToken(env);
  const query = names.map(n => "updateMask.fieldPaths=" + encodeURIComponent(n)).join("&");
  const response = await fetch("https://firestore.googleapis.com/v1/projects/" + PROJECT + "/databases/(default)/documents/" + path + "?" + query, {
    method: "PATCH", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ fields })
  });
  if (!response.ok) throw new Error("Could not update moderation status in Firestore.");
}
async function recentReports(env, targetId) {
  const token = await getAccessToken(env);
  const response = await fetch("https://firestore.googleapis.com/v1/projects/" + PROJECT + "/databases/(default)/documents:runQuery", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: "reports" }],
      where: { compositeFilter: { op: "AND", filters: [
        { fieldFilter: { field: { fieldPath: "reportedUID" }, op: "EQUAL", value: { stringValue: targetId } } },
        { fieldFilter: { field: { fieldPath: "time" }, op: "GREATER_THAN_OR_EQUAL", value: { timestampValue: new Date(Date.now() - 86400000).toISOString() } } }
      ] } }
    } })
  });
  const data = await response.json();
  if (!response.ok) throw new Error("Could not check recent reports.");
  return data.map(x => x.document).filter(Boolean);
}
