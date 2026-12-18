import type { Env, Tenant } from '../env';
import { sendTemplateMessage, sendTextMessage, type SendResult } from '../gupshup';
import { now, render, safeJson, uid } from '../lib/util';

export interface TemplateRow {
  tenant_id: string;
  name: string;
  gupshup_template_id: string;
  category: string;
  language: string;
  params: string;
  button_params: string | null;
  media_type: string | null;
  media_url: string | null;
}

export class SendError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

/** Tenant-specific template wins over the global ('') one. */
export async function getTemplate(env: Env, tenantId: string, name: string): Promise<TemplateRow | null> {
  return env.DB.prepare(
    `SELECT * FROM templates WHERE name = ? AND tenant_id IN (?, '') ORDER BY tenant_id = '' LIMIT 1`,
  )
    .bind(name, tenantId)
    .first<TemplateRow>();
}

export async function isOptedOut(env: Env, phone: string): Promise<boolean> {
  return !!(await env.DB.prepare('SELECT 1 FROM opt_outs WHERE phone = ?').bind(phone).first());
}

export async function upsertContact(env: Env, tenantId: string, phone: string, name?: string | null) {
  const t = now();
  await env.DB.prepare(
    `INSERT INTO contacts (tenant_id, phone, name, created_at, last_outbound_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, phone) DO UPDATE SET
       name = COALESCE(excluded.name, contacts.name), last_outbound_at = excluded.last_outbound_at`,
  )
    .bind(tenantId, phone, name ?? null, t, t)
    .run();
}

export interface SendTemplateInput {
  tenant: Tenant;
  phone: string;
  template: string;
  data?: Record<string, unknown>;
  params?: string[];            // explicit params override the template's mapping
  buttonParams?: string[];
  idempotencyKey?: string | null;
  jobId?: string | null;
  kind?: 'template' | 'otp';
  logBody?: boolean;            // false for OTP: never store the code
}

export interface SendOutcome {
  message_id: string;
  status: string;
  provider_id?: string;
  duplicate?: boolean;
  error?: string;
}

export async function sendTemplate(env: Env, input: SendTemplateInput): Promise<SendOutcome> {
  const { tenant, phone } = input;
  const tpl = await getTemplate(env, tenant.id, input.template);
  if (!tpl) throw new SendError('template_not_found', `No template registered named "${input.template}"`, 404);

  // Opt-outs block everything except authentication (OTP) messages the user asked for.
  if (tpl.category !== 'AUTHENTICATION' && (await isOptedOut(env, phone))) {
    throw new SendError('opted_out', 'Recipient has opted out of WhatsApp messages', 409);
  }

  if (input.idempotencyKey) {
    const prev = await env.DB.prepare(
      'SELECT id, status, provider_id, error FROM messages WHERE tenant_id = ? AND idempotency_key = ?',
    )
      .bind(tenant.id, input.idempotencyKey)
      .first<{ id: string; status: string; provider_id: string | null; error: string | null }>();
    if (prev) return { message_id: prev.id, status: prev.status, provider_id: prev.provider_id ?? undefined, duplicate: true };
  }

  const contact = await env.DB.prepare('SELECT name, attrs FROM contacts WHERE tenant_id = ? AND phone = ?')
    .bind(tenant.id, phone)
    .first<{ name: string | null; attrs: string }>();
  const data = input.data ?? {};
  const ctx: Record<string, unknown> = {
    ...data,
    data,
    phone,
    name: (data as any).name ?? contact?.name ?? '',
    contact: { name: contact?.name ?? '', ...safeJson(contact?.attrs, {}) },
    tenant: { id: tenant.id, name: tenant.name, brand_name: tenant.brand_name },
  };

  const params = input.params ?? safeJson<string[]>(tpl.params, []).map((p) => render(p, ctx));
  const buttonParams = input.buttonParams ?? safeJson<string[]>(tpl.button_params, []).map((p) => render(p, ctx));
  const media = tpl.media_type && tpl.media_url ? { type: tpl.media_type, url: render(tpl.media_url, ctx) } : undefined;

  const id = uid('msg_');
  const t = now();
  await env.DB.prepare(
    `INSERT INTO messages (id, tenant_id, phone, direction, kind, template_name, body, status, idempotency_key, job_id, created_at, updated_at)
     VALUES (?, ?, ?, 'out', ?, ?, ?, 'queued', ?, ?, ?, ?)`,
  )
    .bind(
      id, tenant.id, phone, input.kind ?? 'template', tpl.name,
      input.logBody === false ? null : JSON.stringify({ params, buttonParams }),
      input.idempotencyKey ?? null, input.jobId ?? null, t, t,
    )
    .run();

  const res: SendResult = await sendTemplateMessage(env, {
    phone,
    templateId: tpl.gupshup_template_id,
    category: tpl.category,
    language: tpl.language,
    params,
    buttonParams,
    media,
  });

  await recordResult(env, id, res);
  await upsertContact(env, tenant.id, phone, typeof data.name === 'string' ? data.name : null);
  return { message_id: id, status: res.ok ? 'submitted' : 'failed', provider_id: res.providerId, error: res.error };
}

/** Free-form text: only allowed inside the 24h customer-service window. */
export async function sendText(env: Env, tenant: Tenant, phone: string, text: string, idempotencyKey?: string | null): Promise<SendOutcome> {
  if (await isOptedOut(env, phone)) throw new SendError('opted_out', 'Recipient has opted out', 409);
  const c = await env.DB.prepare('SELECT last_inbound_at FROM contacts WHERE tenant_id = ? AND phone = ?')
    .bind(tenant.id, phone)
    .first<{ last_inbound_at: number | null }>();
  if (!c?.last_inbound_at || now() - c.last_inbound_at > 24 * 3600 * 1000) {
    throw new SendError('outside_24h_window', 'User has not messaged in the last 24h; use a template instead', 409);
  }
  if (idempotencyKey) {
    const prev = await env.DB.prepare('SELECT id, status, provider_id FROM messages WHERE tenant_id = ? AND idempotency_key = ?')
      .bind(tenant.id, idempotencyKey)
      .first<{ id: string; status: string; provider_id: string | null }>();
    if (prev) return { message_id: prev.id, status: prev.status, provider_id: prev.provider_id ?? undefined, duplicate: true };
  }
  const id = uid('msg_');
  const t = now();
  await env.DB.prepare(
    `INSERT INTO messages (id, tenant_id, phone, direction, kind, body, status, idempotency_key, created_at, updated_at)
     VALUES (?, ?, ?, 'out', 'text', ?, 'queued', ?, ?, ?)`,
  )
    .bind(id, tenant.id, phone, text, idempotencyKey ?? null, t, t)
    .run();
  const res = await sendTextMessage(env, { phone, text });
  await recordResult(env, id, res);
  await upsertContact(env, tenant.id, phone);
  return { message_id: id, status: res.ok ? 'submitted' : 'failed', provider_id: res.providerId, error: res.error };
}

async function recordResult(env: Env, id: string, res: SendResult) {
  await env.DB.prepare('UPDATE messages SET status = ?, provider_id = ?, error = ?, updated_at = ? WHERE id = ?')
    .bind(res.ok ? 'submitted' : 'failed', res.providerId ?? null, res.error ?? null, now(), id)
    .run();
}
