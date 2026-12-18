import type { Env, Tenant } from '../env';
import { now, safeJson, uid } from '../lib/util';
import { SendError, sendTemplate } from './send';

export interface FlowStep {
  delay_minutes: number;
  template: string;
}
interface FlowRow {
  tenant_id: string;
  name: string;
  trigger_event: string;
  steps: string;
  cancel_on: string;
  stop_on_reply: number;
}

/** Flows active for a tenant: tenant-specific rows override global ones with the same name. */
async function flowsFor(env: Env, tenantId: string): Promise<FlowRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM flows WHERE active = 1 AND tenant_id IN (?, '') ORDER BY tenant_id = '' `,
  )
    .bind(tenantId)
    .all<FlowRow>();
  const seen = new Set<string>();
  return results.filter((f) => (seen.has(f.name) ? false : (seen.add(f.name), true)));
}

export async function handleEvent(
  env: Env,
  tenant: Tenant,
  input: { phone: string; event: string; data: Record<string, unknown>; ref?: string | null; idempotencyKey?: string | null },
) {
  const t = now();
  const eventId = uid('evt_');
  if (input.idempotencyKey) {
    const prev = await env.DB.prepare('SELECT id FROM events WHERE tenant_id = ? AND idempotency_key = ?')
      .bind(tenant.id, input.idempotencyKey)
      .first<{ id: string }>();
    if (prev) return { event_id: prev.id, duplicate: true, scheduled: 0, cancelled: 0 };
  }
  await env.DB.prepare(
    'INSERT INTO events (id, tenant_id, phone, name, ref, data, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(eventId, tenant.id, input.phone, input.event, input.ref ?? null, JSON.stringify(input.data), input.idempotencyKey ?? null, t)
    .run();

  const flows = await flowsFor(env, tenant.id);

  // 1) Cancel pending steps of flows that this event stops (e.g. order_placed stops cart_recovery).
  let cancelled = 0;
  for (const f of flows) {
    if (!safeJson<string[]>(f.cancel_on, []).includes(input.event)) continue;
    // Not scoped by ref: a cart id and the order id that converts it usually differ.
    cancelled += await cancelJobs(env, tenant.id, input.phone, f.name, null);
  }

  // 2) Start flows triggered by this event. Restarting a flow replaces its pending steps for the same ref.
  let scheduled = 0;
  const stmts: D1PreparedStatement[] = [];
  for (const f of flows.filter((f) => f.trigger_event === input.event)) {
    cancelled += await cancelJobs(env, tenant.id, input.phone, f.name, input.ref ?? null);
    safeJson<FlowStep[]>(f.steps, []).forEach((s, i) => {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO jobs (id, tenant_id, phone, flow_name, step_index, ref, template_name, data, run_at, stop_on_reply, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          uid('job_'), tenant.id, input.phone, f.name, i, input.ref ?? null, s.template,
          JSON.stringify(input.data), t + Math.max(0, s.delay_minutes) * 60_000, f.stop_on_reply, t, t,
        ),
      );
      scheduled++;
    });
  }
  if (stmts.length) await env.DB.batch(stmts);
  return { event_id: eventId, scheduled, cancelled };
}

export async function cancelJobs(env: Env, tenantId: string, phone: string, flowName?: string | null, ref?: string | null) {
  let sql = `UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE tenant_id = ? AND phone = ? AND status = 'pending'`;
  const args: unknown[] = [now(), tenantId, phone];
  if (flowName) (sql += ' AND flow_name = ?'), args.push(flowName);
  if (ref) (sql += ' AND ref = ?'), args.push(ref);
  const r = await env.DB.prepare(sql).bind(...args).run();
  return r.meta.changes ?? 0;
}

export async function scheduleOne(
  env: Env,
  tenant: Tenant,
  input: { phone: string; template: string; data: Record<string, unknown>; runAt: number; ref?: string | null },
) {
  const id = uid('job_');
  const t = now();
  await env.DB.prepare(
    `INSERT INTO jobs (id, tenant_id, phone, ref, template_name, data, run_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, tenant.id, input.phone, input.ref ?? null, input.template, JSON.stringify(input.data), input.runAt, t, t)
    .run();
  return { job_id: id, run_at: input.runAt };
}

const MAX_JOB_ATTEMPTS = 4;
const BATCH = 50; // per cron tick; sequential sends keep us far below the 20 msg/s coexistence cap

/** Cron: send every due job. */
export async function runDueJobs(env: Env) {
  const t = now();
  // Recover jobs stuck in "processing" (worker died mid-send).
  await env.DB.prepare(`UPDATE jobs SET status = 'pending', updated_at = ? WHERE status = 'processing' AND updated_at < ?`)
    .bind(t, t - 10 * 60_000)
    .run();

  const { results } = await env.DB.prepare(
    `SELECT j.*, t.name AS t_name, t.brand_name, t.webhook_url, t.webhook_secret, t.otp_hourly_cap, t.active
     FROM jobs j JOIN tenants t ON t.id = j.tenant_id
     WHERE j.status = 'pending' AND j.run_at <= ? ORDER BY j.run_at LIMIT ?`,
  )
    .bind(t, BATCH)
    .all<any>();

  let sent = 0, failed = 0;
  for (const j of results) {
    const claim = await env.DB.prepare(`UPDATE jobs SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'pending'`)
      .bind(now(), j.id)
      .run();
    if (!claim.meta.changes) continue; // another tick took it
    if (!j.active) {
      await finishJob(env, j.id, 'skipped', 'tenant inactive');
      continue;
    }
    const tenant: Tenant = {
      id: j.tenant_id, name: j.t_name, brand_name: j.brand_name, webhook_url: j.webhook_url,
      webhook_secret: j.webhook_secret, otp_hourly_cap: j.otp_hourly_cap, active: j.active,
    };
    try {
      const out = await sendTemplate(env, {
        tenant,
        phone: j.phone,
        template: j.template_name,
        data: safeJson(j.data, {}),
        idempotencyKey: `job:${j.id}:${j.attempts}`,
        jobId: j.id,
      });
      if (out.status !== 'failed') {
        await finishJob(env, j.id, 'sent');
        sent++;
      } else {
        await retryOrFail(env, j, out.error ?? 'send failed');
        failed++;
      }
    } catch (e: any) {
      // Permanent problems (opted out, missing template) are not retried.
      if (e instanceof SendError) await finishJob(env, j.id, e.code === 'opted_out' ? 'skipped' : 'failed', e.message);
      else await retryOrFail(env, j, String(e?.message ?? e));
      failed++;
    }
  }
  return { due: results.length, sent, failed };
}

async function finishJob(env: Env, id: string, status: string, err?: string) {
  await env.DB.prepare('UPDATE jobs SET status = ?, last_error = ?, updated_at = ? WHERE id = ?')
    .bind(status, err ?? null, now(), id)
    .run();
}

async function retryOrFail(env: Env, j: any, err: string) {
  const attempts = j.attempts + 1;
  if (attempts >= MAX_JOB_ATTEMPTS) return finishJob(env, j.id, 'failed', err);
  const backoff = 2 ** attempts * 60_000; // 2, 4, 8 minutes
  await env.DB.prepare(`UPDATE jobs SET status = 'pending', attempts = ?, last_error = ?, run_at = ?, updated_at = ? WHERE id = ?`)
    .bind(attempts, err, now() + backoff, now(), j.id)
    .run();
}
