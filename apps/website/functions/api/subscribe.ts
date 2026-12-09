/// <reference types="@cloudflare/workers-types" />

interface Env {
  DB: D1Database;
  TURNSTILE_SECRET_KEY: string;
}

interface SubscribeBody {
  email?: string;
  turnstileToken?: string;
}

const MAX_BODY_BYTES = 2048;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Verify a Turnstile token against Cloudflare's siteverify endpoint. */
async function verifyTurnstile(secret: string, token: string, ip: string | null): Promise<boolean> {
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  if (ip) {
    form.append('remoteip', ip);
  }
  const res = await fetch(TURNSTILE_VERIFY_URL, { method: 'POST', body: form });
  const data = (await res.json()) as { success: boolean };
  return data.success === true;
}

/** Store an email in the `subscribers` D1 table after Turnstile verification. */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  try {
    if (!request.headers.get('content-type')?.includes('application/json')) {
      return json({ error: 'Expected application/json.' }, 415);
    }
    if (Number(request.headers.get('content-length') ?? '0') > MAX_BODY_BYTES) {
      return json({ error: 'Payload too large.' }, 413);
    }

    const { email: rawEmail, turnstileToken } = (await request.json()) as SubscribeBody;
    const email = rawEmail?.trim();

    if (!email || !EMAIL_RE.test(email)) {
      return json({ error: 'A valid email is required.' }, 400);
    }
    if (!turnstileToken) {
      return json({ error: 'Bot verification is required.' }, 400);
    }

    const verified = await verifyTurnstile(
      env.TURNSTILE_SECRET_KEY,
      turnstileToken,
      request.headers.get('CF-Connecting-IP'),
    );
    if (!verified) {
      return json({ error: 'Bot verification failed.' }, 403);
    }

    // `INSERT OR IGNORE` makes a repeat signup (UNIQUE email) a no-op rather than
    // an error — e.g. a double click.
    await env.DB.prepare('INSERT OR IGNORE INTO subscribers (email) VALUES (?1)').bind(email).run();

    return json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected error.';
    return json({ error: message }, 500);
  }
};
