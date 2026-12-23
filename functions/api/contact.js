// GET /api/contact only tells the DayStar CRM (Agency > Website forms) which sender this deploy uses and a short fingerprint
// of its key (never the key). The quote form itself posts to /api/quote.
const SITE = "triple-oak";

async function keyid(secret) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("dsform-keyid|" + secret));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 12);
}

export async function onRequestGet({ env }) {
  const secret = env.DS_LEAD_SECRET || "";
  return Response.json({ sender: "daystar", via: "api-mail", site: SITE, ready: secret.length >= 32, ...(secret ? { keyid: await keyid(secret) } : {}) }, { headers: { "Cache-Control": "no-store" } });
}
