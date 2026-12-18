'use strict';
/* WA Engine admin dashboard — talks to /admin/* with the admin token (kept in sessionStorage). */

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const state = { token: sessionStorage.getItem('wa_admin') || '', tenants: [], templates: [], overview: null };

// ---------- api ----------
async function api(path, opts = {}) {
  const res = await fetch('/admin' + path, {
    method: opts.method || 'GET',
    headers: { Authorization: 'Bearer ' + state.token, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) { logout(); throw new Error('Session expired, sign in again'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || res.statusText);
  return data;
}
const qs = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v) p.set(k, v); const s = p.toString(); return s ? '?' + s : ''; };

// ---------- ui helpers ----------
function toast(msg, bad = false) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.className = 'toast'), 2600);
}
function ago(ms) {
  if (!ms) return '';
  const d = (Date.now() - ms) / 1000, f = d < 0, a = Math.abs(d);
  const s = a < 60 ? `${Math.round(a)}s` : a < 3600 ? `${Math.round(a / 60)}m` : a < 86400 ? `${Math.round(a / 3600)}h` : `${Math.round(a / 86400)}d`;
  return f ? `in ${s}` : `${s} ago`;
}
const when = (ms) => (ms ? `<span title="${esc(new Date(ms).toLocaleString())}">${ago(ms)}</span>` : '');
function statusBadge(s) {
  const cls = { delivered: 'b-ok', read: 'b-ok', sent: 'b-info', submitted: 'b-info', received: 'b-info', failed: 'b-bad', pending: 'b-warn', processing: 'b-warn', cancelled: '', skipped: '' }[s] ?? '';
  return `<span class="badge ${cls}">${esc(s)}</span>`;
}
const tenantOptions = (sel, withAll = true, allLabel = 'All tenants') =>
  (withAll ? `<option value="">${esc(allLabel)}</option>` : '') +
  state.tenants.map((t) => `<option value="${esc(t.id)}" ${t.id === sel ? 'selected' : ''}>${esc(t.name)} (${esc(t.id)})</option>`).join('');
const table = (heads, rows, empty = 'Nothing here yet') =>
  `<div class="card table-wrap"><table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${
    rows.length ? rows.join('') : `<tr><td colspan="${heads.length}" class="empty">${empty}</td></tr>`}</tbody></table></div>`;
function copyBtn(text) { return `<button type="button" class="btn small" data-copy="${esc(text)}">Copy</button>`; }
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]'); if (!b) return;
  navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Copied'));
});

/** Open a modal. fields: html string; onSubmit(formData) -> truthy to close. */
function modal(title, body, onSubmit, submitLabel = 'Save') {
  const dlg = $('#modal'), form = $('#modalForm');
  form.innerHTML = `<h3>${esc(title)}</h3>${body}<p class="err" id="mErr"></p>
    <div class="modal-foot"><button type="button" class="btn" id="mCancel">${onSubmit ? 'Cancel' : 'Close'}</button>${
      onSubmit ? `<button class="btn primary" value="ok" id="mOk">${esc(submitLabel)}</button>` : ''}</div>`;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const ok = $('#mOk'); if (!ok) return dlg.close();
    ok.disabled = true;
    try {
      const r = await onSubmit(new FormData(form), form);
      if (r !== false) { dlg.close(); if (typeof r === 'function') r(); } // r: open a follow-up dialog after closing
    }
    catch (err) { $('#mErr').textContent = err.message; }
    finally { ok.disabled = false; }
  };
  $('#mCancel').onclick = () => dlg.close();
  dlg.showModal();
  return form;
}

// ---------- auth ----------
function logout() { sessionStorage.removeItem('wa_admin'); state.token = ''; showLogin(); }
function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); $('#tokenInput').focus(); }
$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  state.token = $('#tokenInput').value.trim();
  try { await api('/overview'); sessionStorage.setItem('wa_admin', state.token); start(); }
  catch { $('#loginErr').textContent = 'Wrong token, or ADMIN_TOKEN is not set on the Worker.'; state.token = ''; }
};
$('#logout').onclick = logout;

async function start() {
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  await loadRefs();
  route();
}
async function loadRefs() {
  const [t, tp, o] = await Promise.all([api('/tenants'), api('/templates'), api('/overview')]);
  state.tenants = t.tenants; state.templates = tp.templates; state.overview = o;
  const m = o.mode;
  $('#modeBadge').className = 'badge ' + (m === 'mock' ? 'b-warn' : 'b-ok');
  $('#modeBadge').textContent = m === 'mock' ? 'Mock mode: not sending' : `Live · ${m}`;
}

// ---------- router ----------
const views = { overview, tenants, templates, flows, messages, jobs, events, optouts, test };
const titles = { overview: 'Overview', tenants: 'Tenants', templates: 'Templates', flows: 'Follow-up flows', messages: 'Messages', jobs: 'Scheduled follow-ups', events: 'Events', optouts: 'Opt-outs', test: 'Test console' };
window.addEventListener('hashchange', route);
async function route() {
  if (!state.token) return showLogin();
  const [name, query] = (location.hash.slice(1) || 'overview').split('?');
  const v = views[name] ? name : 'overview';
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#' + v));
  $('#title').textContent = titles[v]; $('#actions').innerHTML = '';
  $('#view').innerHTML = '<p class="muted">Loading…</p>';
  try { await views[v](Object.fromEntries(new URLSearchParams(query || ''))); }
  catch (e) { $('#view').innerHTML = `<div class="card pad err">${esc(e.message)}</div>`; }
}
const setActions = (html) => ($('#actions').innerHTML = html);

// ---------- Overview ----------
async function overview() {
  const o = await api('/overview'); state.overview = o;
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '–');
  const hook = `${location.origin}/webhooks/gupshup/<WEBHOOK_PATH_SECRET>`;
  const byT = {};
  for (const r of o.byTenant) (byT[r.tenant_id] ??= {})[r.kind] = r.n;
  setActions(`<button class="btn" id="runJobs">Run due follow-ups now</button>`);
  $('#runJobs').onclick = async () => { const r = await api('/run-jobs', { method: 'POST' }); toast(`Due ${r.due}, sent ${r.sent}, failed ${r.failed}`); overview(); };
  $('#view').innerHTML = `
    ${o.mode === 'mock' ? `<div class="notice" style="margin-bottom:14px">Mock mode: messages are logged but <b>not sent</b>. Set <code>GUPSHUP_MODE = "v1"</code> in wrangler.toml and add the <code>GUPSHUP_API_KEY</code> secret to go live.</div>` : ''}
    <div class="grid stats">
      ${stat('Messages sent', o.sent24, 'last 24h')}
      ${stat('Delivered', pct(o.delivered24, o.sent24), `${o.delivered24} delivered · ${o.read24} read`)}
      ${stat('Failed', o.failed24, 'last 24h')}
      ${stat('OTPs sent', o.otps24, `${o.otpOk24} verified (${pct(o.otpOk24, o.otps24)})`)}
      ${stat('Replies received', o.inbound24, 'last 24h')}
      ${stat('Follow-ups queued', o.pending, 'pending')}
      ${stat('Active tenants', o.tenants, '')}
      ${stat('Opted out', o.optOuts, 'numbers')}
    </div>
    <h2>Last 24h by tenant</h2>
    ${table(['Tenant', 'OTP', 'Template', 'Text', 'Inbound'], Object.entries(byT).map(([t, k]) =>
      `<tr><td><a href="#messages?tenant=${encodeURIComponent(t)}">${esc(t)}</a></td><td>${k.otp ?? 0}</td><td>${k.template ?? 0}</td><td>${k.text ?? 0}</td><td>${k.inbound ?? 0}</td></tr>`), 'No traffic in the last 24 hours')}
    <h2>Connection</h2>
    <div class="card pad grid">
      <div class="row"><div><div class="muted">Mode</div><b>${esc(o.mode)}</b></div><div><div class="muted">Sender number</div><b class="mono">${esc(o.source)}</b></div><div><div class="muted">Gupshup app</div><b>${esc(o.app_name)}</b></div></div>
      <div><div class="muted">Gupshup callback URL</div><div class="secret"><code>${esc(hook)}</code></div></div>
    </div>`;
}
const stat = (k, v, s) => `<div class="card stat"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`;

// ---------- Tenants ----------
async function tenants() {
  const { tenants } = await api('/tenants'); state.tenants = tenants;
  setActions(`<button class="btn primary" id="newTenant">New tenant</button>`);
  $('#newTenant').onclick = () => tenantForm();
  $('#view').innerHTML = table(['Tenant', 'Brand in messages', 'Webhook', 'OTP cap / h', 'Status', 'Created', ''], tenants.map((t) => `
    <tr><td><b>${esc(t.name)}</b><div class="muted mono">${esc(t.id)}</div></td><td>${esc(t.brand_name)}</td>
    <td class="trunc">${t.webhook_url ? esc(t.webhook_url) : '<span class="muted">–</span>'}</td><td>${t.otp_hourly_cap}</td>
    <td>${t.active ? '<span class="badge b-ok">active</span>' : '<span class="badge">disabled</span>'}</td><td>${when(t.created_at)}</td>
    <td class="actions"><button class="btn small" data-edit="${esc(t.id)}">Edit</button> <button class="btn small" data-rotate="${esc(t.id)}">New API key</button></td></tr>`),
    'No tenants yet. Create one for each academy and one for the store.');
  $('#view').onclick = async (e) => {
    const ed = e.target.closest('[data-edit]'), ro = e.target.closest('[data-rotate]');
    if (ed) tenantForm(tenants.find((t) => t.id === ed.dataset.edit));
    if (ro) {
      if (!confirm(`Generate a new API key for "${ro.dataset.rotate}"? The old key stops working immediately.`)) return;
      const r = await api(`/tenants/${encodeURIComponent(ro.dataset.rotate)}/rotate-key`, { method: 'POST' });
      showSecrets('New API key', { 'API key': r.api_key });
    }
  };
}
function tenantForm(t) {
  modal(t ? `Edit ${t.name}` : 'New tenant', `
    <div class="row">
      <label>ID <span class="hint">slug, can't change later</span><input name="id" value="${esc(t?.id)}" ${t ? 'disabled' : 'required pattern="[a-z0-9][a-z0-9_-]{1,40}"'} placeholder="skillvard"></label>
      <label>Name<input name="name" required value="${esc(t?.name)}" placeholder="Skillvard"></label>
    </div>
    <label>Brand name in messages <span class="hint">fills {{tenant.brand_name}}</span><input name="brand_name" value="${esc(t?.brand_name)}"></label>
    <label>Webhook URL <span class="hint">optional — receives delivery status and replies</span><input name="webhook_url" type="url" value="${esc(t?.webhook_url)}" placeholder="https://lms.example.com/hooks/wa"></label>
    <div class="row">
      <label>OTP cap per hour<input name="otp_hourly_cap" type="number" min="1" value="${esc(t?.otp_hourly_cap ?? 500)}"></label>
      ${t ? `<label class="check" style="align-self:end"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}> Active</label>` : ''}
    </div>`,
  async (fd) => {
    const body = { name: fd.get('name'), brand_name: fd.get('brand_name') || fd.get('name'), webhook_url: fd.get('webhook_url') || null, otp_hourly_cap: Number(fd.get('otp_hourly_cap')) };
    if (t) {
      await api(`/tenants/${encodeURIComponent(t.id)}`, { method: 'PATCH', body: { ...body, active: fd.get('active') ? 1 : 0 } });
      toast('Tenant saved'); route();
    } else {
      const r = await api('/tenants', { method: 'POST', body: { id: fd.get('id'), ...body } });
      await loadRefs(); route();
      return () => showSecrets(`Tenant "${r.id}" created`, { 'API key': r.api_key, ...(r.webhook_secret ? { 'Webhook secret': r.webhook_secret } : {}) });
    }
  });
}
function showSecrets(title, secrets) {
  modal(title, `<div class="notice">Copy these now. They are shown only once. Put them in that tenant's backend environment (e.g. <code>WA_ENGINE_KEY</code>).</div>
    ${Object.entries(secrets).map(([k, v]) => `<label>${esc(k)}<div class="secret"><code>${esc(v)}</code>${copyBtn(v)}</div></label>`).join('')}`);
}

// ---------- Templates ----------
async function templates() {
  const { templates } = await api('/templates'); state.templates = templates;
  setActions(`<button class="btn primary" id="newTpl">Add template</button>`);
  $('#newTpl').onclick = () => templateForm();
  const tName = (id) => (id ? state.tenants.find((t) => t.id === id)?.name ?? id : 'All tenants');
  $('#view').innerHTML = `<p class="muted" style="margin-top:0">Map a name the engine uses (e.g. <code>order_shipped</code>) to an approved Gupshup template. A tenant-specific template overrides the global one with the same name.</p>` +
    table(['Name', 'Applies to', 'Category', 'Gupshup template ID', 'Params', ''], templates.map((t, i) => `
    <tr><td><b class="mono">${esc(t.name)}</b>${t.description ? `<div class="muted">${esc(t.description)}</div>` : ''}</td><td>${esc(tName(t.tenant_id))}</td>
    <td><span class="badge ${t.category === 'MARKETING' ? 'b-warn' : t.category === 'AUTHENTICATION' ? 'b-info' : ''}">${esc(t.category)}</span></td>
    <td class="mono trunc">${t.gupshup_template_id.startsWith('REPLACE') ? `<span class="badge b-bad">not set</span>` : esc(t.gupshup_template_id)}</td>
    <td class="mono trunc">${esc(JSON.parse(t.params || '[]').join(', '))}</td>
    <td class="actions"><button class="btn small" data-i="${i}">Edit</button> <button class="btn small danger" data-del="${i}">Delete</button></td></tr>`));
  $('#view').onclick = async (e) => {
    const ed = e.target.closest('[data-i]'), del = e.target.closest('[data-del]');
    if (ed) templateForm(templates[ed.dataset.i]);
    if (del) {
      const t = templates[del.dataset.del];
      if (!confirm(`Delete template "${t.name}"${t.tenant_id ? ` for ${t.tenant_id}` : ''}? Flows that use it will fail until it's re-added.`)) return;
      await api(`/templates/${encodeURIComponent(t.tenant_id || '_global')}/${encodeURIComponent(t.name)}`, { method: 'DELETE' });
      toast('Deleted'); route();
    }
  };
}
function templateForm(t) {
  const lines = (j) => (j ? JSON.parse(j).join('\n') : '');
  modal(t ? `Edit ${t.name}` : 'Add template', `
    <div class="row">
      <label>Name <span class="hint">used by the API & flows</span><input name="name" required pattern="[a-z0-9_]{1,64}" value="${esc(t?.name)}" ${t ? 'readonly' : ''} placeholder="order_shipped"></label>
      <label>Applies to<select name="tenant_id" ${t ? 'disabled' : ''}>${tenantOptions(t?.tenant_id ?? '', true, 'All tenants (global)')}</select></label>
    </div>
    <div class="row">
      <label>Gupshup template ID<input name="gupshup_template_id" required value="${esc(t?.gupshup_template_id?.startsWith('REPLACE') ? '' : t?.gupshup_template_id)}" placeholder="from Gupshup → Templates"></label>
      <label>Category<select name="category">${['UTILITY', 'MARKETING', 'AUTHENTICATION'].map((c) => `<option ${t?.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      <label>Language<input name="language" value="${esc(t?.language ?? 'en')}"></label>
    </div>
    <label>Body params, in order <span class="hint">one per line — {{1}}, {{2}}… e.g. {{name}}, {{order_id}}, {{tenant.brand_name}}</span>
      <textarea name="params" placeholder="{{name}}&#10;{{order_id}}">${esc(lines(t?.params))}</textarea></label>
    <label>Button URL params <span class="hint">optional, one per line</span><textarea name="button_params" style="min-height:44px">${esc(lines(t?.button_params))}</textarea></label>
    <div class="row">
      <label>Header media<select name="media_type"><option value="">None</option>${['image', 'video', 'document'].map((m) => `<option ${t?.media_type === m ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
      <label>Media URL<input name="media_url" value="${esc(t?.media_url)}" placeholder="https://…"></label>
    </div>
    <label>Description<input name="description" value="${esc(t?.description)}"></label>`,
  async (fd) => {
    const arr = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);
    const bp = arr(fd.get('button_params'));
    await api('/templates', { method: 'PUT', body: {
      tenant_id: t ? t.tenant_id : fd.get('tenant_id'), name: t ? t.name : fd.get('name'),
      gupshup_template_id: fd.get('gupshup_template_id'), category: fd.get('category'), language: fd.get('language'),
      params: arr(fd.get('params')), button_params: bp.length ? bp : null,
      media_type: fd.get('media_type') || null, media_url: fd.get('media_url') || null, description: fd.get('description') || null,
    } });
    toast('Template saved'); await loadRefs(); route();
  });
}

// ---------- Flows ----------
async function flows() {
  const { flows } = await api('/flows');
  setActions(`<button class="btn primary" id="newFlow">New flow</button>`);
  $('#newFlow').onclick = () => flowForm();
  const fmtDelay = (m) => (m === 0 ? 'immediately' : m % 1440 === 0 ? `${m / 1440}d` : m % 60 === 0 ? `${m / 60}h` : `${m}m`);
  $('#view').innerHTML = `<p class="muted" style="margin-top:0">When your app posts an event to <code>/v1/events</code>, matching flows schedule template messages. Events in “Stops on” cancel what's still pending.</p>` +
    table(['Flow', 'Applies to', 'Starts on event', 'Steps', 'Stops on', 'Status', ''], flows.map((f, i) => {
      const steps = JSON.parse(f.steps), cancel = JSON.parse(f.cancel_on);
      return `<tr><td><b class="mono">${esc(f.name)}</b></td><td>${esc(f.tenant_id || 'All tenants')}</td><td><span class="badge b-info">${esc(f.trigger_event)}</span></td>
      <td>${steps.map((s) => `<div><span class="muted">${fmtDelay(s.delay_minutes)}</span> → <span class="mono">${esc(s.template)}</span></div>`).join('')}</td>
      <td>${cancel.map((c) => `<span class="badge">${esc(c)}</span>`).join(' ')}${f.stop_on_reply ? ' <span class="badge">user reply</span>' : ''}</td>
      <td>${f.active ? '<span class="badge b-ok">on</span>' : '<span class="badge">off</span>'}</td>
      <td class="actions"><button class="btn small" data-i="${i}">Edit</button> <button class="btn small danger" data-del="${i}">Delete</button></td></tr>`;
    }));
  $('#view').onclick = async (e) => {
    const ed = e.target.closest('[data-i]'), del = e.target.closest('[data-del]');
    if (ed) flowForm(flows[ed.dataset.i]);
    if (del) {
      const f = flows[del.dataset.del];
      if (!confirm(`Delete flow "${f.name}"? Already-scheduled messages stay queued (cancel them under Scheduled).`)) return;
      await api(`/flows/${encodeURIComponent(f.tenant_id || '_global')}/${encodeURIComponent(f.name)}`, { method: 'DELETE' });
      toast('Deleted'); route();
    }
  };
}
function flowForm(f) {
  const names = [...new Set(state.templates.map((t) => t.name))];
  const stepRow = (s = { delay_minutes: 0, template: '' }) => {
    const m = s.delay_minutes, [val, unit] = m && m % 1440 === 0 ? [m / 1440, 1440] : m && m % 60 === 0 ? [m / 60, 60] : [m, 1];
    return `<div class="step"><span class="n"></span><input type="number" min="0" class="sv" value="${val}">
      <select class="su">${[[1, 'minutes'], [60, 'hours'], [1440, 'days']].map(([u, l]) => `<option value="${u}" ${u === unit ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select class="st">${names.map((n) => `<option ${n === s.template ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
      <button type="button" class="btn small ghost rm" title="Remove">✕</button></div>`;
  };
  const steps = f ? JSON.parse(f.steps) : [{ delay_minutes: 0, template: names[0] }];
  const form = modal(f ? `Edit ${f.name}` : 'New flow', `
    <div class="row">
      <label>Flow name<input name="name" required pattern="[a-z0-9_]{1,64}" value="${esc(f?.name)}" ${f ? 'readonly' : ''} placeholder="cart_recovery"></label>
      <label>Applies to<select name="tenant_id" ${f ? 'disabled' : ''}>${tenantOptions(f?.tenant_id ?? '', true, 'All tenants (global)')}</select></label>
    </div>
    <label>Starts when this event arrives<input name="trigger_event" required value="${esc(f?.trigger_event)}" placeholder="cart_abandoned"></label>
    <div><div style="font-size:13px;font-weight:550;margin-bottom:6px">Steps <span class="hint muted" style="font-weight:400">— wait (from the event), then send</span></div>
      <div class="steps" id="steps">${steps.map(stepRow).join('')}</div>
      <button type="button" class="btn small" id="addStep" style="margin-top:8px">+ Add step</button></div>
    <label>Stop pending steps when any of these events arrive <span class="hint">comma separated</span><input name="cancel_on" value="${esc(f ? JSON.parse(f.cancel_on).join(', ') : '')}" placeholder="order_placed, payment_received"></label>
    <label class="check"><input type="checkbox" name="stop_on_reply" ${f?.stop_on_reply ? 'checked' : ''}> Stop when the user replies on WhatsApp</label>
    <label class="check"><input type="checkbox" name="active" ${!f || f.active ? 'checked' : ''}> Active</label>`,
  async (fd) => {
    const st = [...$('#steps').children].map((r) => ({ delay_minutes: Number($('.sv', r).value) * Number($('.su', r).value), template: $('.st', r).value }));
    if (!st.length) throw new Error('Add at least one step');
    if (st.some((s) => !s.template)) throw new Error('Every step needs a template (add templates first)');
    await api('/flows', { method: 'PUT', body: {
      tenant_id: f ? f.tenant_id : fd.get('tenant_id'), name: f ? f.name : fd.get('name'), trigger_event: fd.get('trigger_event').trim(),
      steps: st, cancel_on: String(fd.get('cancel_on')).split(',').map((s) => s.trim()).filter(Boolean),
      stop_on_reply: !!fd.get('stop_on_reply'), active: !!fd.get('active'),
    } });
    toast('Flow saved'); route();
  });
  const renum = () => [...$('#steps', form).children].forEach((r, i) => ($('.n', r).textContent = i + 1));
  renum();
  $('#addStep', form).onclick = () => { $('#steps', form).insertAdjacentHTML('beforeend', stepRow({ delay_minutes: 60, template: names[0] })); renum(); };
  $('#steps', form).onclick = (e) => { if (e.target.closest('.rm')) { e.target.closest('.step').remove(); renum(); } };
}

// ---------- Messages ----------
async function messages(q) {
  const { messages } = await api('/messages' + qs({ ...q, limit: 200 }));
  $('#view').innerHTML = filterBar(q, [
    ['tenant', 'select', tenantOptions(q.tenant)],
    ['direction', 'select', opts(q.direction, [['', 'In & out'], ['out', 'Outgoing'], ['in', 'Incoming']])],
    ['kind', 'select', opts(q.kind, [['', 'All kinds'], ['otp', 'OTP'], ['template', 'Template'], ['text', 'Text'], ['inbound', 'Inbound'], ['echo', 'Sent from phone']])],
    ['status', 'select', opts(q.status, [['', 'Any status'], ...['submitted', 'sent', 'delivered', 'read', 'failed', 'received'].map((s) => [s, s])])],
    ['phone', 'input', 'Phone (with country code)'],
  ]) + table(['When', 'Tenant', 'Phone', '', 'Message', 'Status'], messages.map((m) => {
    let body = '';
    if (m.kind === 'otp') body = '<span class="muted">OTP code (hidden)</span>';
    else if (m.direction === 'in' || m.kind === 'text' || m.kind === 'echo') body = esc(m.body);
    else { try { body = esc(JSON.parse(m.body).params.join(' · ')); } catch { body = ''; } }
    return `<tr><td>${when(m.created_at)}</td><td>${esc(m.tenant_id ?? '–')}</td><td class="mono"><a href="#messages?phone=${esc(m.phone)}">${esc(m.phone)}</a></td>
      <td>${m.direction === 'in' ? '⬅︎' : '➡︎'}</td>
      <td><b class="mono">${esc(m.template_name ?? m.kind)}</b><div class="muted trunc" title="${body.replace(/<[^>]+>/g, '')}">${body}</div></td>
      <td>${statusBadge(m.status)}${m.error ? `<div class="err" style="font-size:12px">${esc(m.error)}</div>` : ''}</td></tr>`;
  }), 'No messages match');
  bindFilters('messages');
}
const opts = (sel, list) => list.map(([v, l]) => `<option value="${esc(v)}" ${v === (sel ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');
function filterBar(q, fields) {
  setActions(`<button class="btn" id="refresh">Refresh</button>`);
  $('#refresh').onclick = route;
  return `<form class="filters" id="filters">${fields.map(([n, type, x]) => type === 'select'
    ? `<select name="${n}">${x}</select>` : `<input name="${n}" placeholder="${esc(x)}" value="${esc(q[n])}">`).join('')}
    <button class="btn">Filter</button></form>`;
}
function bindFilters(view) {
  const f = $('#filters');
  const go = () => { const p = Object.fromEntries([...new FormData(f)].filter(([, v]) => v)); location.hash = view + qs(p); };
  f.onsubmit = (e) => { e.preventDefault(); go(); };
  f.querySelectorAll('select').forEach((s) => (s.onchange = go));
}

// ---------- Scheduled jobs ----------
async function jobs(q) {
  if (!q.status && !('all' in q)) q.status = 'pending';
  const { jobs } = await api('/jobs' + qs({ ...q, limit: 300 }));
  $('#view').innerHTML = filterBar(q, [
    ['tenant', 'select', tenantOptions(q.tenant)],
    ['status', 'select', opts(q.status, [['', 'Any status'], ...['pending', 'sent', 'failed', 'cancelled', 'skipped'].map((s) => [s, s])])],
    ['phone', 'input', 'Phone'],
  ]) + table(['Send', 'Tenant', 'Phone', 'Flow / step', 'Template', 'Status', ''], jobs.map((j) => `
    <tr><td>${when(j.run_at)}</td><td>${esc(j.tenant_id)}</td><td class="mono">${esc(j.phone)}</td>
    <td>${j.flow_name ? `${esc(j.flow_name)} <span class="muted">#${j.step_index + 1}</span>` : '<span class="muted">one-off</span>'}${j.ref ? `<div class="muted mono">${esc(j.ref)}</div>` : ''}</td>
    <td class="mono">${esc(j.template_name)}</td>
    <td>${statusBadge(j.status)}${j.attempts ? ` <span class="muted">${j.attempts} tries</span>` : ''}${j.last_error ? `<div class="err" style="font-size:12px">${esc(j.last_error)}</div>` : ''}</td>
    <td class="actions">${j.status === 'pending' ? `<button class="btn small" data-run="${j.id}">Send now</button> <button class="btn small danger" data-cancel="${j.id}">Cancel</button>` : ''}</td></tr>`),
    'Nothing scheduled');
  bindFilters('jobs');
  $('#view').onclick = async (e) => {
    const c = e.target.closest('[data-cancel]'), r = e.target.closest('[data-run]');
    if (c) { await api(`/jobs/${c.dataset.cancel}/cancel`, { method: 'POST' }); toast('Cancelled'); route(); }
    if (r) { await api(`/jobs/${r.dataset.run}/run-now`, { method: 'POST' }); toast('Sent'); route(); }
  };
}

// ---------- Events ----------
async function events(q) {
  const { events } = await api('/events' + qs({ ...q, limit: 200 }));
  $('#view').innerHTML = filterBar(q, [['tenant', 'select', tenantOptions(q.tenant)], ['name', 'input', 'Event name'], ['phone', 'input', 'Phone']]) +
    table(['When', 'Tenant', 'Event', 'Phone', 'Ref', 'Data'], events.map((e) => `
      <tr><td>${when(e.created_at)}</td><td>${esc(e.tenant_id)}</td><td><span class="badge b-info">${esc(e.name)}</span></td>
      <td class="mono"><a href="#jobs?all&phone=${esc(e.phone)}">${esc(e.phone)}</a></td><td class="mono">${esc(e.ref ?? '')}</td><td class="mono trunc" title="${esc(e.data)}">${esc(e.data)}</td></tr>`),
    'No events yet. Your LMS/store sends them to POST /v1/events');
  bindFilters('events');
}

// ---------- Opt-outs ----------
async function optouts() {
  const { opt_outs } = await api('/opt-outs');
  setActions(`<button class="btn" id="addOpt">Block a number</button>`);
  $('#addOpt').onclick = () => modal('Block a number', `<label>Phone<input name="phone" required placeholder="+91…"></label>`,
    async (fd) => { await api('/opt-outs', { method: 'POST', body: { phone: fd.get('phone') } }); toast('Blocked'); route(); }, 'Block');
  $('#view').innerHTML = `<p class="muted" style="margin-top:0">Users who reply STOP are added here automatically and get no follow-ups or marketing (OTPs still work). They're removed if they reply START.</p>` +
    table(['Phone', 'Reason', 'Since', ''], opt_outs.map((o) => `<tr><td class="mono">${esc(o.phone)}</td><td>${esc(o.reason)}</td><td>${when(o.created_at)}</td>
      <td class="actions"><button class="btn small" data-rm="${esc(o.phone)}">Remove</button></td></tr>`), 'No one has opted out');
  $('#view').onclick = async (e) => {
    const b = e.target.closest('[data-rm]'); if (!b) return;
    if (!confirm(`Allow messages to ${b.dataset.rm} again? Only do this if they asked.`)) return;
    await api(`/opt-outs/${encodeURIComponent(b.dataset.rm)}`, { method: 'DELETE' }); toast('Removed'); route();
  };
}

// ---------- Test console ----------
async function test() {
  const names = [...new Set(state.templates.map((t) => t.name))];
  const live = state.overview?.mode !== 'mock';
  $('#view').innerHTML = `
    ${live ? '<div class="notice" style="margin-bottom:14px">Live mode: these send <b>real WhatsApp messages</b>. Use your own number.</div>' : '<div class="notice" style="margin-bottom:14px">Mock mode: nothing is actually sent; check the result and the Messages page.</div>'}
    <div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)">
    <form class="card pad grid" id="testForm">
      <div class="row">
        <label>Send as tenant<select name="tenant_id" required>${tenantOptions('', false)}</select></label>
        <label>To phone<input name="phone" required placeholder="+919876543210"></label>
      </div>
      <label>What to do<select name="action" id="act">
        <option value="otp">Send an OTP</option><option value="template">Send a template now</option><option value="event">Fire an event (starts flows)</option></select></label>
      <label data-for="otp">OTP purpose<input name="purpose" value="login"></label>
      <label data-for="template">Template<select name="template">${names.map((n) => `<option>${esc(n)}</option>`).join('')}</select></label>
      <label data-for="event">Event name<input name="event" placeholder="cart_abandoned"></label>
      <label data-for="event">Ref <span class="hint">optional — order / cart id</span><input name="ref"></label>
      <label data-for="template event">Data (JSON) <span class="hint">fills template placeholders</span><textarea name="data">{\n  "name": "Test User"\n}</textarea></label>
      <button class="btn primary">Run</button>
    </form>
    <div class="grid" style="align-content:start"><div class="muted">Result</div><pre class="out" id="out">–</pre></div></div>`;
  const sync = () => document.querySelectorAll('[data-for]').forEach((l) => l.classList.toggle('hidden', !l.dataset.for.split(' ').includes($('#act').value)));
  $('#act').onchange = sync; sync();
  $('#testForm').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target), body = Object.fromEntries(fd);
    try { body.data = JSON.parse(body.data || '{}'); } catch { return toast('Data is not valid JSON', true); }
    if (!state.tenants.length) return toast('Create a tenant first', true);
    $('#out').textContent = 'Running…';
    try { $('#out').textContent = JSON.stringify(await api('/test', { method: 'POST', body }), null, 2); }
    catch (err) { $('#out').textContent = 'Error: ' + err.message; }
  };
}

// ---------- boot ----------
window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || 'Something went wrong', true));
if (state.token) api('/overview').then(start).catch(showLogin); else showLogin();
