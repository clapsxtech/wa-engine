# wa-engine

wa-engine is a multi-tenant WhatsApp engine (OTP, follow-ups and notifications) on **Cloudflare Workers + D1**. It sends through **Gupshup**, using your coexistence number.

- **WhatsApp OTP login** for every LMS tenant, plus store checkout OTPs. Codes are stored hashed, used once, expire, and are rate-limited.
- **Event-driven follow-ups.** Your app posts an event such as `cart_abandoned` or `course_enrolled`, and flows send templates on a timer. Later events cancel them; for example, `order_placed` stops cart reminders.
- **Direct and scheduled template sends**, plus free-form text inside the 24-hour window.
- **Gupshup webhook.** It records delivery and read status, opts users out on STOP and back in on START, attributes replies to a tenant, and forwards signed events to each tenant.
- **Message log, retries with backoff, and idempotency keys.**

Docs: [docs/INTEGRATION.md](docs/INTEGRATION.md) explains how the LMS and store call it. [docs/TEMPLATES.md](docs/TEMPLATES.md) lists the templates to create in Gupshup.

## Admin dashboard

Open **`/dashboard/`**, for example `https://wa-engine.clapsxtech.workers.dev/dashboard/`, and sign in with `ADMIN_TOKEN`. From there you can:
- see an overview of the last 24 hours;
- create, edit and disable tenants, and rotate their API keys;
- map templates to Gupshup template IDs;
- build follow-up flows (event → timed steps → events that stop them);
- browse the message log and see delivery status;
- see scheduled follow-ups, and send them now or cancel them;
- view events and manage opt-outs;
- send a test OTP, template or event from a test console.

## Layout

```
src/index.ts            routes + cron trigger (every minute)
src/gupshup.ts          Gupshup adapter: mock | v1 (apikey) | partner (v3)
src/services/otp.ts     OTP send/verify + limits
src/services/flows.ts   events → scheduled jobs, cancel rules, cron runner
src/services/send.ts    template/text send, opt-out + 24h checks, logging
src/routes/api.ts       tenant API  (/v1/*)
src/routes/admin.ts     admin API   (/admin/*)
src/routes/webhook.ts   Gupshup callback (/webhooks/gupshup/<secret>)
public/dashboard/       admin UI (static, served by Workers assets)
migrations/             D1 schema
scripts/seed.json       starter templates + flows (LMS + store)
```

## Run locally (mock mode: nothing is sent to WhatsApp)

```bash
npm install
cp .dev.vars.example .dev.vars        # fill in the random values
npm run db:migrate:local
npm run dev                            # http://localhost:8787
ADMIN_TOKEN=<from .dev.vars> bash scripts/seed.sh
```

In mock mode, the message each send would have produced, including the OTP code, is printed to the console.

## Deploy to Cloudflare

```bash
npx wrangler login
npx wrangler d1 create wa-engine        # put the printed database_id into wrangler.toml
npm run db:migrate:remote
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put OTP_PEPPER
npx wrangler secret put WEBHOOK_PATH_SECRET
npx wrangler secret put GUPSHUP_API_KEY  # Gupshup dashboard → your app → API key
```

Edit `wrangler.toml` `[vars]` as follows:
- `GUPSHUP_SOURCE`: your number, digits only.
- `GUPSHUP_APP_NAME`: the Gupshup app name.
- `GUPSHUP_MODE`: set to `"v1"`.

Then:

```bash
npm run deploy
BASE=https://wa-engine.<you>.workers.dev ADMIN_TOKEN=... bash scripts/seed.sh
```

**In Gupshup**, set the app's callback URL to `https://wa-engine.<you>.workers.dev/webhooks/gupshup/<WEBHOOK_PATH_SECRET>`. Turn on message events (sent, delivered, read, failed) and inbound messages. Also subscribe to the coexistence webhooks, so messages you send from the WhatsApp Business app are logged.

## Add a tenant (each academy, plus the store)

```bash
curl -X POST $BASE/admin/tenants -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"id":"skillvard","name":"Skillvard","brand_name":"Skillvard","webhook_url":"https://lms.example.com/hooks/wa"}'
# → {"api_key":"wae_…","webhook_secret":"…"}   shown once: put them in that tenant's backend env
```

Other admin endpoints:
- `GET /admin/tenants`
- `PATCH /admin/tenants/:id`
- `POST /admin/tenants/:id/rotate-key`
- `PUT /admin/templates` and `GET /admin/templates`
- `PUT /admin/flows` and `GET /admin/flows`
- `GET /admin/stats`
- `POST /admin/run-jobs`
- `DELETE /admin/opt-outs/:phone`

## Gupshup and coexistence notes

- **v1 template endpoint:** `POST https://api.gupshup.io/wa/api/v1/template/msg` with an `apikey` header and form fields (`channel`, `source`, `src.name`, `destination`, `template`).
- **Authentication templates:** these need the code twice, once for the body and once for the copy-code button. The engine sends `params: [code, code]`.
- **Throughput:** coexistence numbers are capped at about 20 messages per second. The cron trigger sends at most 50 jobs per minute, one after another, so it stays well under the cap. Raise `BATCH` in `flows.ts` if you need more.
- **Disconnection:** a coexistence number disconnects if the WhatsApp Business app sits unused for about 30 days, or if the number is re-registered. Open the app on the phone regularly.
- **Verified against live Gupshup:** nothing yet. Everything was tested locally in mock mode. Send yourself a real OTP after deploying, before you switch tenants over.
