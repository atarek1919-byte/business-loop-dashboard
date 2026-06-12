// ---------- constants ----------
const STATUS_LABELS = {
  new: 'جديد', contacted: 'تم الاتصال', followup: 'متابعة',
  negotiation: 'تفاوض', won: 'تم التعاقد', lost: 'ملغي',
};
const ACTIVITY_LABELS = {
  call: '📞 مكالمة', meeting: '🤝 ميتنج', visit: '🏢 زيارة', proposal: '📄 عرض',
  whatsapp: '💬 واتساب', email: '✉️ إيميل', note: '📝 ملاحظة', status: '🔄 حالة',
};

let ME = null;

// ---------- helpers ----------
async function api(path, opts = {}) {
  const r = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (r.status === 401) { location.href = '/'; throw new Error('unauthorized'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'حصل خطأ');
  return data;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmtTime(ts) {
  if (!ts) return '—';
  // supports both sqlite "YYYY-MM-DD HH:MM:SS" (UTC) and ISO timestamps from Postgres
  const iso = String(ts).includes('T') ? String(ts) : String(ts).replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  if (isNaN(d)) return '—';
  return d.toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' });
}
const fmtNum = (n) => Number(n || 0).toLocaleString('ar-EG');
const dash = (s) => esc(s) || '—';

function statusSelect(current, leadId) {
  return `<select data-status-for="${leadId}" class="status-${current}">` +
    Object.entries(STATUS_LABELS).map(([v, l]) =>
      `<option value="${v}" ${v === current ? 'selected' : ''}>${l}</option>`).join('') +
    '</select>';
}

// ---------- modal ----------
function openModal(html, wide) {
  const root = document.getElementById('modalRoot');
  root.innerHTML = `<div class="modal-overlay"><div class="modal ${wide ? 'modal-wide' : ''}">${html}</div></div>`;
  root.querySelector('.modal-overlay').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeModal();
  });
  return root.querySelector('.modal');
}
function closeModal() { document.getElementById('modalRoot').innerHTML = ''; }

// ---------- stats ----------
async function loadStats() {
  const summary = await api('/api/summary');
  const el = document.getElementById('stats');
  if (ME.role === 'manager') {
    const t = summary.reduce((acc, r) => ({
      leads: acc.leads + r.total_leads,
      callsToday: acc.callsToday + r.calls_today,
      inProgress: acc.inProgress + r.in_progress,
      won: acc.won + r.won,
      area: acc.area + r.leased_area,
    }), { leads: 0, callsToday: 0, inProgress: 0, won: 0, area: 0 });
    el.innerHTML = `
      <div class="stat blue"><div class="num">${t.leads}</div><div class="lbl">إجمالي الليدات</div></div>
      <div class="stat violet"><div class="num">${t.callsToday}</div><div class="lbl">مكالمات النهاردة</div></div>
      <div class="stat amber"><div class="num">${t.inProgress}</div><div class="lbl">ليدات قيد الشغل</div></div>
      <div class="stat green"><div class="num">${t.won}</div><div class="lbl">تعاقدات</div></div>
      <div class="stat green"><div class="num">${fmtNum(t.area)}</div><div class="lbl">مساحة مؤجرة م²</div></div>`;
    renderRepSummary(summary);
  } else {
    const r = summary[0] || { total_leads: 0, calls_today: 0, in_progress: 0, won: 0, leased_area: 0 };
    el.innerHTML = `
      <div class="stat blue"><div class="num">${r.total_leads}</div><div class="lbl">ليداتي</div></div>
      <div class="stat violet"><div class="num">${r.calls_today}</div><div class="lbl">مكالمات النهاردة</div></div>
      <div class="stat amber"><div class="num">${r.in_progress}</div><div class="lbl">قيد المتابعة</div></div>
      <div class="stat green"><div class="num">${r.won}</div><div class="lbl">تعاقداتي</div></div>
      <div class="stat green"><div class="num">${fmtNum(r.leased_area)}</div><div class="lbl">مساحة مؤجرة م²</div></div>`;
  }
}

function renderRepSummary(rows) {
  const body = document.getElementById('repSummaryBody');
  body.innerHTML = rows.map((r) => {
    const closed = r.won + r.lost;
    const rate = closed ? Math.round((r.won / closed) * 100) + '%' : '—';
    return `<tr>
      <td><strong>${esc(r.name)}</strong>${r.active ? '' : ' <span class="chip lost">موقوف</span>'}</td>
      <td>${r.total_leads}</td><td>${r.total_calls}</td><td>${r.calls_today}</td>
      <td>${r.visits}</td><td>${r.proposals}</td><td>${r.meetings}</td><td>${r.in_progress}</td>
      <td>${r.won}</td><td>${r.lost}</td><td>${rate}</td>
      <td>${fmtNum(r.leased_area)}</td><td class="muted">${fmtTime(r.last_activity)}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="13" class="empty">لسه مفيش حسابات سيلز</td></tr>';
}

// ---------- leads ----------
async function loadLeads() {
  const repFilter = document.getElementById('filterRep').value;
  const statusFilter = document.getElementById('filterStatus').value;
  const q = document.getElementById('searchBox').value.trim().toLowerCase();
  let rows = await api('/api/leads' + (repFilter ? `?user_id=${repFilter}` : ''));
  if (statusFilter) rows = rows.filter((l) => l.status === statusFilter);
  if (q) rows = rows.filter((l) =>
    [l.tenant_name, l.brand_name, l.phone, l.project, l.unit_no]
      .some((v) => String(v || '').toLowerCase().includes(q)));

  // collect project names for the datalist (quick entry on the next lead)
  document.getElementById('projectList').innerHTML =
    [...new Set(rows.map((l) => l.project).filter(Boolean))]
      .map((p) => `<option value="${esc(p)}"></option>`).join('');

  const body = document.getElementById('leadsBody');
  const isMgr = ME.role === 'manager';
  body.innerHTML = rows.map((l) => `<tr>
    <td>${dash(l.lead_date)}</td>
    <td>${dash(l.source)}</td>
    <td>${dash(l.project)}</td>
    <td><strong>${esc(l.tenant_name)}</strong></td>
    <td dir="ltr">${dash(l.phone)}</td>
    <td>${dash(l.brand_name)}</td>
    <td>${dash(l.category)}</td>
    <td>${l.area_m2 ? fmtNum(l.area_m2) : '—'}</td>
    <td>${dash(l.unit_no)}</td>
    ${isMgr ? `<td>${esc(l.rep_name)}</td>` : ''}
    <td>${statusSelect(l.status, l.id)}</td>
    <td class="actions">
      <button class="btn btn-light btn-sm" data-call="${l.id}" data-name="${esc(l.tenant_name)}" title="تسجيل مكالمة">📞</button>
      <button class="btn btn-light btn-sm" data-details="${l.id}" title="التفاصيل والسجل">👁️</button>
      <button class="btn btn-light btn-sm" data-edit="${l.id}" title="تعديل">✏️</button>
      ${isMgr ? `<button class="btn btn-danger btn-sm" data-del="${l.id}" title="حذف">🗑️</button>` : ''}
    </td>
  </tr>`).join('');

  document.getElementById('leadsEmpty').classList.toggle('hidden', rows.length > 0);
  window._leads = rows;
}

function leadFormModal(lead) {
  const l = lead || {};
  const today = new Date().toISOString().slice(0, 10);
  const modal = openModal(`
    <h3>${lead ? '✏️ تعديل الليد' : '+ إضافة ليد جديد'}</h3>
    <form id="leadForm">
      <div class="row">
        <label>التاريخ <input name="lead_date" type="date" value="${esc(l.lead_date) || today}"></label>
        <label>المصدر <input name="source" list="sourceList" value="${esc(l.source)}" placeholder="Facebook / Broker / ..."></label>
      </div>
      <div class="row">
        <label>المشروع <input name="project" list="projectList" value="${esc(l.project)}"></label>
        <label>Lead Call <input name="lead_call" value="${esc(l.lead_call)}" placeholder="نتيجة أول تواصل مع الليد"></label>
      </div>
      <div class="row">
        <label>اسم المستأجر * <input name="tenant_name" required value="${esc(l.tenant_name)}"></label>
        <label>التليفون <input name="phone" dir="ltr" value="${esc(l.phone)}"></label>
      </div>
      <div class="row">
        <label>اسم البراند <input name="brand_name" value="${esc(l.brand_name)}"></label>
        <label>الكاتيجوري <input name="category" list="categoryList" value="${esc(l.category)}"></label>
      </div>
      <div class="row">
        <label>المساحة (م²) <input name="area_m2" type="number" min="0" step="any" value="${l.area_m2 || ''}"></label>
        <label>رقم الوحدة <input name="unit_no" value="${esc(l.unit_no)}"></label>
      </div>
      <div class="row">
        <label>الحالة <select name="status">${Object.entries(STATUS_LABELS).map(([v, lb]) =>
          `<option value="${v}" ${v === (l.status || 'new') ? 'selected' : ''}>${lb}</option>`).join('')}</select></label>
        <label>الزيارة <input name="visit" value="${esc(l.visit)}" placeholder="تاريخ / نتيجة الزيارة"></label>
      </div>
      <div class="row">
        <label>العرض (Proposal) <input name="proposal" value="${esc(l.proposal)}" placeholder="اتبعت؟ / تفاصيل"></label>
        <label>الفيدباك <input name="feedback" value="${esc(l.feedback)}"></label>
      </div>
      <fieldset class="calls-box">
        <legend>المكالمات</legend>
        <div class="row3">
          <label>1st Call <input name="call1" value="${esc(l.call1)}"></label>
          <label>التاريخ <input name="call1_date" type="date" value="${esc(l.call1_date)}"></label>
        </div>
        <div class="row3">
          <label>2nd Call <input name="call2" value="${esc(l.call2)}"></label>
          <label>التاريخ <input name="call2_date" type="date" value="${esc(l.call2_date)}"></label>
        </div>
        <div class="row3">
          <label>3rd Call <input name="call3" value="${esc(l.call3)}"></label>
          <label>التاريخ <input name="call3_date" type="date" value="${esc(l.call3_date)}"></label>
        </div>
        <div class="row3">
          <label>الميتنج <input name="meeting" value="${esc(l.meeting)}" placeholder="نتيجة الميتنج"></label>
          <label>التاريخ <input name="meeting_date" type="date" value="${esc(l.meeting_date)}"></label>
        </div>
      </fieldset>
      <div id="formErr" class="error-msg hidden"></div>
      <div class="modal-actions">
        <button type="submit" class="btn btn-primary">حفظ</button>
        <button type="button" class="btn btn-light" onclick="closeModal()">إلغاء</button>
      </div>
    </form>`, true);
  modal.querySelector('#leadForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = Object.fromEntries(new FormData(e.target).entries());
    try {
      if (lead) await api(`/api/leads/${lead.id}`, { method: 'PUT', body: payload });
      else await api('/api/leads', { method: 'POST', body: payload });
      closeModal();
      refreshAll();
    } catch (err) {
      const el = modal.querySelector('#formErr');
      el.textContent = err.message; el.classList.remove('hidden');
    }
  });
}

function quickCallModal(leadId, tenantName) {
  const modal = openModal(`
    <h3>📞 تسجيل مكالمة — ${esc(tenantName)}</h3>
    <p class="muted" style="margin-bottom:12px">هتتسجل تلقائيًا في أول خانة مكالمة فاضية (1st ← 2nd ← 3rd)</p>
    <form id="callForm">
      <label>نتيجة المكالمة
        <input name="note" required placeholder="مثلاً: مهتم وحدد معاد زيارة / مش بيرد / طلب عرض">
      </label>
      <div id="callErr" class="error-msg hidden"></div>
      <div class="modal-actions">
        <button type="submit" class="btn btn-primary">تسجيل</button>
        <button type="button" class="btn btn-light" onclick="closeModal()">إلغاء</button>
      </div>
    </form>`);
  modal.querySelector('#callForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/leads/${leadId}/call`, { method: 'POST', body: { note: new FormData(e.target).get('note') } });
      closeModal();
      refreshAll();
    } catch (err) {
      const el = modal.querySelector('#callErr');
      el.textContent = err.message; el.classList.remove('hidden');
    }
  });
}

async function detailsModal(leadId) {
  const l = window._leads.find((x) => x.id == leadId);
  if (!l) return;
  const acts = await api(`/api/leads/${leadId}/activities`);
  const f = (label, val) => `<div class="dt"><span class="dt-l">${label}</span><span class="dt-v">${dash(val)}</span></div>`;
  openModal(`
    <h3>👁️ ${esc(l.tenant_name)} ${l.brand_name ? '— ' + esc(l.brand_name) : ''}</h3>
    <div class="details-grid">
      ${f('التاريخ', l.lead_date)}${f('المصدر', l.source)}
      ${f('المشروع', l.project)}${f('السيلز', l.rep_name)}
      ${f('Lead Call', l.lead_call)}${f('التليفون', l.phone)}
      ${f('الكاتيجوري', l.category)}${f('المساحة م²', l.area_m2 ? fmtNum(l.area_m2) : '')}
      ${f('رقم الوحدة', l.unit_no)}${f('الحالة', STATUS_LABELS[l.status])}
      ${f('الزيارة', l.visit)}${f('العرض', l.proposal)}
      ${f('1st Call' + (l.call1_date ? ` (${l.call1_date})` : ''), l.call1)}
      ${f('2nd Call' + (l.call2_date ? ` (${l.call2_date})` : ''), l.call2)}
      ${f('3rd Call' + (l.call3_date ? ` (${l.call3_date})` : ''), l.call3)}
      ${f('الميتنج' + (l.meeting_date ? ` (${l.meeting_date})` : ''), l.meeting)}
      ${f('الفيدباك', l.feedback)}
    </div>
    <h4 style="margin:14px 0 6px">سجل الأنشطة</h4>
    ${acts.length ? `<ul class="feed">${acts.map((a) => `
      <li>
        <span class="act-type">${ACTIVITY_LABELS[a.type] || a.type}</span>
        <span>${esc(a.outcome) || ''}</span>
        ${a.notes ? `<span class="muted">${esc(a.notes)}</span>` : ''}
        <span class="time">${esc(a.user_name)} · ${fmtTime(a.created_at)}</span>
      </li>`).join('')}</ul>`
      : '<div class="empty">مفيش أنشطة مسجلة</div>'}
    <div class="modal-actions"><button class="btn btn-light" onclick="closeModal()">إغلاق</button></div>`, true);
}

// ---------- export & report ----------
function currentFilterQuery(extra = {}) {
  const params = new URLSearchParams();
  const rep = document.getElementById('filterRep').value;
  const status = document.getElementById('filterStatus').value;
  if (rep) params.set('user_id', rep);
  if (status) params.set('status', status);
  for (const [k, v] of Object.entries(extra)) if (v) params.set(k, v);
  const s = params.toString();
  return s ? '?' + s : '';
}

function exportExcel(from, to) {
  // navigating to the endpoint triggers the file download (cookie auth)
  location.href = '/api/export.csv' + currentFilterQuery({ from, to });
}

function renderReportHtml(d) {
  const t = d.perRep.reduce((acc, r) => ({
    new_leads: acc.new_leads + r.new_leads, calls: acc.calls + r.calls, visits: acc.visits + r.visits,
    meetings: acc.meetings + r.meetings, proposals: acc.proposals + r.proposals,
    won_deals: acc.won_deals + r.won_deals, won_area: acc.won_area + r.won_area,
  }), { new_leads: 0, calls: 0, visits: 0, meetings: 0, proposals: 0, won_deals: 0, won_area: 0 });

  return `
    <div class="report">
      <p class="muted">الفترة: ${esc(d.from)} → ${esc(d.to)}</p>
      <div class="report-cards">
        <div><b>${t.new_leads}</b><span>ليدات جديدة</span></div>
        <div><b>${t.calls}</b><span>مكالمات</span></div>
        <div><b>${t.visits}</b><span>زيارات</span></div>
        <div><b>${t.meetings}</b><span>ميتنجات</span></div>
        <div><b>${t.proposals}</b><span>عروض</span></div>
        <div><b>${t.won_deals}</b><span>تعاقدات</span></div>
        <div><b>${fmtNum(t.won_area)}</b><span>مساحة متعاقدة م²</span></div>
      </div>
      <h4>الأداء بالتفصيل</h4>
      <table class="report-table">
        <thead><tr><th>السيلز</th><th>ليدات جديدة</th><th>مكالمات</th><th>زيارات</th>
          <th>ميتنجات</th><th>عروض</th><th>تعاقدات</th><th>مساحة م²</th></tr></thead>
        <tbody>${d.perRep.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.new_leads}</td><td>${r.calls}</td>
          <td>${r.visits}</td><td>${r.meetings}</td><td>${r.proposals}</td><td>${r.won_deals}</td>
          <td>${fmtNum(r.won_area)}</td></tr>`).join('')}</tbody>
      </table>
      <h4>توزيع حالات الليدات (اللي اتضافت في الفترة)</h4>
      <div class="report-chips">${d.statusBreakdown.length
        ? d.statusBreakdown.map((s) => `<span class="chip ${esc(s.status)}">${STATUS_LABELS[s.status] || s.status}: ${s.c}</span>`).join(' ')
        : '<span class="muted">مفيش ليدات في الفترة دي</span>'}</div>
      <h4>التعاقدات اللي تمت في الفترة</h4>
      ${d.wonList.length ? `<table class="report-table">
        <thead><tr><th>المستأجر</th><th>البراند</th><th>المشروع</th><th>الوحدة</th><th>المساحة م²</th><th>السيلز</th></tr></thead>
        <tbody>${d.wonList.map((w) => `<tr><td>${esc(w.tenant_name)}</td><td>${dash(w.brand_name)}</td>
          <td>${dash(w.project)}</td><td>${dash(w.unit_no)}</td><td>${w.area_m2 ? fmtNum(w.area_m2) : '—'}</td>
          <td>${esc(w.rep_name)}</td></tr>`).join('')}</tbody>
      </table>` : '<p class="muted">مفيش تعاقدات في الفترة دي</p>'}
    </div>`;
}

function printReport(html, from, to) {
  const w = window.open('', '_blank');
  if (!w) { alert('اسمح بالنوافذ المنبثقة عشان الطباعة'); return; }
  w.document.write(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8">
    <title>تقرير Business Loop — ${esc(from)} إلى ${esc(to)}</title>
    <style>
      body{font-family:'Segoe UI',Tahoma,Arial,sans-serif;color:#0f172a;padding:24px;}
      h2{margin:0 0 2px;color:#1b8ec4;} h4{margin:18px 0 8px;}
      .muted{color:#64748b;font-size:13px;}
      table{width:100%;border-collapse:collapse;font-size:13px;margin-bottom:10px;}
      th,td{border:1px solid #cbd5e1;padding:6px 10px;text-align:right;}
      th{background:#f1f5f9;}
      .report-cards{display:flex;gap:10px;flex-wrap:wrap;margin:12px 0;}
      .report-cards div{border:1px solid #cbd5e1;border-radius:8px;padding:8px 14px;text-align:center;}
      .report-cards b{display:block;font-size:20px;color:#1b8ec4;}
      .report-cards span{font-size:11.5px;color:#64748b;}
      .chip{display:inline-block;border:1px solid #cbd5e1;border-radius:99px;padding:2px 10px;font-size:12px;margin:2px;}
    </style></head><body>
    <h2>Business Loop International</h2>
    <div class="muted">تقرير أداء التأجير — اتطبع يوم ${new Date().toLocaleDateString('ar-EG')}</div>
    ${html}
    </body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 400);
}

function reportModal() {
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = today.slice(0, 8) + '01';
  const modal = openModal(`
    <h3>📊 تقرير الأداء</h3>
    <form id="reportForm">
      <div class="row">
        <label>من <input type="date" name="from" value="${monthStart}"></label>
        <label>إلى <input type="date" name="to" value="${today}"></label>
      </div>
      <div class="modal-actions">
        <button type="submit" class="btn btn-primary">عرض التقرير</button>
        <button type="button" id="repPrint" class="btn btn-light hidden">🖨️ طباعة</button>
        <button type="button" id="repExport" class="btn btn-light hidden">⬇️ تنزيل Excel</button>
        <button type="button" class="btn btn-light" onclick="closeModal()">إغلاق</button>
      </div>
    </form>
    <div id="reportArea"></div>`, true);
  modal.querySelector('#reportForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const from = fd.get('from'), to = fd.get('to');
    const data = await api(`/api/report?from=${from}&to=${to}`);
    const html = renderReportHtml(data);
    modal.querySelector('#reportArea').innerHTML = html;
    const printBtn = modal.querySelector('#repPrint');
    const exportBtn = modal.querySelector('#repExport');
    printBtn.classList.remove('hidden');
    exportBtn.classList.remove('hidden');
    printBtn.onclick = () => printReport(html, from, to);
    exportBtn.onclick = () => exportExcel(from, to);
  });
}

// ---------- activity feed ----------
async function loadFeed() {
  const rows = await api('/api/activities/recent');
  const feed = document.getElementById('feed');
  feed.innerHTML = rows.map((a) => `
    <li>
      <span class="act-type">${ACTIVITY_LABELS[a.type] || a.type}</span>
      <strong>${esc(a.tenant_name)}${a.brand_name ? ' (' + esc(a.brand_name) + ')' : ''}</strong>
      <span>${esc(a.outcome) || ''}</span>
      <span class="time">${esc(a.user_name)} · ${fmtTime(a.created_at)}</span>
    </li>`).join('');
  document.getElementById('feedEmpty').classList.toggle('hidden', rows.length > 0);
}

// ---------- users (manager) ----------
async function loadUsers() {
  const rows = await api('/api/users');
  const body = document.getElementById('usersBody');
  body.innerHTML = rows.map((u) => `<tr>
    <td><strong>${esc(u.name)}</strong></td>
    <td dir="ltr">${esc(u.username)}</td>
    <td>${u.role === 'manager' ? '<span class="chip negotiation">مدير</span>' : '<span class="chip contacted">سيلز</span>'}</td>
    <td>${u.active ? '<span class="chip won">نشط</span>' : '<span class="chip lost">موقوف</span>'}</td>
    <td>
      <button class="btn btn-light btn-sm" data-edituser="${u.id}" data-name="${esc(u.name)}">✏️ تعديل / باسورد</button>
      ${u.id !== ME.id ? `<button class="btn ${u.active ? 'btn-danger' : 'btn-light'} btn-sm" data-toggle="${u.id}" data-active="${u.active}">
        ${u.active ? 'إيقاف' : 'تفعيل'}</button>` : ''}
    </td>
  </tr>`).join('');

  // rep filter options
  const sel = document.getElementById('filterRep');
  const current = sel.value;
  sel.innerHTML = '<option value="">كل السيلز</option>' +
    rows.filter((u) => u.role === 'sales').map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
  sel.value = current;
}

function addUserModal() {
  const modal = openModal(`
    <h3>إضافة حساب جديد</h3>
    <form id="userForm">
      <label>الاسم <input name="name" required placeholder="مثلاً: أحمد محمد"></label>
      <label>اسم المستخدم <input name="username" dir="ltr" required autocomplete="off" placeholder="ahmed"></label>
      <label>كلمة المرور <input name="password" dir="ltr" required minlength="6" autocomplete="new-password"></label>
      <label>الدور <select name="role">
        <option value="sales">سيلز</option>
        <option value="manager">مدير</option>
      </select></label>
      <div id="userErr" class="error-msg hidden"></div>
      <div class="modal-actions">
        <button type="submit" class="btn btn-primary">إضافة</button>
        <button type="button" class="btn btn-light" onclick="closeModal()">إلغاء</button>
      </div>
    </form>`);
  modal.querySelector('#userForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/users', { method: 'POST', body: Object.fromEntries(new FormData(e.target).entries()) });
      closeModal();
      loadUsers();
    } catch (err) {
      const el = modal.querySelector('#userErr');
      el.textContent = err.message; el.classList.remove('hidden');
    }
  });
}

function editUserModal(userId, name) {
  const modal = openModal(`
    <h3>تعديل الحساب — ${esc(name)}</h3>
    <form id="pwForm">
      <label>الاسم <input name="name" value="${esc(name)}"></label>
      <label>كلمة مرور جديدة (سيبها فاضية لو مش عايز تغيرها)
        <input name="password" dir="ltr" minlength="6" autocomplete="new-password">
      </label>
      <div id="pwErr" class="error-msg hidden"></div>
      <div class="modal-actions">
        <button type="submit" class="btn btn-primary">حفظ</button>
        <button type="button" class="btn btn-light" onclick="closeModal()">إلغاء</button>
      </div>
    </form>`);
  modal.querySelector('#pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = { name: fd.get('name') };
    if (fd.get('password')) body.password = fd.get('password');
    try {
      await api(`/api/users/${userId}`, { method: 'PUT', body });
      closeModal();
      loadUsers();
      loadStats();
    } catch (err) {
      const el = modal.querySelector('#pwErr');
      el.textContent = err.message; el.classList.remove('hidden');
    }
  });
}

// ---------- events ----------
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.call) quickCallModal(t.dataset.call, t.dataset.name);
  else if (t.dataset.details) detailsModal(t.dataset.details);
  else if (t.dataset.edit) leadFormModal(window._leads.find((l) => l.id == t.dataset.edit));
  else if (t.dataset.del) {
    if (confirm('متأكد إنك عايز تحذف الليد ده وكل أنشطته؟')) {
      await api(`/api/leads/${t.dataset.del}`, { method: 'DELETE' });
      refreshAll();
    }
  } else if (t.dataset.edituser) editUserModal(t.dataset.edituser, t.dataset.name);
  else if (t.dataset.toggle) {
    await api(`/api/users/${t.dataset.toggle}`, { method: 'PUT', body: { active: t.dataset.active !== '1' } });
    loadUsers();
  }
});

document.addEventListener('change', async (e) => {
  if (e.target.dataset.statusFor) {
    await api(`/api/leads/${e.target.dataset.statusFor}`, { method: 'PUT', body: { status: e.target.value } });
    refreshAll();
  }
});

function refreshAll() {
  loadStats();
  loadLeads();
  loadFeed();
}

// ---------- init ----------
(async function init() {
  try { ME = await api('/api/me'); } catch { return; }

  document.getElementById('userName').textContent = ME.name;
  document.getElementById('roleBadge').textContent = ME.role === 'manager' ? 'مدير' : 'سيلز';

  if (ME.role === 'manager') {
    document.getElementById('repSummaryPanel').classList.remove('hidden');
    document.getElementById('usersPanel').classList.remove('hidden');
    document.getElementById('filterRep').classList.remove('hidden');
    document.getElementById('repColHead').classList.remove('hidden');
    document.getElementById('addUserBtn').addEventListener('click', addUserModal);
    loadUsers();
  }

  document.getElementById('addLeadBtn').addEventListener('click', () => leadFormModal(null));
  document.getElementById('exportBtn').addEventListener('click', () => exportExcel());
  document.getElementById('reportBtn').addEventListener('click', reportModal);
  document.getElementById('filterStatus').addEventListener('change', loadLeads);
  document.getElementById('filterRep').addEventListener('change', loadLeads);
  document.getElementById('searchBox').addEventListener('input', () => loadLeads());
  document.getElementById('logoutBtn').addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST' });
    location.href = '/';
  });

  refreshAll();
  // light auto-refresh so the manager sees the team's updates live
  setInterval(refreshAll, 30000);
})();
