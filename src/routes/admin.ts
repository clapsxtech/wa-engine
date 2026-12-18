import { Hono } from 'hono';
import type { AppBindings } from '../env';
import { now, randomToken, safeEqual, sha256 } from '../lib/util';
import { runDueJobs } from '../services/flows';

/** Admin API (you, not tenants): "Authorization: Bearer <ADMIN_TOKEN>". */
export const admin = new Hono<AppBindings>();

admin.use('*', async (c, next) => {
  const tok = (c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!c.env.ADMIN_TOKEN || !tok || !safeEqual(tok, c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401);
  await next();
});

const SLUG = /^[a-z0-9][a-z0-9_-]{1,40}$/;
const NAME = /^[a-z0-9_]{1,64}$/;

// ---- Tenants ----
admin.post('/tenants', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  if (!SLUG.test(b.id ?? '')) return c.json({ error: 'id must be a slug like "skillvard"' }, 400);
  if (!b.name) return c.json({ error: 'name required' }, 400);
  const apiKey = `wae_${randomToken(24)}`;
  const webhookSecret = b.webhook_url ? randomToken(24) : null;
  try {
    await c.env.DB.prepare(
      `INSERT INTO tenants (id, name, brand_name, api_key_hash, webhook_url, webhook_secret, otp_hourly_cap, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(b.id, b.name, b.brand_name ?? b.name, await sha256(apiKey), b.webhook_url ?? null, webhookSecret, b.otp_hourly_cap ?? 500, now())
      .run();
  } catch (e: any) {
    return c.json({ error: 'tenant exists?', detail: String(e?.message ?? e) }, 409);
  }
  // The API key is shown ONCE. Store it in the tenant's backend env.
  return c.json({ id: b.id, api_key: apiKey, webhook_secret: webhookSecret }, 201);
});

admin.get('/tenants', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT id, name, brand_name, webhook_url, otp_hourly_cap, active, created_at FROM tenants ORDER BY created_at',
  ).all();
  return c.json({ tenants: results });
});

admin.patch('/tenants/:id', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const fields = ['name', 'brand_name', 'webhook_url', 'otp_hourly_cap', 'active'].filter((f) => f in b);
  if (!fields.length) return c.json({ error: 'nothing to update' }, 400);
  const r = await c.env.DB.prepare(`UPDATE tenants SET ${fields.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`)
    .bind(...fields.map((f) => b[f]), c.req.param('id'))
    .run();
  return c.json({ updated: r.meta.changes });
});

admin.post('/tenants/:id/rotate-key', async (c) => {
  const apiKey = `wae_${randomToken(24)}`;
  const r = await c.env.DB.prepare('UPDATE tenants SET api_key_hash = ? WHERE id = ?').bind(await sha256(apiKey), c.req.param('id')).run();
  return r.meta.changes ? c.json({ api_key: apiKey }) : c.json({ error: 'not_found' }, 404);
});

admin.post('/tenants/:id/rotate-webhook-secret', async (c) => {
  const s = randomToken(24);
  const r = await c.env.DB.prepare('UPDATE tenants SET webhook_secret = ? WHERE id = ?').bind(s, c.req.param('id')).run();
  return r.meta.changes ? c.json({ webhook_secret: s }) : c.json({ error: 'not_found' }, 404);
});

// ---- Templates (logical name -> Gupshup template) ----
admin.put('/templates', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const list: any[] = Array.isArray(b) ? b : [b];
  const stmts = [];
  for (const t of list) {
    if (!NAME.test(t.name ?? '') || !t.gupshup_template_id) return c.json({ error: 'each template needs name + gupshup_template_id', got: t }, 400);
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO templates (tenant_id, name, gupshup_template_id, category, language, params, button_params, media_type, media_url, description, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, name) DO UPDATE SET gupshup_template_id = excluded.gupshup_template_id, category = excluded.category,
           language = excluded.language, params = excluded.params, button_params = excluded.button_params,
           media_type = excluded.media_type, media_url = excluded.media_url, description = excluded.description, updated_at = excluded.updated_at`,
      ).bind(
        t.tenant_id ?? '', t.name, t.gupshup_template_id, (t.category ?? 'UTILITY').toUpperCase(), t.language ?? 'en',
        JSON.stringify(t.params ?? []), t.button_params ? JSON.stringify(t.button_params) : null,
        t.media_type ?? null, t.media_url ?? null, t.description ?? null, now(),
      ),
    );
  }
  await c.env.DB.batch(stmts);
  return c.json({ upserted: stmts.length });
});

admin.get('/templates', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM templates ORDER BY tenant_id, name').all();
  return c.json({ templates: results });
});

admin.delete('/templates/:tenant/:name', async (c) => {
  const tenant = c.req.param('tenant') === '_global' ? '' : c.req.param('tenant');
  const r = await c.env.DB.prepare('DELETE FROM templates WHERE tenant_id = ? AND name = ?').bind(tenant, c.req.param('name')).run();
  return c.json({ deleted: r.meta.changes });
});

// ---- Flows (event-driven follow-up sequences) ----
admin.put('/flows', async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  const list: any[] = Array.isArray(b) ? b : [b];
  const stmts = [];
  for (const f of list) {
    const stepsOk = Array.isArray(f.steps) && f.steps.length > 0 &&
      f.steps.every((s: any) => NAME.test(s?.template ?? '') && Number.isFinite(s?.delay_minutes));
    if (!NAME.test(f.name ?? '') || !f.trigger_event || !stepsOk) {
      return c.json({ error: 'flow needs name, trigger_event, steps[{delay_minutes, template}]', got: f }, 400);
    }
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO flows (tenant_id, name, trigger_event, steps, cancel_on, stop_on_reply, active, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, name) DO UPDATE SET trigger_event = excluded.trigger_event, steps = excluded.steps,
           cancel_on = excluded.cancel_on, stop_on_reply = excluded.stop_on_reply, active = excluded.active, updated_at = excluded.updated_at`,
      ).bind(
        f.tenant_id ?? '', f.name, f.trigger_event, JSON.stringify(f.steps), JSON.stringify(f.cancel_on ?? []),
        f.stop_on_reply ? 1 : 0, f.active === false ? 0 : 1, now(),
      ),
    );
  }
  await c.env.DB.batch(stmts);
  return c.json({ upserted: stmts.length });
});

admin.get('/flows', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM flows ORDER BY tenant_id, name').all();
  return c.json({ flows: results });
});

// ---- Ops ----
admin.get('/stats', async (c) => {
  const since = now() - 86400_000;
  const { results: messages } = await c.env.DB.prepare(
    `SELECT tenant_id, kind, status, COUNT(*) AS n FROM messages WHERE created_at > ? GROUP BY tenant_id, kind, status`,
  ).bind(since).all();
  const { results: jobs } = await c.env.DB.prepare(`SELECT status, COUNT(*) AS n FROM jobs GROUP BY status`).all();
  return c.json({ last_24h: messages, jobs });
});

admin.post('/run-jobs', async (c) => c.json(await runDueJobs(c.env)));

admin.delete('/opt-outs/:phone', async (c) => {
  const r = await c.env.DB.prepare('DELETE FROM opt_outs WHERE phone = ?').bind(c.req.param('phone')).run();
  return c.json({ deleted: r.meta.changes });
});
