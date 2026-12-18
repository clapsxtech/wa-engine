import type { Env, Tenant } from '../env';
import { hmac, now, randomDigits, safeEqual, uid } from '../lib/util';
import { SendError, sendTemplate } from './send';

const RESEND_COOLDOWN_MS = 30_000;
const MAX_PER_PHONE_PER_HOUR = 5;
const MAX_PER_PHONE_PER_DAY = 15;
const MAX_ATTEMPTS = 5;

const hashCode = (env: Env, otpId: string, code: string) => hmac(env.OTP_PEPPER, `${otpId}:${code}`);

export async function sendOtp(env: Env, tenant: Tenant, phone: string, purpose: string) {
  const t = now();
  const stats = await env.DB.prepare(
    `SELECT
       (SELECT MAX(created_at) FROM otps WHERE tenant_id = ?1 AND phone = ?2) AS last_at,
       (SELECT COUNT(*) FROM otps WHERE phone = ?2 AND created_at > ?3) AS phone_hour,
       (SELECT COUNT(*) FROM otps WHERE phone = ?2 AND created_at > ?4) AS phone_day,
       (SELECT COUNT(*) FROM otps WHERE tenant_id = ?1 AND created_at > ?3) AS tenant_hour`,
  )
    .bind(tenant.id, phone, t - 3600_000, t - 86400_000)
    .first<{ last_at: number | null; phone_hour: number; phone_day: number; tenant_hour: number }>();

  if (stats?.last_at && t - stats.last_at < RESEND_COOLDOWN_MS) {
    const wait = Math.ceil((RESEND_COOLDOWN_MS - (t - stats.last_at)) / 1000);
    throw new SendError('cooldown', `Please wait ${wait}s before requesting another code`, 429);
  }
  if ((stats?.phone_hour ?? 0) >= MAX_PER_PHONE_PER_HOUR || (stats?.phone_day ?? 0) >= MAX_PER_PHONE_PER_DAY) {
    throw new SendError('rate_limited', 'Too many codes requested for this number. Try again later.', 429);
  }
  if ((stats?.tenant_hour ?? 0) >= tenant.otp_hourly_cap) {
    throw new SendError('tenant_rate_limited', 'OTP volume cap reached for this tenant', 429);
  }

  const ttl = Number(env.OTP_TTL_SECONDS ?? 300) * 1000;
  const code = randomDigits(Number(env.OTP_LENGTH ?? 6));
  const id = uid('otp_');
  // A newer code supersedes older unused ones for the same purpose.
  await env.DB.batch([
    env.DB.prepare('UPDATE otps SET consumed_at = ? WHERE tenant_id = ? AND phone = ? AND purpose = ? AND consumed_at IS NULL')
      .bind(t, tenant.id, phone, purpose),
    env.DB.prepare('INSERT INTO otps (id, tenant_id, phone, purpose, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, tenant.id, phone, purpose, await hashCode(env, id, code), t + ttl, t),
  ]);

  // Template "otp-<purpose>" if registered, else "otp". Code fills the body and the copy-code button.
  const templateName = (await env.DB.prepare(`SELECT 1 FROM templates WHERE name = ? AND tenant_id IN (?, '')`)
    .bind(`otp_${purpose}`, tenant.id)
    .first())
    ? `otp_${purpose}`
    : 'otp';
  const out = await sendTemplate(env, {
    tenant,
    phone,
    template: templateName,
    params: [code],
    buttonParams: [code],
    kind: 'otp',
    logBody: false,
  });
  await env.DB.prepare('UPDATE otps SET message_id = ? WHERE id = ?').bind(out.message_id, id).run();
  if (out.status === 'failed') {
    await env.DB.prepare('UPDATE otps SET consumed_at = ? WHERE id = ?').bind(now(), id).run();
    throw new SendError('send_failed', out.error ?? 'Could not send WhatsApp message', 502);
  }
  return { otp_id: id, expires_in: ttl / 1000, message_id: out.message_id };
}

export async function verifyOtp(env: Env, tenant: Tenant, phone: string, purpose: string, code: string) {
  const t = now();
  const row = await env.DB.prepare(
    `SELECT id, code_hash, attempts, expires_at FROM otps
     WHERE tenant_id = ? AND phone = ? AND purpose = ? AND consumed_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(tenant.id, phone, purpose)
    .first<{ id: string; code_hash: string; attempts: number; expires_at: number }>();

  if (!row) return { verified: false, reason: 'no_active_code' };
  if (row.expires_at < t) return { verified: false, reason: 'expired' };
  if (row.attempts >= MAX_ATTEMPTS) return { verified: false, reason: 'too_many_attempts' };

  // Count the attempt before comparing so parallel guesses can't exceed the cap.
  const bumped = await env.DB.prepare('UPDATE otps SET attempts = attempts + 1 WHERE id = ? AND attempts < ? AND consumed_at IS NULL')
    .bind(row.id, MAX_ATTEMPTS)
    .run();
  if (!bumped.meta.changes) return { verified: false, reason: 'too_many_attempts' };

  const ok = safeEqual(await hashCode(env, row.id, String(code).trim()), row.code_hash);
  if (!ok) return { verified: false, reason: 'invalid_code', attempts_left: MAX_ATTEMPTS - row.attempts - 1 };

  // Single use: only one concurrent verify can consume it.
  const consumed = await env.DB.prepare('UPDATE otps SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL').bind(t, row.id).run();
  if (!consumed.meta.changes) return { verified: false, reason: 'no_active_code' };
  return { verified: true, phone, purpose };
}
