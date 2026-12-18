import { Hono } from 'hono';
import type { AppBindings, Env } from './env';
import { api } from './routes/api';
import { admin } from './routes/admin';
import { webhook } from './routes/webhook';
import { runDueJobs } from './services/flows';

const app = new Hono<AppBindings>();

app.get('/', (c) => c.json({ service: 'wa-engine', ok: true, mode: c.env.GUPSHUP_MODE }));
app.route('/v1', api);
app.route('/admin', admin);
app.route('/webhooks', webhook);
app.notFound((c) => c.json({ error: 'not_found' }, 404));

export default {
  fetch: app.fetch,
  // Cron trigger (every minute): sends due follow-ups and scheduled messages.
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runDueJobs(env).then((r) => r.due && console.log('jobs', JSON.stringify(r))));
  },
};
