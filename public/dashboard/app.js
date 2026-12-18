'use strict';
/* WhatsApp Engine admin — talks to /admin/* with the admin token (sessionStorage). Styled per ClapsLearn ERP design system. */

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (n) => `<svg class="i" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const DASH = '<span class="dash" aria-label="Not set">—</span>';
const state = { token: sessionStorage.getItem('wa_admin') || '', tenants: [], templates: [], overview: null };

// ---------- api ----------
async function api(path, opts = {}) {
  const res = await fetch('/admin' + path, {
    method: opts.method || 'GET',
    headers: { Authorization: 'Bearer ' + state.token, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) { logout(); throw new Error('Session expired. Sign in again to continue.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || res.statusText);
  return data;
}
const qs = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v) p.set(k, v); const s = p.toString(); return s ? '?' + s : ''; };

// ---------- formatting ----------
const fmtN = (n) => (n == null ? '—' : Number(n).toLocaleString('en-IN'));
function ago(ms) {
  if (!ms) return '';
  const d = (Date.now() - ms) / 1000, f = d < 0, a = Math.abs(d);
  const s = a < 60 ? `${Math.round(a)} s` : a < 3600 ? `${Math.round(a / 60)} min` : a < 86400 ? `${Math.round(a / 3600)} h` : `${Math.round(a / 86400)} d`;
  return f ? `in ${s}` : `${s} ago`;
}
const fullDate = (ms) => new Date(ms).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short' });
const when = (ms) => (ms ? `<span title="${esc(fullDate(ms))}">${ago(ms)}</span><div class="meta">${esc(fullDate(ms))}</div>` : DASH);
const STATUS = {
  delivered: ['ok', 'Delivered'], read: ['ok', 'Read'], sent: ['info', 'Sent'], submitted: ['info', 'Submitted'], received: ['info', 'Received'],
  failed: ['bad', 'Failed'], pending: ['warn', 'Scheduled'], processing: ['warn', 'Sending'], cancelled: ['', 'Cancelled'], skipped: ['', 'Skipped'], queued: ['warn', 'Queued'],
};
const tag = (s) => { const [c, l] = STATUS[s] ?? ['', s]; return `<span class="tag ${c}">${esc(l)}</span>`; };

// ---------- ui helpers ----------
function toast(msg, bad = false) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.className = 'toast'), bad ? 5000 : 2600);
}
const tenantOptions = (sel, withAll = true, allLabel = 'All tenants') =>
  (withAll ? `<option value="">${esc(allLabel)}</option>` : '') +
  state.tenants.map((t) => `<option value="${esc(t.id)}" ${t.id === sel ? 'selected' : ''}>${esc(t.name)} · ${esc(t.id)}</option>`).join('');
const opts = (sel, list) => list.map(([v, l]) => `<option value="${esc(v)}" ${v === (sel ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');

/** Table with column labels; rows collapse into labelled records on phones. empty = [title, hint]. */
function table(heads, rows, empty = ['Nothing here yet', '']) {
  const ths = heads.map((h) => (typeof h === 'string' ? { l: h } : h));
  const body = rows.length ? rows.join('') :
    `<tr><td colspan="${ths.length}" class="empty"><b>${esc(empty[0])}</b>${esc(empty[1] ?? '')}</td></tr>`;
  const html = `<div class="panel table-wrap"><table><thead><tr>${ths.map((h) => `<th scope="col" class="${h.num ? 'num' : ''}">${esc(h.l)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
  queueMicrotask(labelCells);
  return html;
}
function labelCells() {
  document.querySelectorAll('.table-wrap table').forEach((t) => {
    const labels = [...t.querySelectorAll('thead th')].map((th) => th.textContent);
    t.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => td.dataset.label ??= labels[i] ?? ''));
  });
}
const count = (n, noun) => `<p class="meta result-count">${fmtN(n)} ${noun}${n === 1 ? '' : 's'}${n >= 200 ? ' (latest shown)' : ''}</p>`;
const copyBtn = (text) => `<button type="button" class="btn small secondary" data-copy="${esc(text)}">Copy</button>`;
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]'); if (!b) return;
  navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Copied to clipboard'));
});

/** Dialog. onSubmit(formData, form) → false keeps it open, a function runs after close. Focus returns to the opener. */
function modal(title, body, onSubmit, submitLabel = 'Save', { danger = false } = {}) {
  const dlg = $('#modal'), form = $('#modalForm'), opener = document.activeElement;
  form.innerHTML = `<h2 class="panel-title" id="mTitle">${esc(title)}</h2>${body}<p class="err" id="mErr" role="alert"></p>
    <div class="modal-foot"><button type="button" class="btn" id="mCancel">${onSubmit ? 'Cancel' : 'Close'}</button>${
      onSubmit ? `<button class="btn ${danger ? 'danger' : 'primary'}" id="mOk">${esc(submitLabel)}</button>` : ''}</div>`;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const ok = $('#mOk'); if (!ok) return dlg.close();
    if (ok.disabled) return; // block repeat submissions
    ok.style.minWidth = ok.offsetWidth + 'px'; ok.disabled = true; ok.textContent = 'Saving…'; $('#mErr').textContent = '';
    try {
      const r = await onSubmit(new FormData(form), form);
      if (r !== false) { dlg.close(); if (typeof r === 'function') r(); }
    } catch (err) { $('#mErr').textContent = err.message; }
    finally { ok.disabled = false; ok.textContent = submitLabel; }
  };
  $('#mCancel').onclick = () => dlg.close();
  dlg.onclose = () => opener?.focus?.();
  dlg.showModal();
  (danger ? $('#mCancel') : form.querySelector('input:not([readonly]):not([type=hidden]), select, textarea, #mOk, #mCancel'))?.focus();
  return form;
}
/** Destructive confirmation: names the item, explains the effect, focuses the safe action. */
const confirmAction = (title, effect, label, run) =>
  modal(title, `<p style="margin:0">${effect}</p>`, async () => { await run(); }, label, { danger: true });

// ---------- auth ----------
function logout() { sessionStorage.removeItem('wa_admin'); state.token = ''; showLogin(); }
function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); $('#tokenInput').focus(); }
$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  const btn = e.submitter; if (btn) btn.disabled = true;
  state.token = $('#tokenInput').value.trim();
  try { await api('/overview'); sessionStorage.setItem('wa_admin', state.token); $('#loginErr').textContent = ''; start(); }
  catch { $('#loginErr').textContent = 'That token was not accepted. Check the ADMIN_TOKEN secret on the Worker.'; state.token = ''; }
  finally { if (btn) btn.disabled = false; }
};
$('#logout').onclick = logout;
const setNav = (open) => $('#app').classList.toggle('nav-open', open);
$('#menuBtn').onclick = () => setNav(true);
$('#scrim').onclick = () => setNav(false);
$('#nav').addEventListener('click', (e) => e.target.closest('a') && setNav(false));
document.addEventListener('keydown', (e) => e.key === 'Escape' && setNav(false));

async function start() {
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  await loadRefs();
  route();
}
async function loadRefs() {
  const [t, tp, o] = await Promise.all([api('/tenants'), api('/templates'), api('/overview')]);
  state.tenants = t.tenants; state.templates = tp.templates; state.overview = o;
  const live = o.mode !== 'mock' && o.has_key;
  $('#modeBadge').className = 'tag ' + (live ? 'ok' : o.mode === 'mock' ? 'warn' : 'bad');
  $('#modeBadge').textContent = live ? `Live · ${o.mode}` : o.mode === 'mock' ? 'Mock mode · not sending' : 'Not connected · no API key';
}

// ---------- router ----------
const views = { overview, tenants, templates, flows, messages, jobs, events, optouts, test };
const titles = { overview: 'Overview', tenants: 'Tenants', templates: 'Templates', flows: 'Follow-up flows', messages: 'Messages', jobs: 'Scheduled follow-ups', events: 'Events', optouts: 'Opt-outs', test: 'Test console' };
window.addEventListener('hashchange', route);
async function route() {
  if (!state.token) return showLogin();
  const [name, query] = (location.hash.slice(1) || 'overview').split('?');
  const v = views[name] ? name : 'overview';
  document.querySelectorAll('#nav a').forEach((a) => (a.getAttribute('href') === '#' + v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  $('#title').textContent = titles[v]; document.title = `${titles[v]} · WhatsApp Engine`; $('#actions').innerHTML = '';
  $('#view').innerHTML = `<div class="panel pad stack" aria-label="Loading ${esc(titles[v].toLowerCase())}">${'<div class="skeleton"></div>'.repeat(3)}</div>`;
  try { await views[v](Object.fromEntries(new URLSearchParams(query || ''))); }
  catch (e) { $('#view').innerHTML = `<div class="banner bad" role="alert">${icon('alert')}<div><b>Couldn't load this page.</b> ${esc(e.message)} <button class="btn small" onclick="route()">Retry</button></div></div>`; }
}
const setActions = (html) => ($('#actions').innerHTML = html);

// ---------- Overview ----------
async function overview() {
  const o = await api('/overview'); state.overview = o;
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');
  const hook = `${location.origin}/webhooks/gupshup/<WEBHOOK_PATH_SECRET>`;
  const byT = {};
  for (const r of o.byTenant) (byT[r.tenant_id] ??= {})[r.kind] = r.n;
  setActions(`<button class="btn secondary" id="runJobs">${icon('clock')}Send due follow-ups</button>`);
  $('#runJobs').onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { const r = await api('/run-jobs', { method: 'POST' }); toast(`${r.sent} sent · ${r.failed} failed of ${r.due} due`); overview(); }
    finally { b.disabled = false; }
  };
  const live = o.mode !== 'mock' && o.has_key;
  const metric = (label, value, hint, ic = '') =>
    `<div class="panel metric"><div class="head label">${ic ? icon(ic) : ''}${esc(label)}</div><div class="v">${esc(value)}</div><div class="meta">${esc(hint)}</div></div>`;
  $('#view').innerHTML = `
    ${o.mode === 'mock' ? `<div class="banner warn" role="status">${icon('alert')}<div><b>Mock mode.</b> Messages are logged but not sent. Set <code>GUPSHUP_MODE = "v1"</code> in wrangler.toml and add the <code>GUPSHUP_API_KEY</code> secret to go live.</div></div>`
      : !o.has_key ? `<div class="banner bad" role="alert">${icon('alert')}<div><b>Not connected to Gupshup.</b> Every send fails until you add the <code>${o.mode === 'partner' ? 'GUPSHUP_APP_TOKEN' : 'GUPSHUP_API_KEY'}</code> secret in Cloudflare (Workers → wa-engine → Settings → Variables and Secrets).</div></div>` : ''}
    ${o.secrets_ok ? '' : `<div class="banner bad" role="alert">${icon('alert')}<div><b>Secrets missing.</b> Add <code>OTP_PEPPER</code> and <code>WEBHOOK_PATH_SECRET</code> in Cloudflare. OTPs and the Gupshup webhook don't work without them.</div></div>`}
    <div class="summary">
      <div class="panel identity pad stack">
        <div class="between"><div><div class="label">Sending number</div><div class="page-title mono" style="font-size:24px">${o.source ? '+' + esc(o.source) : '—'}</div></div>
          <span class="tag ${live ? 'ok' : o.mode === 'mock' ? 'warn' : 'bad'}">${live ? 'Live' : o.mode === 'mock' ? 'Mock mode' : 'No API key'}</span></div>
        <div class="kv">
          <div><div class="label">Gupshup app</div><b>${esc(o.app_name) || '—'}</b></div>
          <div><div class="label">API mode</div><b>${esc(o.mode)}</b></div>
          <div><div class="label">Active tenants</div><b>${fmtN(o.tenants)}</b></div>
        </div>
        <div><div class="label" style="margin-bottom:6px">Gupshup callback URL</div><div class="secret"><code>${esc(hook)}</code>${copyBtn(hook)}</div></div>
      </div>
      <div class="metrics">
        ${metric('Messages sent', fmtN(o.sent24), 'Last 24 hours', 'arrow')}
        ${metric('Delivered', pct(o.delivered24, o.sent24), `${fmtN(o.delivered24)} delivered · ${fmtN(o.read24)} read`, 'check')}
        ${metric('OTPs verified', pct(o.otpOk24, o.otps24), `${fmtN(o.otpOk24)} of ${fmtN(o.otps24)} codes`, 'lock')}
        ${o.failed24
          ? `<div class="panel metric" style="background:var(--rose);border-color:transparent"><div class="head label" style="color:var(--danger)">${icon('alert')}Failed</div><div class="v" style="color:var(--danger)">${fmtN(o.failed24)}</div><div class="meta"><a href="#messages?status=failed" style="color:var(--danger)">Review failed messages</a></div></div>`
          : metric('Failed', '0', 'Last 24 hours', 'alert')}
      </div>
    </div>

    <div class="summary" style="margin-top:var(--gutter)">
      <div class="panel dark pad stack">
        <div class="label">Next follow-up</div>
        ${o.next ? `<div class="panel-title">${esc(o.next.template_name)}</div>
          <div class="meta">${esc(o.next.tenant_id)} · +${esc(o.next.phone)}${o.next.flow_name ? ' · ' + esc(o.next.flow_name) : ''}</div>
          <div style="font-size:19px;font-weight:650">${esc(ago(o.next.run_at))} <span class="meta">${esc(fullDate(o.next.run_at))}</span></div>`
          : '<div class="panel-title">Nothing scheduled</div><div class="meta">Follow-ups appear here when your apps send events.</div>'}
        <div><a class="btn small" href="#jobs" style="background:#fff;border-color:#fff">View ${fmtN(o.pending)} scheduled</a></div>
      </div>
      <div class="metrics">
        ${metric('OTPs sent', fmtN(o.otps24), 'Last 24 hours', 'lock')}
        ${metric('Replies', fmtN(o.inbound24), 'Received in 24 hours', 'note')}
        ${metric('Scheduled', fmtN(o.pending), 'Follow-ups waiting', 'clock')}
        ${metric('Opted out', fmtN(o.optOuts), 'Numbers blocked', 'lock')}
      </div>
    </div>

    <div class="section"><h2>Last 24 hours by tenant</h2>
    ${table(['Tenant', { l: 'OTP', num: 1 }, { l: 'Template', num: 1 }, { l: 'Text', num: 1 }, { l: 'Replies', num: 1 }], Object.entries(byT).map(([t, k]) =>
      `<tr><td><a href="#messages?tenant=${encodeURIComponent(t)}">${esc(t)}</a></td><td class="num">${fmtN(k.otp ?? 0)}</td><td class="num">${fmtN(k.template ?? 0)}</td><td class="num">${fmtN(k.text ?? 0)}</td><td class="num">${fmtN(k.inbound ?? 0)}</td></tr>`),
      ['No messages in the last 24 hours', ' Send a test from the Test console to check the connection.'])}</div>`;
}

// ---------- Tenants ----------
async function tenants() {
  const { tenants } = await api('/tenants'); state.tenants = tenants;
  setActions(`<button class="btn primary" id="newTenant">${icon('plus')}New tenant</button>`);
  $('#newTenant').onclick = () => tenantForm();
  $('#view').innerHTML = count(tenants.length, 'tenant') + table(['Tenant', 'Brand in messages', 'Webhook', { l: 'OTPs per hour', num: 1 }, 'Status', 'Created', ''], tenants.map((t) => `
    <tr><td><b>${esc(t.name)}</b><div class="meta mono">${esc(t.id)}</div></td><td>${esc(t.brand_name)}</td>
    <td class="trunc">${t.webhook_url ? esc(t.webhook_url) : DASH}</td><td class="num">${fmtN(t.otp_hourly_cap)}</td>
    <td>${t.active ? '<span class="tag ok">Active</span>' : '<span class="tag">Disabled</span>'}</td><td>${when(t.created_at)}</td>
    <td class="actions"><button class="btn small quiet" data-edit="${esc(t.id)}">Edit</button><button class="btn small quiet" data-rotate="${esc(t.id)}">New API key</button></td></tr>`),
    ['No tenants yet', ' Create one for each academy and one for the store.']);
  $('#view').onclick = (e) => {
    const ed = e.target.closest('[data-edit]'), ro = e.target.closest('[data-rotate]');
    if (ed) tenantForm(tenants.find((t) => t.id === ed.dataset.edit));
    if (ro) confirmAction(`Replace the API key for ${ro.dataset.rotate}?`,
      'The current key stops working immediately. That tenant\'s LMS or store will fail to send until you put the new key in its environment.',
      'Replace key', async () => {
        const r = await api(`/tenants/${encodeURIComponent(ro.dataset.rotate)}/rotate-key`, { method: 'POST' });
        setTimeout(() => showSecrets('New API key', { 'API key': r.api_key }));
      });
  };
}
function tenantForm(t) {
  modal(t ? `Edit ${t.name}` : 'New tenant', `
    <div class="form-section">
      <div class="row">
        <label>Tenant ID <span class="hint">${t ? 'Cannot be changed.' : 'Lowercase letters, numbers and dashes, e.g. skillvard.'}</span><input name="id" value="${esc(t?.id)}" ${t ? 'readonly' : 'required pattern="[a-z0-9][a-z0-9_-]{1,40}"'}></label>
        <label>Name<input name="name" required value="${esc(t?.name)}"></label>
      </div>
      <label>Brand name in messages <span class="hint">Fills {{tenant.brand_name}}. Defaults to the name.</span><input name="brand_name" value="${esc(t?.brand_name)}"></label>
    </div>
    <div class="form-section">
      <label>Webhook URL <span class="hint">Optional. Receives delivery status and replies, signed with the webhook secret.</span><input name="webhook_url" type="url" value="${esc(t?.webhook_url)}" placeholder="https://lms.example.com/hooks/wa"></label>
      <div class="row">
        <label>OTPs per hour <span class="hint">Cap for the whole tenant.</span><input name="otp_hourly_cap" type="number" min="1" value="${esc(t?.otp_hourly_cap ?? 500)}"></label>
        ${t ? `<label class="check" style="align-self:end;min-height:42px"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}> Active</label>` : ''}
      </div>
    </div>`,
  async (fd) => {
    const body = { name: fd.get('name'), brand_name: fd.get('brand_name') || fd.get('name'), webhook_url: fd.get('webhook_url') || null, otp_hourly_cap: Number(fd.get('otp_hourly_cap')) };
    if (t) {
      await api(`/tenants/${encodeURIComponent(t.id)}`, { method: 'PATCH', body: { ...body, active: fd.get('active') ? 1 : 0 } });
      toast('Tenant saved'); route();
    } else {
      const r = await api('/tenants', { method: 'POST', body: { id: fd.get('id'), ...body } });
      await loadRefs(); route();
      return () => showSecrets(`${body.name} created`, { 'API key': r.api_key, ...(r.webhook_secret ? { 'Webhook secret': r.webhook_secret } : {}) });
    }
  }, t ? 'Save tenant' : 'Create tenant');
}
function showSecrets(title, secrets) {
  modal(title, `<div class="banner warn" style="margin:0">${icon('lock')}<div>Copy these now. They are shown only once. Store them in that tenant's backend environment, for example <code>WA_ENGINE_KEY</code>.</div></div>
    ${Object.entries(secrets).map(([k, v]) => `<div><div class="label" style="margin-bottom:6px">${esc(k)}</div><div class="secret"><code>${esc(v)}</code>${copyBtn(v)}</div></div>`).join('')}`);
}

// ---------- Templates ----------
async function templates() {
  const { templates } = await api('/templates'); state.templates = templates;
  setActions(`<button class="btn primary" id="newTpl">${icon('plus')}Add template</button>`);
  $('#newTpl').onclick = () => templateForm();
  const missing = templates.filter((t) => t.gupshup_template_id.startsWith('REPLACE')).length;
  const tName = (id) => (id ? state.tenants.find((t) => t.id === id)?.name ?? id : 'All tenants');
  const catTag = (c) => `<span class="tag ${c === 'MARKETING' ? 'warn' : c === 'AUTHENTICATION' ? 'accent' : 'info'}">${esc(c[0] + c.slice(1).toLowerCase())}</span>`;
  $('#view').innerHTML = `${missing ? `<div class="banner warn">${icon('alert')}<div><b>${missing} template${missing === 1 ? '' : 's'} not linked.</b> Paste the Gupshup template ID once Meta approves each one. Sends that use them fail until then.</div></div>` : ''}
    <p class="muted" style="margin-top:0">Each name used by the API and flows points to an approved Gupshup template. A tenant's own template overrides the global one with the same name.</p>` +
    count(templates.length, 'template') +
    table(['Name', 'Applies to', 'Category', 'Gupshup template ID', 'Body params', ''], templates.map((t, i) => `
    <tr><td><b class="mono">${esc(t.name)}</b>${t.description ? `<div class="meta">${esc(t.description)}</div>` : ''}</td><td>${esc(tName(t.tenant_id))}</td>
    <td>${catTag(t.category)}</td>
    <td class="mono trunc">${t.gupshup_template_id.startsWith('REPLACE') ? '<span class="tag bad">Not linked</span>' : esc(t.gupshup_template_id)}</td>
    <td class="mono trunc">${esc(JSON.parse(t.params || '[]').join(', ')) || DASH}</td>
    <td class="actions"><button class="btn small quiet" data-i="${i}">Edit</button><button class="btn small danger-quiet" data-del="${i}">Delete</button></td></tr>`),
    ['No templates yet', ' Add the templates you created in Gupshup.']);
  $('#view').onclick = (e) => {
    const ed = e.target.closest('[data-i]'), del = e.target.closest('[data-del]');
    if (ed) templateForm(templates[ed.dataset.i]);
    if (del) {
      const t = templates[del.dataset.del];
      confirmAction(`Delete template ${t.name}?`, `${t.tenant_id ? `This removes the ${esc(t.tenant_id)} version.` : 'This removes the global version.'} Flows and API calls that use <b>${esc(t.name)}</b> will fail until it is added again.`,
        'Delete template', async () => {
          await api(`/templates/${encodeURIComponent(t.tenant_id || '_global')}/${encodeURIComponent(t.name)}`, { method: 'DELETE' });
          toast('Template deleted'); await loadRefs(); route();
        });
    }
  };
}
function templateForm(t) {
  const lines = (j) => (j ? JSON.parse(j).join('\n') : '');
  modal(t ? `Edit ${t.name}` : 'Add template', `
    <div class="form-section">
      <div class="row">
        <label>Name <span class="hint">Used by the API and flows.</span><input name="name" required pattern="[a-z0-9_]{1,64}" value="${esc(t?.name)}" ${t ? 'readonly' : ''} placeholder="order_shipped"></label>
        <label>Applies to<select name="tenant_id" ${t ? 'disabled' : ''}>${tenantOptions(t?.tenant_id ?? '', true, 'All tenants (global)')}</select></label>
      </div>
      <div class="row">
        <label>Gupshup template ID <span class="hint">From Gupshup → Templates.</span><input name="gupshup_template_id" required value="${esc(t?.gupshup_template_id?.startsWith('REPLACE') ? '' : t?.gupshup_template_id)}"></label>
        <label>Category<select name="category">${['UTILITY', 'MARKETING', 'AUTHENTICATION'].map((c) => `<option value="${c}" ${t?.category === c ? 'selected' : ''}>${c[0] + c.slice(1).toLowerCase()}</option>`).join('')}</select></label>
        <label>Language<input name="language" value="${esc(t?.language ?? 'en')}"></label>
      </div>
    </div>
    <div class="form-section">
      <label>Body params, in order <span class="hint">One per line, filling {{1}}, {{2}}… Use {{name}}, {{order_id}}, {{tenant.brand_name}} or any field your app sends.</span>
        <textarea name="params" placeholder="{{name}}&#10;{{order_id}}">${esc(lines(t?.params))}</textarea></label>
      <label>Button URL params <span class="hint">Optional. One per line.</span><textarea name="button_params" style="min-height:52px">${esc(lines(t?.button_params))}</textarea></label>
      <div class="row">
        <label>Header media<select name="media_type"><option value="">None</option>${['image', 'video', 'document'].map((m) => `<option value="${m}" ${t?.media_type === m ? 'selected' : ''}>${m[0].toUpperCase() + m.slice(1)}</option>`).join('')}</select></label>
        <label>Media URL <span class="hint">Optional</span><input name="media_url" value="${esc(t?.media_url)}" placeholder="https://…"></label>
      </div>
      <label>Description <span class="hint">Optional</span><input name="description" value="${esc(t?.description)}"></label>
    </div>`,
  async (fd) => {
    const arr = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);
    const bp = arr(fd.get('button_params'));
    await api('/templates', { method: 'PUT', body: {
      tenant_id: t ? t.tenant_id : fd.get('tenant_id'), name: t ? t.name : fd.get('name'),
      gupshup_template_id: fd.get('gupshup_template_id').trim(), category: fd.get('category'), language: fd.get('language'),
      params: arr(fd.get('params')), button_params: bp.length ? bp : null,
      media_type: fd.get('media_type') || null, media_url: fd.get('media_url') || null, description: fd.get('description') || null,
    } });
    toast('Template saved'); await loadRefs(); route();
  }, 'Save template');
}

// ---------- Flows ----------
const fmtDelay = (m) => (m === 0 ? 'Immediately' : m % 1440 === 0 ? `After ${m / 1440} d` : m % 60 === 0 ? `After ${m / 60} h` : `After ${m} min`);
async function flows() {
  const { flows } = await api('/flows');
  setActions(`<button class="btn primary" id="newFlow">${icon('plus')}New flow</button>`);
  $('#newFlow').onclick = () => flowForm();
  $('#view').innerHTML = `<p class="muted" style="margin-top:0">When your LMS or store posts an event to <code>/v1/events</code>, matching flows schedule messages. Events listed under “Stops on” cancel anything still waiting.</p>` +
    count(flows.length, 'flow') +
    table(['Flow', 'Applies to', 'Starts on', 'Steps', 'Stops on', 'Status', ''], flows.map((f, i) => {
      const steps = JSON.parse(f.steps), cancel = JSON.parse(f.cancel_on);
      return `<tr><td><b class="mono">${esc(f.name)}</b></td><td>${esc(f.tenant_id || 'All tenants')}</td><td><span class="tag accent">${esc(f.trigger_event)}</span></td>
      <td><div class="flow-steps">${steps.map((s) => `<div><span class="meta">${fmtDelay(s.delay_minutes)}</span><span class="mono">${esc(s.template)}</span></div>`).join('')}</div></td>
      <td><div class="tags">${cancel.map((c) => `<span class="tag">${esc(c)}</span>`).join('')}${f.stop_on_reply ? '<span class="tag">User reply</span>' : ''}${!cancel.length && !f.stop_on_reply ? DASH : ''}</div></td>
      <td>${f.active ? '<span class="tag ok">On</span>' : '<span class="tag">Off</span>'}</td>
      <td class="actions"><button class="btn small quiet" data-i="${i}">Edit</button><button class="btn small danger-quiet" data-del="${i}">Delete</button></td></tr>`;
    }), ['No flows yet', ' Create one to send timed follow-ups after an event.']);
  $('#view').onclick = (e) => {
    const ed = e.target.closest('[data-i]'), del = e.target.closest('[data-del]');
    if (ed) flowForm(flows[ed.dataset.i]);
    if (del) {
      const f = flows[del.dataset.del];
      confirmAction(`Delete flow ${f.name}?`, `New <b>${esc(f.trigger_event)}</b> events will no longer start it. Messages already scheduled stay in the queue; cancel them under Scheduled if needed.`,
        'Delete flow', async () => {
          await api(`/flows/${encodeURIComponent(f.tenant_id || '_global')}/${encodeURIComponent(f.name)}`, { method: 'DELETE' });
          toast('Flow deleted'); route();
        });
    }
  };
}
function flowForm(f) {
  const names = [...new Set(state.templates.map((t) => t.name))];
  const stepRow = (s = { delay_minutes: 0, template: '' }) => {
    const m = s.delay_minutes, [val, unit] = m && m % 1440 === 0 ? [m / 1440, 1440] : m && m % 60 === 0 ? [m / 60, 60] : [m, 1];
    return `<div class="step"><span class="n"></span><input type="number" min="0" class="sv" value="${val}" aria-label="Wait">
      <select class="su" aria-label="Unit">${[[1, 'minutes'], [60, 'hours'], [1440, 'days']].map(([u, l]) => `<option value="${u}" ${u === unit ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select class="st" aria-label="Template">${names.map((n) => `<option ${n === s.template ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
      <button type="button" class="btn icon quiet rm" aria-label="Remove step" title="Remove step">${icon('close')}</button></div>`;
  };
  const steps = f ? JSON.parse(f.steps) : [{ delay_minutes: 0, template: names[0] }];
  const form = modal(f ? `Edit ${f.name}` : 'New flow', `
    <div class="form-section">
      <div class="row">
        <label>Flow name<input name="name" required pattern="[a-z0-9_]{1,64}" value="${esc(f?.name)}" ${f ? 'readonly' : ''} placeholder="cart_recovery"></label>
        <label>Applies to<select name="tenant_id" ${f ? 'disabled' : ''}>${tenantOptions(f?.tenant_id ?? '', true, 'All tenants (global)')}</select></label>
      </div>
      <label>Starts when this event arrives<input name="trigger_event" required value="${esc(f?.trigger_event)}" placeholder="cart_abandoned"></label>
    </div>
    <div class="form-section">
      <div><div style="font-size:13px;font-weight:650">Steps</div><div class="hint">Each wait counts from the event, then the template is sent.</div></div>
      <div class="steps" id="steps">${steps.map(stepRow).join('')}</div>
      <div><button type="button" class="btn small secondary" id="addStep">${icon('plus')}Add step</button></div>
    </div>
    <div class="form-section">
      <label>Stop waiting steps when any of these events arrive <span class="hint">Comma separated. Optional.</span><input name="cancel_on" value="${esc(f ? JSON.parse(f.cancel_on).join(', ') : '')}" placeholder="order_placed, payment_received"></label>
      <label class="check"><input type="checkbox" name="stop_on_reply" ${f?.stop_on_reply ? 'checked' : ''}> Stop when the user replies on WhatsApp</label>
      <label class="check"><input type="checkbox" name="active" ${!f || f.active ? 'checked' : ''}> Active</label>
    </div>`,
  async (fd) => {
    const st = [...$('#steps').children].map((r) => ({ delay_minutes: Number($('.sv', r).value) * Number($('.su', r).value), template: $('.st', r).value }));
    if (!st.length) throw new Error('Add at least one step.');
    if (st.some((s) => !s.template)) throw new Error('Every step needs a template. Add templates first.');
    await api('/flows', { method: 'PUT', body: {
      tenant_id: f ? f.tenant_id : fd.get('tenant_id'), name: f ? f.name : fd.get('name'), trigger_event: fd.get('trigger_event').trim(),
      steps: st, cancel_on: String(fd.get('cancel_on')).split(',').map((s) => s.trim()).filter(Boolean),
      stop_on_reply: !!fd.get('stop_on_reply'), active: !!fd.get('active'),
    } });
    toast('Flow saved'); route();
  }, 'Save flow');
  const renum = () => [...$('#steps', form).children].forEach((r, i) => ($('.n', r).textContent = i + 1));
  renum();
  $('#addStep', form).onclick = () => { $('#steps', form).insertAdjacentHTML('beforeend', stepRow({ delay_minutes: 60, template: names[0] })); renum(); $('#steps', form).lastElementChild.querySelector('.sv').focus(); };
  $('#steps', form).onclick = (e) => { if (e.target.closest('.rm')) { e.target.closest('.step').remove(); renum(); } };
}

// ---------- Messages ----------
async function messages(q) {
  const { messages } = await api('/messages' + qs({ ...q, limit: 200 }));
  $('#view').innerHTML = filterBar(q, [
    ['tenant', 'select', tenantOptions(q.tenant)],
    ['direction', 'select', opts(q.direction, [['', 'Incoming and outgoing'], ['out', 'Outgoing'], ['in', 'Incoming']])],
    ['kind', 'select', opts(q.kind, [['', 'All kinds'], ['otp', 'OTP'], ['template', 'Template'], ['text', 'Text'], ['inbound', 'Reply'], ['echo', 'Sent from phone']])],
    ['status', 'select', opts(q.status, [['', 'Any status'], ...['submitted', 'sent', 'delivered', 'read', 'failed', 'received'].map((s) => [s, STATUS[s][1]])])],
    ['phone', 'input', 'Phone with country code'],
  ]) + count(messages.length, 'message') + table(['Time', 'Tenant', 'Phone', 'Direction', 'Message', 'Status'], messages.map((m) => {
    let body = '';
    if (m.kind === 'otp') body = '<span class="meta">Code hidden</span>';
    else if (m.direction === 'in' || m.kind === 'text' || m.kind === 'echo') body = esc(m.body);
    else { try { body = esc(JSON.parse(m.body).params.join(' · ')); } catch { body = ''; } }
    return `<tr><td>${when(m.created_at)}</td><td>${m.tenant_id ? esc(m.tenant_id) : DASH}</td><td class="mono"><a href="#messages?phone=${esc(m.phone)}">+${esc(m.phone)}</a></td>
      <td>${m.direction === 'in' ? '<span class="tag accent">In</span>' : '<span class="tag">Out</span>'}</td>
      <td><b class="mono">${esc(m.template_name ?? { inbound: 'reply', echo: 'from phone' }[m.kind] ?? m.kind)}</b><div class="meta trunc" title="${esc(body.replace(/<[^>]+>/g, ''))}">${body || ''}</div></td>
      <td>${tag(m.status)}${m.error ? `<div class="err" style="font-size:12px">${esc(m.error)}</div>` : ''}</td></tr>`;
  }), Object.keys(q).length ? ['No messages match these filters', ' Clear filters or widen the search.'] : ['No messages yet', ' Messages appear here once your apps start sending.']);
  bindFilters('messages', q);
}
function filterBar(q, fields) {
  setActions(`<button class="btn" id="refresh">Refresh</button>`);
  $('#refresh').onclick = route;
  const active = Object.keys(q).filter((k) => q[k] && !['all', '_default'].includes(k) && !(q._default && k === 'status')).length;
  return `<form class="filters" id="filters" role="search">${fields.map(([n, type, x]) => type === 'select'
    ? `<select name="${n}" aria-label="${esc(n)}">${x}</select>` : `<input name="${n}" placeholder="${esc(x)}" aria-label="${esc(x)}" value="${esc(q[n])}">`).join('')}
    <button class="btn secondary">${icon('filter')}Apply</button>${active ? '<button type="button" class="btn quiet" id="clearF">Clear all</button>' : ''}</form>`;
}
function bindFilters(view, q) {
  const f = $('#filters');
  const go = () => { const p = Object.fromEntries([...new FormData(f)].filter(([, v]) => v)); if (q.all) p.all = '1'; location.hash = view + qs(p); };
  f.onsubmit = (e) => { e.preventDefault(); go(); };
  f.querySelectorAll('select').forEach((s) => (s.onchange = go));
  const c = $('#clearF'); if (c) c.onclick = () => (location.hash = view + (view === 'jobs' ? '?all=1' : ''));
}

// ---------- Scheduled jobs ----------
async function jobs(q) {
  if (!q.status && !q.all) { q.status = 'pending'; q._default = 1; }
  const { jobs } = await api('/jobs' + qs({ ...q, all: undefined, _default: undefined, limit: 300 }));
  $('#view').innerHTML = filterBar(q, [
    ['tenant', 'select', tenantOptions(q.tenant)],
    ['status', 'select', opts(q.status, [['', 'Any status'], ...['pending', 'sent', 'failed', 'cancelled', 'skipped'].map((s) => [s, STATUS[s][1]])])],
    ['phone', 'input', 'Phone with country code'],
  ]) + count(jobs.length, 'follow-up') + table(['Send time', 'Tenant', 'Phone', 'Flow', 'Template', 'Status', ''], jobs.map((j) => `
    <tr><td>${when(j.run_at)}</td><td>${esc(j.tenant_id)}</td><td class="mono">+${esc(j.phone)}</td>
    <td>${j.flow_name ? `${esc(j.flow_name)} <span class="meta">step ${j.step_index + 1}</span>` : '<span class="meta">One-off</span>'}${j.ref ? `<div class="meta mono">${esc(j.ref)}</div>` : ''}</td>
    <td class="mono">${esc(j.template_name)}</td>
    <td>${tag(j.status)}${j.attempts ? ` <span class="meta">${j.attempts} ${j.attempts === 1 ? 'retry' : 'retries'}</span>` : ''}${j.last_error ? `<div class="err" style="font-size:12px">${esc(j.last_error)}</div>` : ''}</td>
    <td class="actions">${j.status === 'pending' ? `<button class="btn small secondary" data-run="${j.id}">Send now</button><button class="btn small danger-quiet" data-cancel="${j.id}">Cancel</button>` : ''}</td></tr>`),
    q.status === 'pending' ? ['Nothing scheduled', ' Follow-ups appear here when your apps send events.'] : ['No follow-ups match these filters', ' Clear filters or widen the search.']);
  bindFilters('jobs', q);
  $('#view').onclick = async (e) => {
    const c = e.target.closest('[data-cancel]'), r = e.target.closest('[data-run]');
    if (c) { c.disabled = true; await api(`/jobs/${c.dataset.cancel}/cancel`, { method: 'POST' }); toast('Follow-up cancelled'); route(); }
    if (r) { r.disabled = true; r.textContent = 'Sending…'; await api(`/jobs/${r.dataset.run}/run-now`, { method: 'POST' }); toast('Follow-up sent'); route(); }
  };
}

// ---------- Events ----------
async function events(q) {
  const { events } = await api('/events' + qs({ ...q, limit: 200 }));
  $('#view').innerHTML = filterBar(q, [['tenant', 'select', tenantOptions(q.tenant)], ['name', 'input', 'Event name'], ['phone', 'input', 'Phone with country code']]) +
    count(events.length, 'event') +
    table(['Time', 'Tenant', 'Event', 'Phone', 'Reference', 'Data'], events.map((e) => `
      <tr><td>${when(e.created_at)}</td><td>${esc(e.tenant_id)}</td><td><span class="tag accent">${esc(e.name)}</span></td>
      <td class="mono"><a href="#jobs?all=1&phone=${esc(e.phone)}">+${esc(e.phone)}</a></td><td class="mono">${e.ref ? esc(e.ref) : DASH}</td><td class="mono trunc" title="${esc(e.data)}">${esc(e.data)}</td></tr>`),
    ['No events yet', ' Your LMS and store send them to POST /v1/events.']);
  bindFilters('events', q);
}

// ---------- Opt-outs ----------
async function optouts() {
  const { opt_outs } = await api('/opt-outs');
  setActions(`<button class="btn" id="addOpt">Block a number</button>`);
  $('#addOpt').onclick = () => modal('Block a number', `<p class="muted" style="margin:0">The number stops receiving follow-ups and marketing from every tenant. OTPs still work.</p>
    <label>Phone <span class="hint">With country code, e.g. +91 98765 43210.</span><input name="phone" required></label>`,
    async (fd) => { await api('/opt-outs', { method: 'POST', body: { phone: fd.get('phone') } }); toast('Number blocked'); route(); }, 'Block number');
  $('#view').innerHTML = `<p class="muted" style="margin-top:0">People who reply STOP are added automatically and removed if they reply START. Blocked numbers still receive OTPs they request.</p>` +
    count(opt_outs.length, 'number') +
    table(['Phone', 'Reason', 'Since', ''], opt_outs.map((o) => `<tr><td class="mono">+${esc(o.phone)}</td><td>${esc({ user_stop: 'Replied STOP', admin: 'Blocked by admin' }[o.reason] ?? o.reason)}</td><td>${when(o.created_at)}</td>
      <td class="actions"><button class="btn small quiet" data-rm="${esc(o.phone)}">Unblock</button></td></tr>`), ['No one has opted out', '']);
  $('#view').onclick = (e) => {
    const b = e.target.closest('[data-rm]'); if (!b) return;
    confirmAction(`Unblock +${b.dataset.rm}?`, 'This number will receive follow-ups and marketing again. Only do this if the person asked.',
      'Unblock', async () => { await api(`/opt-outs/${encodeURIComponent(b.dataset.rm)}`, { method: 'DELETE' }); toast('Number unblocked'); route(); });
  };
}

// ---------- Test console ----------
async function test() {
  const names = [...new Set(state.templates.map((t) => t.name))];
  const live = state.overview?.mode !== 'mock' && state.overview?.has_key;
  $('#view').innerHTML = `
    ${live ? `<div class="banner bad">${icon('alert')}<div><b>Live mode.</b> These send real WhatsApp messages. Use your own number.</div></div>`
      : state.overview?.mode === 'mock' ? `<div class="banner info">${icon('alert')}<div><b>Mock mode.</b> Nothing is sent. Check the result here and on the Messages page.</div></div>`
      : `<div class="banner bad">${icon('alert')}<div><b>Not connected.</b> Add the Gupshup API key secret first; tests will fail until then.</div></div>`}
    <div class="grid two">
    <form class="panel pad stack" id="testForm">
      <h2 class="panel-title">Run a test</h2>
      <div class="row">
        <label>Send as tenant<select name="tenant_id" required>${tenantOptions('', false)}</select></label>
        <label>To phone<input name="phone" required placeholder="+91 98765 43210"></label>
      </div>
      <label>Action<select name="action" id="act">
        <option value="otp">Send an OTP</option><option value="template">Send a template now</option><option value="event">Send an event (starts flows)</option></select></label>
      <label data-for="otp">OTP purpose <span class="hint">e.g. login, checkout</span><input name="purpose" value="login"></label>
      <label data-for="template">Template<select name="template">${names.map((n) => `<option>${esc(n)}</option>`).join('')}</select></label>
      <label data-for="event">Event name<input name="event" placeholder="cart_abandoned"></label>
      <label data-for="event">Reference <span class="hint">Optional order or cart ID.</span><input name="ref"></label>
      <label data-for="template event">Data (JSON) <span class="hint">Fills the template placeholders.</span><textarea name="data">{\n  "name": "Test User"\n}</textarea></label>
      <div><button class="btn primary" id="runBtn">Run test</button></div>
    </form>
    <div class="panel pad stack" style="align-content:start"><h2 class="panel-title">Result</h2><pre class="out" id="out" aria-live="polite">No test run yet.</pre></div></div>`;
  const sync = () => document.querySelectorAll('[data-for]').forEach((l) => l.classList.toggle('hidden', !l.dataset.for.split(' ').includes($('#act').value)));
  $('#act').onchange = sync; sync();
  $('#testForm').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target), body = Object.fromEntries(fd), btn = $('#runBtn');
    try { body.data = JSON.parse(body.data || '{}'); } catch { return toast('Data is not valid JSON', true); }
    if (!state.tenants.length) return toast('Create a tenant first', true);
    btn.style.minWidth = btn.offsetWidth + 'px'; btn.disabled = true; btn.textContent = 'Running…';
    try { $('#out').textContent = JSON.stringify(await api('/test', { method: 'POST', body }), null, 2); }
    catch (err) { $('#out').textContent = 'Error: ' + err.message; }
    finally { btn.disabled = false; btn.textContent = 'Run test'; }
  };
}

// ---------- boot ----------
window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || 'Something went wrong', true));
if (state.token) api('/overview').then(start).catch(showLogin); else showLogin();
