const ALLOWED_ORIGIN = "https://armaanshashvat2014-dot.github.io";
function cors(origin) {
  return {
    "Access-Control-Allow-Origin": origin === ALLOWED_ORIGIN ? ALLOWED_ORIGIN : "null",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Vary": "Origin"
  };
}
export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const headers = cors(origin);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (origin !== ALLOWED_ORIGIN) return Response.json({ error: "Origin not allowed" }, { status: 403, headers });
    if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405, headers });
    const match = (request.headers.get("Authorization") || "").match(/^Bearer (.+)$/);
    if (!match) return Response.json({ error: "Sign-in required" }, { status: 401, headers });
    try {
      const verified = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_WEB_API_KEY)}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken: match[1] })
      });
      if (!verified.ok) {
        const details = await verified.json().catch(() => ({}));
        const firebaseError = details.error?.message || `HTTP_${verified.status}`;
        console.error("Firebase token verification failed:", firebaseError);
        return Response.json({ error: "Firebase verification failed", code: firebaseError }, { status: 401, headers });
      }
      const identity = await verified.json();
      if (!identity.users?.length) return Response.json({ error: "Could not verify account" }, { status: 401, headers });
      const dispatched = await fetch("https://api.github.com/repos/armaanshashvat2014-dot/MentorLoop-EDU/actions/workflows/publish-questions.yml/dispatches", {
        method: "POST",
        headers: {
          "Accept": "application/vnd.github+json",
          "Authorization": `Bearer ${env.GITHUB_ACTIONS_TOKEN}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json",
          "User-Agent": "MentorLoop-QA-Publisher"
        },
        body: JSON.stringify({ ref: "main" })
      });
      if (dispatched.status !== 204) return Response.json({ error: "Publisher could not be started" }, { status: 502, headers });
      return Response.json({ ok: true }, { status: 202, headers });
    } catch {
      return Response.json({ error: "Temporary trigger failure" }, { status: 502, headers });
    }
  }
};
