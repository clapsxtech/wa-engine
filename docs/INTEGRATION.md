# Connecting the LMS and store to wa-engine

wa-engine is a server-to-server API. Only your LMS or store **backend** calls it, using the tenant API key. Never put the key in browser or mobile code.

```
Browser ──► LMS/store backend ──(Bearer wae_…)──► wa-engine ──► Gupshup ──► WhatsApp
                    ▲                                  │
                    └──── signed webhook (optional) ◄──┘  delivery status, replies
```

## Basics

- **Base URL:** `https://wa-engine.skillvard.com` (also reachable at `wa-engine.clapsxtech.workers.dev`).
- **Auth header:** `Authorization: Bearer <tenant api key>`. Each academy, and the store, is its own tenant with its own key.
- **Phone numbers:** send them as `+919876543210`, `919876543210` or `9876543210`. A 10-digit number gets `DEFAULT_COUNTRY_CODE` added in front.
- **Idempotency:** send `idempotency_key` in the body, or an `Idempotency-Key` header. If you retry with the same key, you get the first result back and nothing is sent twice.

## 1. WhatsApp login (every tenant)

```js
// POST /auth/whatsapp/start   (your LMS backend)
const r = await fetch(`${WA}/v1/otp/send`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${process.env.WA_ENGINE_KEY}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ phone: req.body.phone, purpose: 'login' }),
});
// 200 {otp_id, expires_in}
// 429 {error:"cooldown"|"rate_limited"}: show the message to the user
// 502 {error:"send_failed"}

// POST /auth/whatsapp/verify
const v = await fetch(`${WA}/v1/otp/verify`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${process.env.WA_ENGINE_KEY}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ phone: req.body.phone, code: req.body.code, purpose: 'login' }),
}).then(r => r.json());

if (v.verified) {
  // v.phone is normalised (e.g. "919876543210"). Find or create the user by phone, then create YOUR session/JWT.
} else {
  // v.reason: invalid_code (with attempts_left) | expired | too_many_attempts | no_active_code
}
```

Built-in limits:
- Codes are 6 digits and last 5 minutes.
- Each code allows 5 attempts and can be used once.
- You must wait 30 seconds before resending.
- Each phone can receive 5 codes per hour and 15 per day.
- Each tenant can send `otp_hourly_cap` codes per hour.
- Requesting a new code cancels the previous one.

The engine only confirms that the person controls the phone; your backend still creates its own session. Use a different `purpose` for each use (`login`, `signup`, `checkout`, `change_phone`) so a code sent for one can't be used for another.

## 2. Store OTP (checkout or account)

This is the same call with a different purpose:

```json
POST /v1/otp/send    {"phone":"+919876543210","purpose":"checkout"}
POST /v1/otp/verify  {"phone":"+919876543210","purpose":"checkout","code":"123456"}
```

## 3. Follow-ups: send events, the engine handles the timing

Post a business event. Flows (see `scripts/seed.json`) decide which templates go out and when, and which later events cancel them.

```json
POST /v1/events
{
  "event": "cart_abandoned",
  "phone": "+919876543210",
  "ref": "cart_8812",
  "data": { "name": "Asha", "items": "Python Mastery (₹499)", "cart_url": "https://store.example.com/cart/8812" },
  "idempotency_key": "cart_abandoned:cart_8812"
}
→ 202 {"event_id":"evt_…","scheduled":2,"cancelled":0}
```

The fields in `data` fill the template placeholders: `{{name}}`, `{{order_id}}` and so on.

### Events the seeded flows understand

| Event | What happens | Cancelled by |
|---|---|---|
| `user_signed_up` | `welcome_student` now | – |
| `course_enrolled` | `course_enrolled` now, `learning_nudge` after 3 days and again after 7 days | `course_started`, `course_completed` |
| `course_completed` | `certificate_ready` now | – |
| `payment_due` | `payment_due` now and again after 2 days | `payment_received` |
| `order_placed` | `order_confirmed` now, and stops cart and payment-retry messages | – |
| `order_shipped` | `order_shipped` now | – |
| `order_delivered` | `order_delivered` now | – |
| `cart_abandoned` | `cart_reminder_1` after 1 hour, `cart_reminder_2` after 24 hours | `order_placed`, or the user replying |
| `payment_failed` | `payment_failed` now and again after 6 hours | `order_placed`, `payment_received` |

To add or change flows, use `PUT /admin/flows`; no code changes are needed. A flow with `tenant_id: "acme"` overrides the global flow of the same name for that tenant only.

## 4. Direct and scheduled sends

```json
POST /v1/messages        {"phone":"…","template":"class_reminder","data":{"name":"Asha","class_title":"Live: SQL","starts_at":"7 PM","join_url":"…"}}
POST /v1/messages        {"phone":"…","template":"class_reminder","data":{…},"send_at":"2026-12-20T13:00:00Z"}   // scheduled
POST /v1/messages/text   {"phone":"…","text":"Thanks! We've received your query."}   // only within 24h of their last message
POST /v1/followups/cancel {"phone":"…","flow":"cart_recovery"}           // or {"phone":"…","ref":"cart_8812"}
GET  /v1/followups?phone=…    GET /v1/messages?phone=…    GET /v1/messages/:id
PUT  /v1/contacts {"phone":"…","name":"Asha","attrs":{"city":"Kochi"}}   // usable as {{contact.city}}
GET  /v1/contacts/:phone      // includes opted_out
```

Errors look like `{"error":"<code>","message":"…"}`. The codes are:
- `opted_out` (409)
- `outside_24h_window` (409)
- `template_not_found` (404)
- `invalid_phone` (400)
- `cooldown` / `rate_limited` (429)

## 5. Optional: receiving delivery status and replies

Create the tenant with a `webhook_url`, and the engine will POST these to it:

```json
{"type":"message.status","message_id":"msg_…","status":"delivered|read|failed","error":null,"tenant_id":"…","at":…}
{"type":"message.inbound","phone":"919876543210","name":"Asha","text":"…","message_type":"text","tenant_id":"…","at":…}
```

Check the signature: `X-WA-Signature == hex(HMAC_SHA256(webhook_secret, X-WA-Timestamp + "." + rawBody))`. You receive the `webhook_secret` once, when the tenant is created.

Because every tenant shares one number, a reply is matched to the tenant whose message the user replied to. If there's no such message, it goes to the last tenant that messaged that phone.
