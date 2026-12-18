export interface Env {
  DB: D1Database;

  // ---- vars (wrangler.toml) ----
  GUPSHUP_MODE: 'mock' | 'v1' | 'partner'; // mock = log only, never sends
  GUPSHUP_SOURCE: string;          // your WhatsApp number, digits with country code, e.g. 919876543210
  GUPSHUP_APP_NAME: string;        // Gupshup app name (src.name)
  GUPSHUP_APP_ID?: string;         // needed for GUPSHUP_MODE=partner
  DEFAULT_COUNTRY_CODE: string;    // e.g. "91" — prefixed to 10-digit local numbers
  OTP_TTL_SECONDS?: string;        // default 300
  OTP_LENGTH?: string;             // default 6

  // ---- secrets (wrangler secret put / .dev.vars) ----
  GUPSHUP_API_KEY?: string;        // v1 self-serve API key (header "apikey")
  GUPSHUP_APP_TOKEN?: string;      // partner app access token (GUPSHUP_MODE=partner)
  ADMIN_TOKEN: string;             // for /admin/* routes
  OTP_PEPPER: string;              // random secret mixed into OTP hashes
  WEBHOOK_PATH_SECRET: string;     // Gupshup callback URL = /webhooks/gupshup/<this>
}

export interface Tenant {
  id: string;
  name: string;
  brand_name: string;
  webhook_url: string | null;
  webhook_secret: string | null;
  otp_hourly_cap: number;
  active: number;
}

export type AppBindings = { Bindings: Env; Variables: { tenant: Tenant } };
