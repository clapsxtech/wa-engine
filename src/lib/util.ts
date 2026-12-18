const enc = new TextEncoder();

export const now = () => Date.now();

export function uid(prefix = ''): string {
  return prefix + crypto.randomUUID().replace(/-/g, '');
}

export function randomToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Uniform random numeric code (rejection sampling, no modulo bias). */
export function randomDigits(len: number): string {
  let out = '';
  while (out.length < len) {
    const b = crypto.getRandomValues(new Uint8Array(16));
    for (const x of b) if (x < 250 && out.length < len) out += String(x % 10);
  }
  return out;
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');

export async function sha256(s: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

export async function hmac(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}

export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/**
 * Normalise to digits with country code, no "+" (the form Gupshup expects).
 * "+91 98765-43210" -> "919876543210"; "9876543210" -> "<cc>9876543210"; "0098..." -> "98..."
 */
export function normalizePhone(input: unknown, defaultCc: string): string | null {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  let s = String(input).trim();
  const hadPlus = s.startsWith('+');
  s = s.replace(/\D/g, '');
  if (!hadPlus) {
    if (s.startsWith('00')) s = s.slice(2);
    else if (s.length === 11 && s.startsWith('0')) s = defaultCc + s.slice(1);
    else if (s.length === 10) s = defaultCc + s;
  }
  if (s.length < 8 || s.length > 15) return null;
  return s;
}

export function safeJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

/** Render "{{a.b}}" placeholders against a context object. Missing values become "". */
export function render(tpl: string, ctx: Record<string, unknown>): string {
  return tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, path: string) => {
    let v: any = ctx;
    for (const k of path.split('.')) v = v == null ? undefined : v[k];
    return v == null ? '' : String(v);
  });
}
