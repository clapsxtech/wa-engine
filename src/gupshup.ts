/**
 * Gupshup adapter.
 *
 *  GUPSHUP_MODE=mock     -> never calls Gupshup; logs and returns a fake id (local dev / tests)
 *  GUPSHUP_MODE=v1       -> self-serve API  (https://api.gupshup.io/wa/api/v1/...), header "apikey"
 *  GUPSHUP_MODE=partner  -> Partner API v3  (https://partner.gupshup.io/partner/app/{appId}/v3/message),
 *                           Meta Cloud API payload, header "Authorization: <app token>".
 *                           In this mode templates.gupshup_template_id holds the template NAME.
 *
 * Refs: docs.gupshup.io/reference/sending-authentication-template, docs.gupshup.io/reference/msg,
 *       partner-docs.gupshup.io/reference/post_partner-app-appid-v3-message-9
 */
import type { Env } from './env';
import { uid } from './lib/util';

export interface SendResult {
  ok: boolean;
  providerId?: string;
  error?: string;
  retryable?: boolean;
}

export interface TemplateSend {
  phone: string;
  templateId: string;
  category: string;
  language: string;
  params: string[];
  buttonParams: string[];
  media?: { type: string; url: string };
}

const V1 = 'https://api.gupshup.io/wa/api/v1';

export async function sendTemplateMessage(env: Env, m: TemplateSend): Promise<SendResult> {
  if (env.GUPSHUP_MODE === 'mock') return mock('template', m);
  if (env.GUPSHUP_MODE === 'partner') return partnerTemplate(env, m);

  // v1: dynamic button values follow the body params in one array. For AUTHENTICATION
  // templates Gupshup requires the code twice (body + copy-code button): ["123456","123456"].
  const form: Record<string, string> = {
    ...v1Base(env, m.phone),
    template: JSON.stringify({ id: m.templateId, params: [...m.params, ...m.buttonParams] }),
  };
  if (m.media) form.message = JSON.stringify({ type: m.media.type, [m.media.type]: { link: m.media.url } });
  return v1Post(env, '/template/msg', form);
}

export async function sendTextMessage(env: Env, m: { phone: string; text: string }): Promise<SendResult> {
  if (env.GUPSHUP_MODE === 'mock') return mock('text', m);
  if (env.GUPSHUP_MODE === 'partner') {
    return partnerPost(env, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: m.phone,
      type: 'text',
      text: { body: m.text },
    });
  }
  return v1Post(env, '/msg', { ...v1Base(env, m.phone), message: JSON.stringify({ type: 'text', text: m.text }) });
}

function v1Base(env: Env, phone: string) {
  return { channel: 'whatsapp', source: env.GUPSHUP_SOURCE, 'src.name': env.GUPSHUP_APP_NAME, destination: phone };
}

async function v1Post(env: Env, path: string, form: Record<string, string>): Promise<SendResult> {
  if (!env.GUPSHUP_API_KEY) return { ok: false, error: 'GUPSHUP_API_KEY not configured' };
  return doFetch(`${V1}${path}`, {
    method: 'POST',
    headers: { apikey: env.GUPSHUP_API_KEY, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
}

function partnerTemplate(env: Env, m: TemplateSend): Promise<SendResult> {
  const components: any[] = [];
  if (m.media) {
    components.push({ type: 'header', parameters: [{ type: m.media.type, [m.media.type]: { link: m.media.url } }] });
  }
  if (m.params.length) components.push({ type: 'body', parameters: m.params.map((text) => ({ type: 'text', text })) });
  // AUTHENTICATION copy-code / one-tap buttons and dynamic URL buttons both use sub_type "url".
  m.buttonParams.forEach((text, i) =>
    components.push({ type: 'button', sub_type: 'url', index: String(i), parameters: [{ type: 'text', text }] }),
  );
  return partnerPost(env, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: m.phone,
    type: 'template',
    template: { name: m.templateId, language: { code: m.language }, components },
  });
}

async function partnerPost(env: Env, body: unknown): Promise<SendResult> {
  if (!env.GUPSHUP_APP_ID || !env.GUPSHUP_APP_TOKEN) return { ok: false, error: 'GUPSHUP_APP_ID / GUPSHUP_APP_TOKEN not configured' };
  return doFetch(`https://partner.gupshup.io/partner/app/${env.GUPSHUP_APP_ID}/v3/message`, {
    method: 'POST',
    headers: { Authorization: env.GUPSHUP_APP_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function doFetch(url: string, init: RequestInit): Promise<SendResult> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (e: any) {
    return { ok: false, error: `network: ${e?.message ?? e}`, retryable: true };
  }
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  // v1 returns {"status":"submitted"|"success","messageId":...}; partner returns {"messages":[{"id":...}]}
  const id: string | undefined = json?.messageId ?? json?.messages?.[0]?.id;
  if (res.ok && id && json?.status !== 'error') return { ok: true, providerId: id };
  const msg = json?.message ?? json?.error?.message ?? (text.slice(0, 300) || res.statusText);
  return { ok: false, error: `gupshup ${res.status}: ${msg}`, retryable: res.status === 429 || res.status >= 500 };
}

function mock(kind: string, m: unknown): SendResult {
  console.log(`[gupshup:mock] ${kind}`, JSON.stringify(m));
  return { ok: true, providerId: uid('mock-') };
}
