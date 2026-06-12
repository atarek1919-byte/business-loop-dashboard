// Business Loop — Real-estate leasing sales dashboard (cloud version, PostgreSQL)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = __dirname;
const IS_PROD = !!process.env.RENDER;

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
});
const q = (text, params) => pool.query(text, params);

const STATUS_AR = {
  new: 'جديد', contacted: 'تم الاتصال', followup: 'متابعة',
  negotiation: 'تفاوض', won: 'تم التعاقد', lost: 'ملغي',
};
const VALID_STATUS = Object.keys(STATUS_AR);
const VALID_ACTIVITY = ['call', 'meeting', 'visit', 'proposal', 'whatsapp', 'email', 'note', 'status'];

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
async function createUser(username, name, role, password) {
  const salt = crypto.randomBytes(16).toString('hex');
  await q('INSERT INTO users (username, name, role, pass_hash, salt) VALUES ($1,$2,$3,$4,$5)',
    [username.trim().toLowerCase(), name.trim(), role, hashPassword(password, salt), salt]);
}

async function initDb() {
  await q(`
    CREATE TABLE IF NOT EXISTS users (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      username text UNIQUE NOT NULL,
      name text NOT NULL,
      role text NOT NULL CHECK(role IN ('manager','sales')),
      pass_hash text NOT NULL,
      salt text NOT NULL,
      active integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token text PRIMARY KEY,
      user_id integer NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS leads (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      user_id integer NOT NULL,
      lead_date text NOT NULL DEFAULT '',
      source text NOT NULL DEFAULT '',
      project text NOT NULL DEFAULT '',
      lead_call text NOT NULL DEFAULT '',
      tenant_name text NOT NULL,
      phone text NOT NULL DEFAULT '',
      brand_name text NOT NULL DEFAULT '',
      category text NOT NULL DEFAULT '',
      area_m2 double precision NOT NULL DEFAULT 0,
      unit_no text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'new'
        CHECK(status IN ('new','contacted','followup','negotiation','won','lost')),
      visit text NOT NULL DEFAULT '',
      proposal text NOT NULL DEFAULT '',
      feedback text NOT NULL DEFAULT '',
      call1 text NOT NULL DEFAULT '', call1_date text NOT NULL DEFAULT '',
      call2 text NOT NULL DEFAULT '', call2_date text NOT NULL DEFAULT '',
      call3 text NOT NULL DEFAULT '', call3_date text NOT NULL DEFAULT '',
      meeting text NOT NULL DEFAULT '', meeting_date text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS activities (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      lead_id integer NOT NULL,
      user_id integer NOT NULL,
      type text NOT NULL CHECK(type IN ('call','meeting','visit','proposal','whatsapp','email','note','status')),
      outcome text NOT NULL DEFAULT '',
      notes text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  const { rows } = await q('SELECT COUNT(*)::int AS c FROM users');
  if (rows[0].c === 0) {
    await createUser('manager', 'المدير', 'manager', 'manager123');
    await createUser('sales1', 'سيلز 1', 'sales', '123456');
    await createUser('sales2', 'سيلز 2', 'sales', '123456');
    await createUser('sales3', 'سيلز 3', 'sales', '123456');
    console.log('Seeded accounts: manager/manager123 + sales1,sales2,sales3 (password: 123456)');
  }
}

// ---------- helpers ----------
function send(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) { reject(new Error('body too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch { reject(new Error('invalid json')); }
    });
    req.on('error', reject);
  });
}
async function getSessionUser(req) {
  const cookies = Object.fromEntries(
    (req.headers.cookie || '').split(';').map((p) => {
      const i = p.indexOf('=');
      return i === -1 ? [p.trim(), ''] : [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    })
  );
  if (!cookies.session) return null;
  const { rows } = await q(`
    SELECT u.id, u.username, u.name, u.role, u.active
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = $1 AND u.active = 1
  `, [cookies.session]);
  return rows[0] || null;
}
async function logActivity(leadId, userId, type, outcome, notes = '') {
  await q('INSERT INTO activities (lead_id, user_id, type, outcome, notes) VALUES ($1,$2,$3,$4,$5)',
    [leadId, userId, type, outcome || '', notes || '']);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const BLOCKED_FILES = new Set(['server.js', 'package.json', 'package-lock.json', 'README.md']);
function serveStatic(req, res, urlPath) {
  const file = urlPath === '/' ? '/index.html' : urlPath;
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR) || BLOCKED_FILES.has(path.basename(full)) || path.basename(full).startsWith('.')) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found');
  }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(data);
  });
}

// fields a lead form can set/update
const LEAD_FIELDS = [
  'lead_date', 'source', 'project', 'lead_call', 'tenant_name', 'phone', 'brand_name',
  'category', 'area_m2', 'unit_no', 'status', 'visit', 'proposal', 'feedback',
  'call1', 'call1_date', 'call2', 'call2_date', 'call3', 'call3_date', 'meeting', 'meeting_date',
];

// ---------- API ----------
async function handleApi(req, res, urlPath) {
  const method = req.method;

  // --- auth ---
  if (urlPath === '/api/login' && method === 'POST') {
    const { username, password } = await readBody(req);
    const { rows } = await q('SELECT * FROM users WHERE username = $1 AND active = 1',
      [String(username || '').trim().toLowerCase()]);
    const user = rows[0];
    if (!user || hashPassword(String(password || ''), user.salt) !== user.pass_hash) {
      return send(res, 401, { error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    await q('INSERT INTO sessions (token, user_id) VALUES ($1,$2)', [token, user.id]);
    return send(res, 200, { id: user.id, name: user.name, role: user.role }, {
      'Set-Cookie': `session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000${IS_PROD ? '; Secure' : ''}`,
    });
  }

  const me = await getSessionUser(req);
  if (!me) return send(res, 401, { error: 'غير مسجل الدخول' });

  if (urlPath === '/api/logout' && method === 'POST') {
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'session=; Path=/; Max-Age=0' });
  }
  if (urlPath === '/api/me' && method === 'GET') return send(res, 200, me);

  const url = new URL(req.url, 'http://x');

  // --- leads ---
  if (urlPath === '/api/leads' && method === 'GET') {
    const base = `
      SELECT l.*, u.name AS rep_name,
        (SELECT COUNT(*)::int FROM activities a WHERE a.lead_id = l.id) AS activity_count
      FROM leads l JOIN users u ON u.id = l.user_id`;
    let rows;
    if (me.role === 'manager') {
      const filterUser = url.searchParams.get('user_id');
      rows = filterUser
        ? (await q(base + ' WHERE l.user_id = $1 ORDER BY l.updated_at DESC', [Number(filterUser)])).rows
        : (await q(base + ' ORDER BY l.updated_at DESC')).rows;
    } else {
      rows = (await q(base + ' WHERE l.user_id = $1 ORDER BY l.updated_at DESC', [me.id])).rows;
    }
    return send(res, 200, rows);
  }

  if (urlPath === '/api/leads' && method === 'POST') {
    const b = await readBody(req);
    if (!b.tenant_name || !String(b.tenant_name).trim()) return send(res, 400, { error: 'اسم المستأجر مطلوب' });
    const status = VALID_STATUS.includes(b.status) ? b.status : 'new';
    const { rows } = await q(`
      INSERT INTO leads (user_id, lead_date, source, project, lead_call, tenant_name, phone,
        brand_name, category, area_m2, unit_no, status, visit, proposal, feedback,
        call1, call1_date, call2, call2_date, call3, call3_date, meeting, meeting_date)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
      RETURNING id
    `, [
      me.id,
      String(b.lead_date || '').trim() || new Date().toISOString().slice(0, 10),
      String(b.source || '').trim(), String(b.project || '').trim(), String(b.lead_call || '').trim(),
      String(b.tenant_name).trim(), String(b.phone || '').trim(), String(b.brand_name || '').trim(),
      String(b.category || '').trim(), Number(b.area_m2) || 0, String(b.unit_no || '').trim(),
      status, String(b.visit || '').trim(), String(b.proposal || '').trim(), String(b.feedback || '').trim(),
      String(b.call1 || '').trim(), String(b.call1_date || '').trim(),
      String(b.call2 || '').trim(), String(b.call2_date || '').trim(),
      String(b.call3 || '').trim(), String(b.call3_date || '').trim(),
      String(b.meeting || '').trim(), String(b.meeting_date || '').trim(),
    ]);
    return send(res, 201, { id: rows[0].id });
  }

  let m;
  if ((m = urlPath.match(/^\/api\/leads\/(\d+)$/)) && method === 'PUT') {
    const id = Number(m[1]);
    const lead = (await q('SELECT * FROM leads WHERE id = $1', [id])).rows[0];
    if (!lead) return send(res, 404, { error: 'الليد غير موجود' });
    if (me.role !== 'manager' && lead.user_id !== me.id) return send(res, 403, { error: 'غير مسموح' });
    const b = await readBody(req);

    const updated = { ...lead };
    for (const f of LEAD_FIELDS) {
      if (b[f] === undefined) continue;
      if (f === 'area_m2') updated[f] = Number(b[f]) || 0;
      else if (f === 'status') updated[f] = VALID_STATUS.includes(b[f]) ? b[f] : lead.status;
      else updated[f] = String(b[f]).trim();
    }
    if (!updated.tenant_name) return send(res, 400, { error: 'اسم المستأجر مطلوب' });

    const setSql = LEAD_FIELDS.map((f, i) => `${f}=$${i + 1}`).join(', ');
    await q(`UPDATE leads SET ${setSql}, updated_at=now() WHERE id=$${LEAD_FIELDS.length + 1}`,
      [...LEAD_FIELDS.map((f) => updated[f]), id]);

    // auto-log changes as activities so the feed and call counters stay accurate
    for (const [field, type, label] of [
      ['call1', 'call', 'المكالمة الأولى'], ['call2', 'call', 'المكالمة الثانية'], ['call3', 'call', 'المكالمة الثالثة'],
      ['meeting', 'meeting', 'ميتنج'], ['visit', 'visit', 'زيارة'], ['proposal', 'proposal', 'عرض'],
      ['feedback', 'note', 'فيدباك'],
    ]) {
      if (updated[field] && updated[field] !== lead[field]) {
        await logActivity(id, me.id, type, `${label}: ${updated[field]}`);
      }
    }
    if (updated.status !== lead.status) {
      await logActivity(id, me.id, 'status', `الحالة اتغيرت إلى «${STATUS_AR[updated.status]}»`);
    }
    return send(res, 200, { ok: true });
  }

  if ((m = urlPath.match(/^\/api\/leads\/(\d+)$/)) && method === 'DELETE') {
    if (me.role !== 'manager') return send(res, 403, { error: 'غير مسموح' });
    await q('DELETE FROM activities WHERE lead_id = $1', [Number(m[1])]);
    await q('DELETE FROM leads WHERE id = $1', [Number(m[1])]);
    return send(res, 200, { ok: true });
  }

  // quick call: fills the first empty call slot (1st → 2nd → 3rd)
  if ((m = urlPath.match(/^\/api\/leads\/(\d+)\/call$/)) && method === 'POST') {
    const id = Number(m[1]);
    const lead = (await q('SELECT * FROM leads WHERE id = $1', [id])).rows[0];
    if (!lead) return send(res, 404, { error: 'الليد غير موجود' });
    if (me.role !== 'manager' && lead.user_id !== me.id) return send(res, 403, { error: 'غير مسموح' });
    const b = await readBody(req);
    const note = String(b.note || '').trim();
    if (!note) return send(res, 400, { error: 'اكتب نتيجة المكالمة' });
    const today = new Date().toISOString().slice(0, 10);

    const slot = !lead.call1 ? 1 : !lead.call2 ? 2 : !lead.call3 ? 3 : null;
    if (slot) {
      await q(`UPDATE leads SET call${slot}=$1, call${slot}_date=$2, updated_at=now() WHERE id=$3`,
        [note, today, id]);
    } else {
      await q('UPDATE leads SET updated_at=now() WHERE id=$1', [id]);
    }
    await logActivity(id, me.id, 'call',
      slot ? `المكالمة ${['الأولى', 'الثانية', 'الثالثة'][slot - 1]}: ${note}` : `مكالمة إضافية: ${note}`);
    if (lead.status === 'new') {
      await q("UPDATE leads SET status='contacted' WHERE id=$1", [id]);
    }
    return send(res, 200, { ok: true, slot });
  }

  // --- activities ---
  if ((m = urlPath.match(/^\/api\/leads\/(\d+)\/activities$/))) {
    const id = Number(m[1]);
    const lead = (await q('SELECT * FROM leads WHERE id = $1', [id])).rows[0];
    if (!lead) return send(res, 404, { error: 'الليد غير موجود' });
    if (me.role !== 'manager' && lead.user_id !== me.id) return send(res, 403, { error: 'غير مسموح' });

    if (method === 'GET') {
      return send(res, 200, (await q(`
        SELECT a.*, u.name AS user_name FROM activities a
        JOIN users u ON u.id = a.user_id
        WHERE a.lead_id = $1 ORDER BY a.created_at DESC
      `, [id])).rows);
    }
    if (method === 'POST') {
      const b = await readBody(req);
      const type = VALID_ACTIVITY.includes(b.type) ? b.type : 'note';
      await logActivity(id, me.id, type, String(b.outcome || '').trim(), String(b.notes || '').trim());
      if (type === 'call' && lead.status === 'new') {
        await q("UPDATE leads SET status='contacted', updated_at=now() WHERE id=$1", [id]);
      }
      return send(res, 201, { ok: true });
    }
  }

  if (urlPath === '/api/activities/recent' && method === 'GET') {
    const base = `
      SELECT a.*, u.name AS user_name, l.tenant_name, l.brand_name FROM activities a
      JOIN users u ON u.id = a.user_id JOIN leads l ON l.id = a.lead_id`;
    const rows = me.role === 'manager'
      ? (await q(base + ' ORDER BY a.created_at DESC LIMIT 30')).rows
      : (await q(base + ' WHERE a.user_id = $1 ORDER BY a.created_at DESC LIMIT 30', [me.id])).rows;
    return send(res, 200, rows);
  }

  // --- summary ---
  if (urlPath === '/api/summary' && method === 'GET') {
    const perRep = (await q(`
      SELECT u.id, u.name, u.active,
        (SELECT COUNT(*)::int FROM leads l WHERE l.user_id = u.id) AS total_leads,
        (SELECT COUNT(*)::int FROM activities a WHERE a.user_id = u.id AND a.type = 'call') AS total_calls,
        (SELECT COUNT(*)::int FROM activities a WHERE a.user_id = u.id AND a.type = 'call'
           AND a.created_at::date = CURRENT_DATE) AS calls_today,
        (SELECT COUNT(*)::int FROM leads l WHERE l.user_id = u.id AND l.visit != '') AS visits,
        (SELECT COUNT(*)::int FROM leads l WHERE l.user_id = u.id AND l.proposal != '') AS proposals,
        (SELECT COUNT(*)::int FROM leads l WHERE l.user_id = u.id AND l.meeting != '') AS meetings,
        (SELECT COUNT(*)::int FROM leads l WHERE l.user_id = u.id AND l.status = 'won') AS won,
        (SELECT COUNT(*)::int FROM leads l WHERE l.user_id = u.id AND l.status = 'lost') AS lost,
        (SELECT COUNT(*)::int FROM leads l WHERE l.user_id = u.id
           AND l.status IN ('new','contacted','followup','negotiation')) AS in_progress,
        (SELECT COALESCE(SUM(l.area_m2),0)::float8 FROM leads l WHERE l.user_id = u.id AND l.status = 'won') AS leased_area,
        (SELECT MAX(a.created_at) FROM activities a WHERE a.user_id = u.id) AS last_activity
      FROM users u WHERE u.role = 'sales' ORDER BY won DESC, total_calls DESC
    `)).rows;
    if (me.role === 'manager') return send(res, 200, perRep);
    return send(res, 200, perRep.filter((r) => r.id === me.id));
  }

  // --- export to Excel (CSV) ---
  if (urlPath === '/api/export.csv' && method === 'GET') {
    const p = url.searchParams;
    const where = [];
    const params = [];
    const add = (sql, val) => { params.push(val); where.push(sql.replace('$N', '$' + params.length)); };
    if (me.role === 'manager') {
      if (p.get('user_id')) add('l.user_id = $N', Number(p.get('user_id')));
    } else {
      add('l.user_id = $N', me.id);
    }
    if (p.get('status') && VALID_STATUS.includes(p.get('status'))) add('l.status = $N', p.get('status'));
    if (p.get('from')) add('l.lead_date >= $N', p.get('from'));
    if (p.get('to')) add('l.lead_date <= $N', p.get('to'));
    const rows = (await q(`
      SELECT l.*, u.name AS rep_name FROM leads l JOIN users u ON u.id = l.user_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY l.lead_date DESC, l.id DESC
    `, params)).rows;
    const cell = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const header = ['التاريخ', 'المصدر', 'المشروع', 'السيلز', 'Lead Call', 'اسم المستأجر', 'التليفون',
      'اسم البراند', 'الكاتيجوري', 'المساحة م2', 'رقم الوحدة', 'الحالة', 'الزيارة', 'العرض', 'الفيدباك',
      '1st Call', 'تاريخ 1st Call', '2nd Call', 'تاريخ 2nd Call', '3rd Call', 'تاريخ 3rd Call', 'الميتنج', 'تاريخ الميتنج'];
    const lines = rows.map((l) => [l.lead_date, l.source, l.project, l.rep_name, l.lead_call, l.tenant_name,
      l.phone, l.brand_name, l.category, l.area_m2 || '', l.unit_no, STATUS_AR[l.status], l.visit, l.proposal,
      l.feedback, l.call1, l.call1_date, l.call2, l.call2_date, l.call3, l.call3_date, l.meeting, l.meeting_date,
    ].map(cell).join(','));
    const csv = '﻿' + 'sep=,\r\n' + header.map(cell).join(',') + '\r\n' + lines.join('\r\n');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="business-loop-leads-${new Date().toISOString().slice(0, 10)}.csv"`,
    });
    return res.end(csv);
  }

  // --- period report ---
  if (urlPath === '/api/report' && method === 'GET') {
    const from = url.searchParams.get('from') || '0001-01-01';
    const to = url.searchParams.get('to') || '9999-12-31';
    const repWhere = me.role === 'manager' ? '' : 'AND u.id = $3';
    const repParams = me.role === 'manager' ? [from, to] : [from, to, me.id];
    const perRep = (await q(`
      SELECT u.id, u.name,
        (SELECT COUNT(*)::int FROM leads l WHERE l.user_id = u.id AND l.lead_date BETWEEN $1 AND $2) AS new_leads,
        (SELECT COUNT(*)::int FROM activities a WHERE a.user_id = u.id AND a.type = 'call'
           AND a.created_at::date BETWEEN $1::date AND $2::date) AS calls,
        (SELECT COUNT(*)::int FROM activities a WHERE a.user_id = u.id AND a.type = 'visit'
           AND a.created_at::date BETWEEN $1::date AND $2::date) AS visits,
        (SELECT COUNT(*)::int FROM activities a WHERE a.user_id = u.id AND a.type = 'meeting'
           AND a.created_at::date BETWEEN $1::date AND $2::date) AS meetings,
        (SELECT COUNT(*)::int FROM activities a WHERE a.user_id = u.id AND a.type = 'proposal'
           AND a.created_at::date BETWEEN $1::date AND $2::date) AS proposals,
        (SELECT COUNT(*)::int FROM leads l WHERE l.user_id = u.id AND l.status = 'won'
           AND l.updated_at::date BETWEEN $1::date AND $2::date) AS won_deals,
        (SELECT COALESCE(SUM(l.area_m2),0)::float8 FROM leads l WHERE l.user_id = u.id AND l.status = 'won'
           AND l.updated_at::date BETWEEN $1::date AND $2::date) AS won_area
      FROM users u WHERE u.role = 'sales' ${repWhere} ORDER BY won_deals DESC, calls DESC
    `, repParams)).rows;

    const scopeWhere = me.role === 'manager' ? '' : 'AND l.user_id = $3';
    const scopeParams = me.role === 'manager' ? [from, to] : [from, to, me.id];
    const statusBreakdown = (await q(`
      SELECT status, COUNT(*)::int AS c FROM leads l
      WHERE l.lead_date BETWEEN $1 AND $2 ${scopeWhere} GROUP BY status
    `, scopeParams)).rows;
    const wonList = (await q(`
      SELECT l.tenant_name, l.brand_name, l.project, l.unit_no, l.area_m2, l.category, u.name AS rep_name
      FROM leads l JOIN users u ON u.id = l.user_id
      WHERE l.status = 'won' AND l.updated_at::date BETWEEN $1::date AND $2::date ${scopeWhere}
      ORDER BY l.updated_at DESC
    `, scopeParams)).rows;
    return send(res, 200, { from, to, perRep, statusBreakdown, wonList });
  }

  // --- users (manager only) ---
  if (urlPath === '/api/users' && method === 'GET') {
    if (me.role !== 'manager') return send(res, 403, { error: 'غير مسموح' });
    return send(res, 200,
      (await q('SELECT id, username, name, role, active, created_at FROM users ORDER BY id')).rows);
  }
  if (urlPath === '/api/users' && method === 'POST') {
    if (me.role !== 'manager') return send(res, 403, { error: 'غير مسموح' });
    const b = await readBody(req);
    if (!b.username || !b.name || !b.password) return send(res, 400, { error: 'كل الحقول مطلوبة' });
    if (String(b.password).length < 6) return send(res, 400, { error: 'كلمة المرور لازم تكون 6 حروف على الأقل' });
    try {
      await createUser(String(b.username), String(b.name), b.role === 'manager' ? 'manager' : 'sales', String(b.password));
    } catch {
      return send(res, 400, { error: 'اسم المستخدم موجود بالفعل' });
    }
    return send(res, 201, { ok: true });
  }
  if ((m = urlPath.match(/^\/api\/users\/(\d+)$/)) && method === 'PUT') {
    if (me.role !== 'manager') return send(res, 403, { error: 'غير مسموح' });
    const id = Number(m[1]);
    const user = (await q('SELECT * FROM users WHERE id = $1', [id])).rows[0];
    if (!user) return send(res, 404, { error: 'المستخدم غير موجود' });
    const b = await readBody(req);
    if (b.name && String(b.name).trim()) {
      await q('UPDATE users SET name = $1 WHERE id = $2', [String(b.name).trim(), id]);
    }
    if (b.password) {
      if (String(b.password).length < 6) return send(res, 400, { error: 'كلمة المرور لازم تكون 6 حروف على الأقل' });
      const salt = crypto.randomBytes(16).toString('hex');
      await q('UPDATE users SET pass_hash = $1, salt = $2 WHERE id = $3',
        [hashPassword(String(b.password), salt), salt, id]);
      await q('DELETE FROM sessions WHERE user_id = $1', [id]);
    }
    if (b.active !== undefined && id !== me.id) {
      await q('UPDATE users SET active = $1 WHERE id = $2', [b.active ? 1 : 0, id]);
      if (!b.active) await q('DELETE FROM sessions WHERE user_id = $1', [id]);
    }
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  try {
    if (urlPath.startsWith('/api/')) await handleApi(req, res, urlPath);
    else serveStatic(req, res, urlPath);
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'خطأ في السيرفر' });
  }
});

initDb().then(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Business Loop dashboard running on port ${PORT}`);
  });
}).catch((e) => {
  console.error('DB init failed:', e);
  process.exit(1);
});
