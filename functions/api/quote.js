// Cloudflare Pages Function - handles POST /api/quote from QuoteFunnel.astro
// and QuickQuoteBar.astro, sending the lead via Resend. Runs alongside the
// static Astro build with no adapter/output-mode change needed - Cloudflare
// picks up any file under functions/ automatically on the existing
// git-push-to-deploy pipeline.
//
// Sends through the DayStar form handler first. RESEND_API_KEY (Cloudflare
// Pages project, Settings -> Environment variables) powers the backup. Optional:
// RESEND_FROM_EMAIL (defaults to Resend's shared onboarding@resend.dev
// sender, which works without verifying a sending domain) and
// RESEND_TO_EMAIL (defaults to the business email in business.json).

import { reportLead, pageOf } from '../_shared/dslead.js';
import { sendForm } from '../_shared/dsform.js';

const BUSINESS_NAME = 'Triple Oak Services';
const BUSINESS_EMAIL = 'info@tripleoakservices.com';

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Lets a deploy be confirmed without sending anything.
export const onRequestGet = () => Response.json({ sender: "daystar", v: 2 });

export async function onRequestPost({ request, env, waitUntil }) {
  const formData = await request.formData();

  // Honeypot: if the hidden field got filled, it's a bot - report success
  // without actually sending anything.
  if (formData.get('botcheck')) {
    return Response.json({ success: true });
  }

  // Cloudflare Turnstile: checked only once TURNSTILE_SECRET is set on the Pages project.
  if (env.TURNSTILE_SECRET) {
    const token = formData.get('cf-turnstile-response')?.toString() || '';
    let human = false;
    if (token) {
      try {
        const verify = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
          method: 'POST',
          body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: request.headers.get('CF-Connecting-IP') || '' }),
        });
        human = (await verify.json()).success === true;
      } catch {
        human = false;
      }
    }
    if (!human) {
      return Response.json({ success: false, message: 'Please complete the security check and try again.' }, { status: 400 });
    }
  }

  const name = formData.get('name')?.toString().trim();
  const phone = formData.get('phone')?.toString().trim();
  const email = formData.get('email')?.toString().trim();

  if (!name || !phone || !email) {
    return Response.json({ success: false, message: 'Missing required fields.' }, { status: 400 });
  }

  // DayStar form handler first (saved, then sent with Amazon SES, and counted as a lead there). Resend below is the backup if it cannot take it.
  const text = (k) => formData.get(k)?.toString() || '';
  const ds = await sendForm(env, request, 'triple-oak', 'Quote form', { name, phone, email, service: text('service_requested'), street: text('street'), city: text('city'), details: text('details') });
  if (ds.delivered) return Response.json({ success: true, via: 'daystar' });

  const fields = [
    ['Name', name],
    ['Phone', phone],
    ['Email', email],
    ['Service', formData.get('service_requested')?.toString() || 'Not specified'],
    ['Street', formData.get('street')?.toString() || ''],
    ['City', formData.get('city')?.toString() || ''],
    ['Details', formData.get('details')?.toString() || ''],
  ].filter(([, value]) => value !== '');

  const htmlRows = fields
    .map(([label, value]) => `<tr><td style="padding:4px 12px 4px 0;font-weight:bold;vertical-align:top;">${label}</td><td style="padding:4px 0;">${escapeHtml(value)}</td></tr>`)
    .join('');

  // The Resend key is only needed for the backup, so it is checked here and never blocks the DayStar send above.
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) {
    return Response.json({ success: false, message: 'Failed to send. Please call or text us instead.' }, { status: 500 });
  }

  const subject = formData.get('subject')?.toString() || `New Lead from ${BUSINESS_NAME}`;

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.RESEND_FROM_EMAIL || `${BUSINESS_NAME} <onboarding@resend.dev>`,
        to: env.RESEND_TO_EMAIL || BUSINESS_EMAIL,
        reply_to: email,
        subject,
        html: `<table cellpadding="0" cellspacing="0">${htmlRows}</table>`,
      }),
    });

    if (!res.ok) {
      // Never return 502/504/520-527 from here - Cloudflare's edge treats
      // those as reserved origin-health signals and silently swaps in its
      // own generic branded error page instead of passing this JSON body
      // through, which is exactly what made this failure mode so opaque.
      const errorBody = await res.json().catch(() => null);
      return Response.json({ success: false, message: errorBody?.message || 'Failed to send.' }, { status: 500 });
    }

    // DayStar dashboard: confirm the lead was received (no-op until DS_LEAD_SECRET is set; never affects the visitor).
    if (waitUntil) waitUntil(reportLead(env, 4714, 'Quote form', pageOf(request), { name, phone, email }));
    return Response.json({ success: true });
  } catch {
    return Response.json({ success: false, message: 'Failed to send.' }, { status: 500 });
  }
}
