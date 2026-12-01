// =============================================================================
// supabase/functions/forms: the website's three public forms.
//
//   POST /functions/v1/forms?form=contact     { name, email, message, website }
//   POST /functions/v1/forms?form=prayer      { name, request_text, is_private, website }
//   POST /functions/v1/forms?form=newsletter  { email, website }
//
// The same rules and replies as the Node server (server/routes/contact.js,
// prayerRequests.js, newsletter.js):
// - 5 submissions per form per visitor per 15 minutes, then HTTP 429. Visitors
//   are counted by a salted hash of their IP address, never the address itself.
// - "website" is a hidden trap field. When a bot fills it in, it gets the normal
//   thank-you and nothing is saved.
// - A rejected field answers 400 { success: false, message, data: { errors } }.
// - New contact messages and prayer requests are emailed to the church through
//   Gmail when the GMAIL_USER and GMAIL_APP_PASSWORD secrets are set. A private
//   prayer request is never put in an email. An email failure never fails the form.
//
// Secrets (Supabase dashboard > Edge Functions > Secrets):
//   GMAIL_USER, GMAIL_APP_PASSWORD     the Gmail account and its app password
//   ADMIN_NOTIFICATION_EMAIL           where alerts go (defaults to GMAIL_USER)
//   ALLOWED_ORIGINS                    optional, comma separated, e.g. https://example.org
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
// =============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import nodemailer from 'npm:nodemailer@6.9.16';

const LIMIT = 5;
const WINDOW_MINUTES = 15;
const NEEDS_ATTENTION = 'Some fields need attention. Nothing was saved.';
const TRY_LATER = 'Too many requests. Please try again later.';
const TOO_MANY_ATTEMPTS = 'Too many attempts. Please try again in a few minutes.';
const THANK_YOU = {
  contact: 'Thank you. We received your message.',
  prayer: 'Thank you. We received your prayer request.',
  newsletter: 'Thank you. You are on our list.',
};
const PRIVATE_NOTICE = 'A private prayer request arrived. Open the admin to read it.';
const EMAIL_PATTERN = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

type Form = keyof typeof THANK_YOU;
type FieldError = { field: string; message: string };

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// ---------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------
function corsHeaders(request: Request): Record<string, string> {
  const allowed = (Deno.env.get('ALLOWED_ORIGINS') || '').split(',').map((o) => o.trim()).filter(Boolean);
  const origin = request.headers.get('Origin') || '';
  return {
    'Access-Control-Allow-Origin': allowed.length === 0 ? '*' : (allowed.includes(origin) ? origin : allowed[0]),
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    Vary: 'Origin',
  };
}

function reply(request: Request, status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(request), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

const thanks = (request: Request, form: Form) =>
  reply(request, form === 'newsletter' ? 200 : 201, { success: true, data: null, message: THANK_YOU[form] });
const invalid = (request: Request, errors: FieldError[]) =>
  reply(request, 400, { success: false, message: NEEDS_ATTENTION, data: { errors } });

// ---------------------------------------------------------------------------
// Checks, as server/middleware/sanitizeInput.js did
// ---------------------------------------------------------------------------
function cleanText(value: unknown, max = 5000): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, max);
}

function trapFilled(body: Record<string, unknown>): boolean {
  const trap = body.website;
  return typeof trap === 'string' ? trap.trim() !== '' : trap !== undefined && trap !== null;
}

// ---------------------------------------------------------------------------
// Rate limit
// ---------------------------------------------------------------------------
async function visitorHash(request: Request): Promise<string> {
  const ip = request.headers.get('cf-connecting-ip')
    || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim()
    || request.headers.get('x-real-ip')
    || 'unknown';
  // The service role key is a secret only this function knows, so it salts the hash.
  const salt = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:${ip}`));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Counts this submission and says whether the visitor is over the limit. */
async function overLimit(form: Form, visitor: string): Promise<boolean> {
  const since = new Date(Date.now() - WINDOW_MINUTES * 60 * 1000).toISOString();
  const { count, error } = await db.from('form_rate_limits')
    .select('id', { count: 'exact', head: true })
    .eq('form', form).eq('visitor', visitor).gte('created_at', since);
  if (error) throw error;
  if ((count || 0) >= LIMIT) return true;
  const { error: insertError } = await db.from('form_rate_limits').insert({ form, visitor });
  if (insertError) throw insertError;
  // Housekeeping: rows older than a day are no longer needed.
  await db.from('form_rate_limits').delete().lt('created_at', new Date(Date.now() - 86400000).toISOString());
  return false;
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------
async function notify(subject: string, text: string, replyTo?: string): Promise<void> {
  const user = Deno.env.get('GMAIL_USER');
  const pass = Deno.env.get('GMAIL_APP_PASSWORD');
  if (!user || !pass) {
    console.warn('Email alert skipped: GMAIL_USER and GMAIL_APP_PASSWORD are not set.', { subject });
    return;
  }
  try {
    // Port 465 with TLS: Supabase Edge Functions block ports 25 and 587.
    const transporter = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass } });
    await transporter.sendMail({
      from: `"Royal Temple Worship Centre website" <${user}>`,
      to: Deno.env.get('ADMIN_NOTIFICATION_EMAIL') || user,
      subject,
      text,
      replyTo,
    });
  } catch (error) {
    console.error('Email alert failed.', { subject, message: error instanceof Error ? error.message : String(error) });
  }
}

/** Sends the email after the visitor has had their answer. */
function notifyLater(subject: string, text: string, replyTo?: string): void {
  const task = notify(subject, text, replyTo);
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime && typeof runtime.waitUntil === 'function') runtime.waitUntil(task);
}

// ---------------------------------------------------------------------------
// The three forms
// ---------------------------------------------------------------------------
async function contact(request: Request, body: Record<string, unknown>): Promise<Response> {
  const name = cleanText(body.name);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const message = cleanText(body.message);
  const errors: FieldError[] = [];
  if (name.length < 2 || name.length > 150) errors.push({ field: 'name', message: 'Please provide your name.' });
  if (!EMAIL_PATTERN.test(email) || email.length > 254) errors.push({ field: 'email', message: 'A valid email address is required.' });
  if (message.length < 5) errors.push({ field: 'message', message: 'Message must be at least 5 characters.' });
  if (errors.length) return invalid(request, errors);

  const { error } = await db.from('contact_messages').insert({ name, email, message });
  if (error) throw error;
  // The subject is fixed. The visitor's address goes only in Reply-To, after it was
  // checked above (so it cannot hold a line break); their words go only in the body.
  notifyLater('New message from the church website', `Name: ${name}\nEmail: ${email}\n\nMessage:\n${message}`, email);
  return thanks(request, 'contact');
}

async function prayer(request: Request, body: Record<string, unknown>): Promise<Response> {
  const name = cleanText(body.name) || 'Anonymous';
  const requestText = cleanText(body.request_text);
  const flag = body.is_private;
  const errors: FieldError[] = [];
  if (name.length > 150) errors.push({ field: 'name', message: 'That name is too long.' });
  if (requestText.length < 5) errors.push({ field: 'request_text', message: 'Please describe your prayer request.' });
  if (flag !== undefined && ![true, false, 'true', 'false', 1, 0, '1', '0'].includes(flag as never)) {
    errors.push({ field: 'is_private', message: 'is_private must be a boolean.' });
  }
  if (errors.length) return invalid(request, errors);

  const isPrivate = flag === true || flag === 'true' || flag === 1 || flag === '1';
  const { error } = await db.from('prayer_requests').insert({ name, request_text: requestText, is_private: isPrivate });
  if (error) throw error;
  notifyLater(
    'New prayer request from the church website',
    isPrivate ? PRIVATE_NOTICE : `Name: ${name}\nPrivacy: May be shared\n\nRequest:\n${requestText}`,
  );
  return thanks(request, 'prayer');
}

async function newsletter(request: Request, body: Record<string, unknown>): Promise<Response> {
  if (typeof body.email !== 'string' || body.email.trim() === '') return invalid(request, [{ field: 'email', message: 'Enter your email address.' }]);
  const email = body.email.trim().toLowerCase();
  if (email.length > 254) return invalid(request, [{ field: 'email', message: 'Use an email address of 254 characters or fewer.' }]);
  if (!EMAIL_PATTERN.test(email)) return invalid(request, [{ field: 'email', message: 'Enter an email address such as name@example.com.' }]);

  const { error } = await db.from('newsletter_subscribers').insert({ email });
  // An address already on the list gets the same reply, so the form never reveals who has signed up.
  if (error && error.code !== '23505') {
    console.error('Newsletter sign-up failed.', { code: error.code });
    return reply(request, 500, { success: false, data: null, message: 'We could not subscribe you right now. Please try again.' });
  }
  return thanks(request, 'newsletter');
}

const HANDLERS: Record<Form, (request: Request, body: Record<string, unknown>) => Promise<Response>> = { contact, prayer, newsletter };

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(request) });
  if (request.method !== 'POST') return reply(request, 405, { success: false, data: null, message: 'Send the form with POST.' });

  const form = new URL(request.url).searchParams.get('form') as Form;
  if (!Object.prototype.hasOwnProperty.call(HANDLERS, form)) {
    return reply(request, 404, { success: false, data: null, message: 'That form does not exist.' });
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return invalid(request, [{ field: '', message: 'Send the form as JSON.' }]);
  }

  try {
    // Counted before the trap check, as the server's limiter ran first.
    if (await overLimit(form, await visitorHash(request))) {
      return reply(request, 429, { success: false, data: null, message: form === 'newsletter' ? TOO_MANY_ATTEMPTS : TRY_LATER });
    }
    if (trapFilled(body)) {
      console.info('Form caught by the hidden trap field.', { form });
      return thanks(request, form);
    }
    return await HANDLERS[form](request, body);
  } catch (error) {
    console.error('Form could not be saved.', { form, message: error instanceof Error ? error.message : String(error) });
    return reply(request, 500, { success: false, data: null, message: 'Sorry, this could not be sent. Please try again.' });
  }
});
