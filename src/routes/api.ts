import { Hono } from 'hono';
import type { AppBindings, Tenant } from '../env';
import { normalizePhone, sha256 } from '../lib/util';
import { sendOtp, verifyOtp } from '../services/otp';
import { SendError, sendTemplate, sendText } from '../services/send';
import { cancelJobs, handleEvent, scheduleOne } from '../services/flows';

/** Tenant API: called server-to-server by the LMS / store backend with "Authorization: Bearer <tenant api key>". */
export const api = new Hono<AppBindings>();

api.use('*', async (c, next) => {
  const key = (c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!key) return c.json({ error: 'unauthorized' }, 401);
  const tenant = await c.env.DB.prepare(
    'SELECT id, name, brand_name, webhook_url, webhook_secret, otp_hourly_cap, active FROM tenants WHERE api_key_hash = ?',
  )
    .bind(await sha256(key))
    .first<Tenant>();
  if (!tenant || !tenant.active) return c.json({ error: 'unauthorized' }, 401);
  c.set('tenant', tenant);
  await next();
});

api.onError((err, c) => {
  if (err instanceof SendError) return c.json({ error: err.code, message: err.message }, err.status as any);
  console.error(err);
  return c.json({ error: 'internal_error' }, 500);
});

async function body(c: any): Promise<Record<string, any>> {
  try {
    const b = await c.req.json();
    return b && typeof b === 'object' ? b : {};
  } catch {
    return {};
  }
}

function phoneOf(c: any, raw: unknown): string {
  const p = normalizePhone(raw, c.env.DEFAULT_COUNTRY_CODE);
  if (!p) throw new SendError('invalid_phone', 'phone must be a valid number, e.g. +919876543210');
  return p;
}

const PURPOSE_RE = /^[a-z0-9_]{1,32}$/;
const purposeOf = (v: unknown) => {
  const p = typeof v === 'string' && v ? v : 'login';
  if (!PURPOSE_RE.test(p)) throw new SendError('invalid_purpose', 'purpose must match [a-z0-9_]{1,32}');
  return p;
};

// ---- OTP ----
api.post('/otp/send', async (c) => {
  const b = await body(c);
  return c.json(await sendOtp(c.env, c.get('tenant'), phoneOf(c, b.phone), purposeOf(b.purpose)));
});

api.post('/otp/verify', async (c) => {
  const b = await body(c);
  if (!b.code) throw new SendError('missing_code', 'code is required');
  const r = await verifyOtp(c.env, c.get('tenant'), phoneOf(c, b.phone), purposeOf(b.purpose), String(b.code));
  return c.json(r, r.verified ? 200 : 400);
});

// ---- Messages ----
api.post('/messages', async (c) => {
  const b = await body(c);
  const tenant = c.get('tenant');
  const phone = phoneOf(c, b.phone);
  if (!b.template) throw new SendError('missing_template', 'template is required');
  const data = typeof b.data === 'object' && b.data ? b.data : {};
  if (b.send_at) {
    const runAt = typeof b.send_at === 'number' ? b.send_at : Date.parse(b.send_at);
    if (!Number.isFinite(runAt)) throw new SendError('invalid_send_at', 'send_at must be ISO date or epoch ms');
    return c.json(await scheduleOne(c.env, tenant, { phone, template: b.template, data, runAt, ref: b.ref }), 202);
  }
  const out = await sendTemplate(c.env, {
    tenant, phone, template: b.template, data,
    params: Array.isArray(b.params) ? b.params.map(String) : undefined,
    buttonParams: Array.isArray(b.button_params) ? b.button_params.map(String) : undefined,
    idempotencyKey: b.idempotency_key ?? c.req.header('idempotency-key') ?? null,
  });
  return c.json(out, out.status === 'failed' ? 502 : 200);
});

api.post('/messages/text', async (c) => {
  const b = await body(c);
  if (typeof b.text !== 'string' || !b.text.trim()) throw new SendError('missing_text', 'text is required');
  const out = await sendText(c.env, c.get('tenant'), phoneOf(c, b.phone), b.text.slice(0, 4096),
    b.idempotency_key ?? c.req.header('idempotency-key') ?? null);
  return c.json(out, out.status === 'failed' ? 502 : 200);
});

api.get('/messages', async (c) => {
  const tenant = c.get('tenant');
  const limit = Math.min(Number(c.req.query('limit') ?? 50), 200);
  const phone = c.req.query('phone');
  const sql = phone
    ? `SELECT id, phone, direction, kind, template_name, status, error, created_at, updated_at FROM messages WHERE tenant_id = ? AND phone = ? ORDER BY created_at DESC LIMIT ?`
    : `SELECT id, phone, direction, kind, template_name, status, error, created_at, updated_at FROM messages WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`;
  const args = phone ? [tenant.id, phoneOf(c, phone), limit] : [tenant.id, limit];
  const { results } = await c.env.DB.prepare(sql).bind(...args).all();
  return c.json({ messages: results });
});

api.get('/messages/:id', async (c) => {
  const m = await c.env.DB.prepare(
    'SELECT id, phone, direction, kind, template_name, status, error, provider_id, created_at, updated_at FROM messages WHERE id = ? AND tenant_id = ?',
  )
    .bind(c.req.param('id'), c.get('tenant').id)
    .first();
  return m ? c.json(m) : c.json({ error: 'not_found' }, 404);
});

// ---- Events & follow-ups ----
api.post('/events', async (c) => {
  const b = await body(c);
  if (typeof b.event !== 'string' || !b.event) throw new SendError('missing_event', 'event is required');
  const out = await handleEvent(c.env, c.get('tenant'), {
    phone: phoneOf(c, b.phone),
    event: b.event,
    data: typeof b.data === 'object' && b.data ? b.data : {},
    ref: b.ref != null ? String(b.ref) : null,
    idempotencyKey: b.idempotency_key ?? c.req.header('idempotency-key') ?? null,
  });
  return c.json(out, 202);
});

api.post('/followups/cancel', async (c) => {
  const b = await body(c);
  const n = await cancelJobs(c.env, c.get('tenant').id, phoneOf(c, b.phone), b.flow ?? null, b.ref != null ? String(b.ref) : null);
  return c.json({ cancelled: n });
});

api.get('/followups', async (c) => {
  const phone = phoneOf(c, c.req.query('phone'));
  const { results } = await c.env.DB.prepare(
    `SELECT id, flow_name, step_index, ref, template_name, run_at, status, attempts, last_error FROM jobs
     WHERE tenant_id = ? AND phone = ? ORDER BY run_at DESC LIMIT 100`,
  )
    .bind(c.get('tenant').id, phone)
    .all();
  return c.json({ jobs: results });
});

// ---- Contacts ----
api.put('/contacts', async (c) => {
  const b = await body(c);
  const phone = phoneOf(c, b.phone);
  await c.env.DB.prepare(
    `INSERT INTO contacts (tenant_id, phone, name, attrs, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, phone) DO UPDATE SET name = COALESCE(excluded.name, contacts.name), attrs = excluded.attrs`,
  )
    .bind(c.get('tenant').id, phone, b.name ?? null, JSON.stringify(b.attrs ?? {}), Date.now())
    .run();
  return c.json({ ok: true, phone });
});

api.get('/contacts/:phone', async (c) => {
  const phone = phoneOf(c, c.req.param('phone'));
  const contact = await c.env.DB.prepare('SELECT * FROM contacts WHERE tenant_id = ? AND phone = ?')
    .bind(c.get('tenant').id, phone)
    .first();
  const opted = await c.env.DB.prepare('SELECT created_at FROM opt_outs WHERE phone = ?').bind(phone).first();
  return c.json({ phone, contact, opted_out: !!opted });
});
