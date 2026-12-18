import { Hono } from 'hono';
import type { AppBindings, Env } from '../env';
import { hmac, normalizePhone, now, safeEqual, uid } from '../lib/util';

/**
 * Gupshup callback. Set the app's callback URL to:
 *   https://<worker-host>/webhooks/gupshup/<WEBHOOK_PATH_SECRET>
 * Handles Gupshup v2 format ("type":"message" / "message-event") and Meta v3 format
 * (entry[].changes[].value.{messages,statuses,message_echoes}) — coexistence events always arrive in Meta format.
 */
export const webhook = new Hono<AppBindings>();

const RANK: Record<string, number> = { queued: 0, submitted: 1, enqueued: 1, sent: 2, delivered: 3, read: 4 };
const STOP_WORDS = new Set(['stop', 'unsubscribe', 'stop all', 'opt out', 'optout']);
const START_WORDS = new Set(['start', 'subscribe', 'unstop']);

webhook.post('/gupshup/:secret', async (c) => {
  if (!c.env.WEBHOOK_PATH_SECRET || !safeEqual(c.req.param('secret'), c.env.WEBHOOK_PATH_SECRET)) {
    return c.json({ error: 'not_found' }, 404);
  }
  const body: any = await c.req.json().catch(() => null);
  if (!body) return c.text('ok'); // Gupshup sends an empty test ping when saving the URL
  try {
    for (const ev of normalize(body, c.env)) {
      if (ev.kind === 'status') await onStatus(c.env, ev, c.executionCtx);
      else if (ev.kind === 'inbound') await onInbound(c.env, ev, c.executionCtx);
      // echoes (messages you typed in the WhatsApp Business app) are logged only
      else if (ev.kind === 'echo') await logEcho(c.env, ev);
    }
  } catch (e) {
    console.error('webhook error', e, JSON.stringify(body).slice(0, 2000));
  }
  return c.text('ok'); // always 200 so Gupshup doesn't retry-storm on our bugs
});

type Ev =
  | { kind: 'status'; ids: string[]; status: string; phone?: string; error?: string }
  | { kind: 'inbound'; id: string; phone: string; name?: string; text: string; type: string; contextId?: string }
  | { kind: 'echo'; id: string; phone: string; text: string };

function normalize(b: any, env: Env): Ev[] {
  const out: Ev[] = [];
  const cc = env.DEFAULT_COUNTRY_CODE;
  // ---- Gupshup v2 ----
  if (b.type === 'message-event' && b.payload) {
    const p = b.payload;
    out.push({
      kind: 'status',
      ids: [p.gsId, p.id].filter(Boolean),
      status: p.type,
      phone: p.destination,
      error: p.type === 'failed' ? `${p.payload?.code ?? ''} ${p.payload?.reason ?? ''}`.trim() : undefined,
    });
  } else if (b.type === 'message' && b.payload) {
    const p = b.payload;
    const inner = p.payload ?? {};
    out.push({
      kind: 'inbound',
      id: p.id,
      phone: normalizePhone(p.source ?? p.sender?.phone, cc) ?? String(p.source),
      name: p.sender?.name,
      type: p.type,
      text: String(inner.text ?? inner.title ?? inner.caption ?? inner.url ?? ''),
      contextId: p.context?.gsId ?? p.context?.id,
    });
  }
  // ---- Meta v3 (also used for coexistence events) ----
  for (const entry of b.entry ?? []) {
    for (const ch of entry.changes ?? []) {
      const v = ch.value ?? {};
      for (const s of v.statuses ?? []) {
        out.push({
          kind: 'status',
          ids: [s.gs_id, s.meta_msg_id, s.id].filter(Boolean),
          status: s.status,
          phone: s.recipient_id,
          error: s.errors?.length ? s.errors.map((e: any) => `${e.code} ${e.title ?? e.message ?? ''}`).join('; ') : undefined,
        });
      }
      const names = new Map<string, string>((v.contacts ?? []).map((x: any) => [x.wa_id, x.profile?.name]));
      for (const m of v.messages ?? []) {
        out.push({
          kind: 'inbound',
          id: m.id,
          phone: normalizePhone(m.from, cc) ?? String(m.from),
          name: names.get(m.from),
          type: m.type,
          text: String(m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? ''),
          contextId: m.context?.id,
        });
      }
      for (const m of v.message_echoes ?? []) {
        out.push({ kind: 'echo', id: m.id, phone: normalizePhone(m.to, cc) ?? String(m.to), text: String(m.text?.body ?? '') });
      }
    }
  }
  return out;
}

async function onStatus(env: Env, ev: Extract<Ev, { kind: 'status' }>, ctx: { waitUntil(p: Promise<unknown>): void }) {
  if (!ev.ids.length) return;
  const ph = ev.ids.map(() => '?').join(',');
  const msg = await env.DB.prepare(`SELECT id, tenant_id, status, provider_id FROM messages WHERE provider_id IN (${ph}) LIMIT 1`)
    .bind(...ev.ids)
    .first<{ id: string; tenant_id: string; status: string; provider_id: string }>();
  if (!msg) return;
  const status = ev.status === 'enqueued' ? 'submitted' : ev.status;
  const isUpgrade = status === 'failed' || (RANK[status] ?? -1) > (RANK[msg.status] ?? -1);
  if (!isUpgrade) return;
  await env.DB.prepare('UPDATE messages SET status = ?, error = COALESCE(?, error), updated_at = ? WHERE id = ?')
    .bind(status, ev.error ?? null, now(), msg.id)
    .run();
  ctx.waitUntil(forward(env, msg.tenant_id, { type: 'message.status', message_id: msg.id, status, error: ev.error ?? null }));
}

async function onInbound(env: Env, ev: Extract<Ev, { kind: 'inbound' }>, ctx: { waitUntil(p: Promise<unknown>): void }) {
  // Dedupe (Gupshup retries)
  if (await env.DB.prepare(`SELECT 1 FROM messages WHERE provider_id = ? AND direction = 'in'`).bind(ev.id).first()) return;

  // Shared number: attribute the reply to the tenant that replied-to message came from, else the last tenant that messaged this phone.
  let tenantId: string | null = null;
  if (ev.contextId) {
    tenantId = (await env.DB.prepare('SELECT tenant_id FROM messages WHERE provider_id = ?').bind(ev.contextId).first<{ tenant_id: string }>())?.tenant_id ?? null;
  }
  if (!tenantId) {
    tenantId = (await env.DB.prepare(`SELECT tenant_id FROM messages WHERE phone = ? AND direction = 'out' ORDER BY created_at DESC LIMIT 1`)
      .bind(ev.phone)
      .first<{ tenant_id: string }>())?.tenant_id ?? null;
  }

  const t = now();
  await env.DB.prepare(
    `INSERT INTO messages (id, tenant_id, phone, direction, kind, body, provider_id, status, created_at, updated_at)
     VALUES (?, ?, ?, 'in', 'inbound', ?, ?, 'received', ?, ?)`,
  )
    .bind(uid('msg_'), tenantId, ev.phone, ev.text.slice(0, 4096), ev.id, t, t)
    .run();

  const word = ev.text.trim().toLowerCase();
  if (STOP_WORDS.has(word)) {
    await env.DB.prepare('INSERT OR IGNORE INTO opt_outs (phone, reason, created_at) VALUES (?, ?, ?)').bind(ev.phone, 'user_stop', t).run();
    await env.DB.prepare(`UPDATE jobs SET status = 'cancelled', last_error = 'opted out', updated_at = ? WHERE phone = ? AND status = 'pending'`)
      .bind(t, ev.phone)
      .run();
  } else if (START_WORDS.has(word)) {
    await env.DB.prepare('DELETE FROM opt_outs WHERE phone = ?').bind(ev.phone).run();
  }

  if (!tenantId) return;
  await env.DB.prepare(
    `INSERT INTO contacts (tenant_id, phone, name, created_at, last_inbound_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, phone) DO UPDATE SET last_inbound_at = excluded.last_inbound_at, name = COALESCE(contacts.name, excluded.name)`,
  )
    .bind(tenantId, ev.phone, ev.name ?? null, t, t)
    .run();
  // A reply stops flows marked stop_on_reply
  await env.DB.prepare(
    `UPDATE jobs SET status = 'cancelled', last_error = 'user replied', updated_at = ? WHERE tenant_id = ? AND phone = ? AND status = 'pending' AND stop_on_reply = 1`,
  )
    .bind(t, tenantId, ev.phone)
    .run();

  ctx.waitUntil(forward(env, tenantId, { type: 'message.inbound', phone: ev.phone, name: ev.name ?? null, text: ev.text, message_type: ev.type }));
}

async function logEcho(env: Env, ev: Extract<Ev, { kind: 'echo' }>) {
  const t = now();
  await env.DB.prepare(
    `INSERT INTO messages (id, tenant_id, phone, direction, kind, body, provider_id, status, created_at, updated_at)
     VALUES (?, NULL, ?, 'out', 'echo', ?, ?, 'sent', ?, ?)`,
  )
    .bind(uid('msg_'), ev.phone, ev.text.slice(0, 4096), ev.id, t, t)
    .run();
}

/** POST an event to the tenant's webhook, signed: X-WA-Signature = hex HMAC-SHA256(secret, `${timestamp}.${body}`). */
async function forward(env: Env, tenantId: string, payload: Record<string, unknown>) {
  const t = await env.DB.prepare('SELECT webhook_url, webhook_secret FROM tenants WHERE id = ?')
    .bind(tenantId)
    .first<{ webhook_url: string | null; webhook_secret: string | null }>();
  if (!t?.webhook_url) return;
  const ts = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({ ...payload, tenant_id: tenantId, at: Date.now() });
  const sig = t.webhook_secret ? await hmac(t.webhook_secret, `${ts}.${body}`) : '';
  try {
    await fetch(t.webhook_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WA-Timestamp': ts, 'X-WA-Signature': sig },
      body,
    });
  } catch (e) {
    console.error('tenant webhook failed', tenantId, e);
  }
}
