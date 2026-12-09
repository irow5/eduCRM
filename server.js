const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { createClient } = require('@libsql/client');
const axios = require('axios');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());

// Super Admin paroli (Render Environment'da ADMIN_SECRET orqali o'zgartirish mumkin)
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'admin2026';

// Bulutli Turso bazasiga ulanish
const db = createClient({
  url: process.env.TURSO_DATABASE_URL || 'file:database.db',
  authToken: process.env.TURSO_AUTH_TOKEN || undefined
});

function hashPassword(password) {
  return crypto.createHash('sha256').update(String(password)).digest('hex');
}

// Baza jadvallarini yaratish
async function initDB() {
  await db.execute(`CREATE TABLE IF NOT EXISTS centers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    center_name TEXT NOT NULL,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    status TEXT DEFAULT 'pending',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);

  // Eski bazada status ustuni bo'lmasa, avtomatik qo'shish va mavjud markazlarni tasdiqlash
  try {
    await db.execute(`ALTER TABLE centers ADD COLUMN status TEXT DEFAULT 'approved'`);
  } catch (e) {
    // Ustun allaqachon mavjud bo'lsa e'tibor bermaymiz
  }

  await db.execute(`CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    center_id INTEGER NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);

  await db.execute(`CREATE TABLE IF NOT EXISTS subjects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    center_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    UNIQUE(center_id, name)
  )`);

  await db.execute(`CREATE TABLE IF NOT EXISTS students (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    center_id INTEGER NOT NULL,
    full_name TEXT NOT NULL,
    subject_id INTEGER,
    lesson_days TEXT NOT NULL,
    lesson_time TEXT NOT NULL,
    student_phone TEXT,
    parent_phone TEXT NOT NULL
  )`);

  await db.execute(`CREATE TABLE IF NOT EXISTS attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    center_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    status TEXT NOT NULL,
    UNIQUE(student_id, date)
  )`);

  await db.execute(`CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    center_id INTEGER NOT NULL,
    student_id INTEGER NOT NULL,
    month TEXT NOT NULL,
    paid INTEGER DEFAULT 0,
    UNIQUE(student_id, month)
  )`);

  await db.execute(`CREATE TABLE IF NOT EXISTS settings (
    center_id INTEGER PRIMARY KEY,
    sms_method TEXT DEFAULT 'telegram',
    eskiz_email TEXT DEFAULT '',
    eskiz_password TEXT DEFAULT '',
    tg_bot_token TEXT DEFAULT '',
    tg_chat_id TEXT DEFAULT '',
    sms_template TEXT DEFAULT 'Hurmatli ota-ona! Farzandingiz {ism} bugun ({sana}) {fan} darsiga kelmadi.'
  )`);

  console.log('Bulutli SQLite bazasiga muvaffaqiyatli ulandi.');
}

initDB().catch(err => console.error('Baza xatosi:', err));

// --- AVTORIZATSIYA (KIRISH VA RO'YXATDAN O'TISH) ---

app.post('/api/auth/register', async (req, res) => {
  try {
    const { center_name, username, password } = req.body;
    if (!center_name || !username || !password) {
      return res.status(400).json({ error: 'Barcha maydonlarni to‘ldiring' });
    }

    const cleanUser = username.trim().toLowerCase();
    const existing = await db.execute({
      sql: 'SELECT id FROM centers WHERE username = ?',
      args: [cleanUser]
    });

    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'Bu login band, boshqa login tanlang' });
    }

    // Yangi markaz 'pending' (tasdiqlash kutilmoqda) holatida yaratiladi
    const insertRes = await db.execute({
      sql: `INSERT INTO centers (center_name, username, password_hash, status) VALUES (?, ?, ?, 'pending')`,
      args: [center_name.trim(), cleanUser, hashPassword(password)]
    });

    const centerId = Number(insertRes.lastInsertRowid);
    await db.execute({
      sql: 'INSERT OR IGNORE INTO settings (center_id) VALUES (?)',
      args: [centerId]
    });

    res.json({
      success: true,
      pending: true,
      message: "Ro'yxatdan o'tish so'rovingiz yuborildi! Platforma egasi tasdiqlaganidan so'ng tizimga kira olasiz."
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const cleanUser = String(username || '').trim().toLowerCase();

    const result = await db.execute({
      sql: 'SELECT * FROM centers WHERE username = ? AND password_hash = ?',
      args: [cleanUser, hashPassword(password || '')]
    });

    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Login yoki parol noto‘g‘ri' });
    }

    const center = result.rows[0];

    if (center.status === 'pending') {
      return res.status(403).json({ error: "Hisobingiz hali tasdiqlanmagan. Administrator ruxsat berishini kuting." });
    }

    if (center.status === 'blocked') {
      return res.status(403).json({ error: "Sizning hisobingiz administrator tomonidan bloklangan." });
    }

    const token = crypto.randomBytes(24).toString('hex');
    await db.execute({
      sql: 'INSERT INTO sessions (token, center_id) VALUES (?, ?)',
      args: [token, center.id]
    });

    res.json({ success: true, token, center_name: center.center_name });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- SUPER ADMIN API VA BOSHQARUV PANELI ---

function requireSuperAdmin(req, res, next) {
  const secret = req.headers['x-admin-secret'];
  if (secret !== ADMIN_SECRET) {
    return res.status(401).json({ error: 'Admin paroli noto‘g‘ri!' });
  }
  next();
}

app.get('/api/superadmin/centers', requireSuperAdmin, async (req, res) => {
  try {
    const rows = await db.execute(`
      SELECT id, center_name, username, COALESCE(status, 'approved') as status, created_at 
      FROM centers ORDER BY id DESC
    `);
    res.json(rows.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/superadmin/centers/:id/status', requireSuperAdmin, async (req, res) => {
  try {
    const { status } = req.body; // 'approved', 'pending', 'blocked'
    await db.execute({
      sql: 'UPDATE centers SET status = ? WHERE id = ?',
      args: [status, req.params.id]
    });
    if (status !== 'approved') {
      await db.execute({
        sql: 'DELETE FROM sessions WHERE center_id = ?',
        args: [req.params.id]
      });
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/superadmin/centers/:id', requireSuperAdmin, async (req, res) => {
  try {
    const cid = req.params.id;
    await db.execute({ sql: 'DELETE FROM sessions WHERE center_id = ?', args: [cid] });
    await db.execute({ sql: 'DELETE FROM attendance WHERE center_id = ?', args: [cid] });
    await db.execute({ sql: 'DELETE FROM payments WHERE center_id = ?', args: [cid] });
    await db.execute({ sql: 'DELETE FROM students WHERE center_id = ?', args: [cid] });
    await db.execute({ sql: 'DELETE FROM subjects WHERE center_id = ?', args: [cid] });
    await db.execute({ sql: 'DELETE FROM settings WHERE center_id = ?', args: [cid] });
    await db.execute({ sql: 'DELETE FROM centers WHERE id = ?', args: [cid] });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Super Admin web sahifasi (/admin)
app.get('/admin', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="uz">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Super Admin — EduCRM Boshqaruvi</title>
  <style>
    body { font-family: sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 20px; }
    .box { max-width: 900px; margin: 0 auto; background: #1e293b; padding: 24px; border-radius: 14px; box-shadow: 0 10px 30px rgba(0,0,0,0.3); }
    h1 { margin-top: 0; color: #38bdf8; font-size: 22px; }
    .login-row { display: flex; gap: 10px; margin-bottom: 20px; }
    input { padding: 10px 14px; border-radius: 8px; border: 1px solid #334155; background: #0f172a; color: #fff; font-size: 14px; flex: 1; }
    button { padding: 10px 16px; border: none; border-radius: 8px; cursor: pointer; font-weight: 600; font-size: 13px; }
    .btn-blue { background: #2563eb; color: #fff; }
    .btn-green { background: #16a34a; color: #fff; }
    .btn-yellow { background: #d97706; color: #fff; }
    .btn-red { background: #dc2626; color: #fff; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; }
    th, td { text-align: left; padding: 12px; border-bottom: 1px solid #334155; font-size: 14px; }
    th { color: #94a3b8; }
    .badge { padding: 4px 10px; border-radius: 20px; font-size: 12px; font-weight: bold; }
    .pending { background: #fef08a; color: #854d0e; }
    .approved { background: #bbf7d0; color: #166534; }
    .blocked { background: #fecaca; color: #991b1b; }
  </style>
</head>
<body>
  <div class="box">
    <h1>🛡️ Super Admin — O'quv Markazlarini Tasdiqlash</h1>
    <div class="login-row">
      <input type="password" id="secretInp" placeholder="Admin parolini kiriting...">
      <button class="btn-blue" onclick="loadCenters()">Kirish / Yangilash</button>
    </div>
    <div id="tableWrap" style="display:none; overflow-x:auto;">
      <table>
        <thead>
          <tr>
            <th>ID</th>
            <th>O'quv markazi</th>
            <th>Login</th>
            <th>Holati</th>
            <th>Sana</th>
            <th>Boshqarish</th>
          </tr>
        </thead>
        <tbody id="centersBody"></tbody>
      </table>
    </div>
  </div>

  <script>
    const saved = localStorage.getItem('super_admin_secret');
    if (saved) {
      document.getElementById('secretInp').value = saved;
      loadCenters();
    }

    async function loadCenters() {
      const secret = document.getElementById('secretInp').value.trim();
      if (!secret) return alert('Parolni kiriting');
      const res = await fetch('/api/superadmin/centers', {
        headers: { 'x-admin-secret': secret }
      });
      if (!res.ok) return alert('Parol noto‘g‘ri!');
      localStorage.setItem('super_admin_secret', secret);
      const data = await res.json();
      document.getElementById('tableWrap').style.display = 'block';
      document.getElementById('centersBody').innerHTML = data.map(c => \`
        <tr>
          <td>\${c.id}</td>
          <td><b>\${c.center_name}</b></td>
          <td>\${c.username}</td>
          <td><span class="badge \${c.status}">\${c.status === 'pending' ? '⏳ Kutilmoqda' : c.status === 'approved' ? '✅ Tasdiqlangan' : '🚫 Bloklangan'}</span></td>
          <td>\${c.created_at || '-'}</td>
          <td style="display:flex; gap:6px; flex-wrap:wrap;">
            \${c.status !== 'approved' ? \`<button class="btn-green" onclick="setStatus(\${c.id}, 'approved')">✅ Tasdiqlash</button>\` : ''}
            \${c.status === 'approved' ? \`<button class="btn-yellow" onclick="setStatus(\${c.id}, 'blocked')">🚫 Bloklash</button>\` : ''}
            <button class="btn-red" onclick="delCenter(\${c.id})">🗑️</button>
          </td>
        </tr>
      \`).join('');
    }

    async function setStatus(id, status) {
      const secret = localStorage.getItem('super_admin_secret');
      await fetch('/api/superadmin/centers/' + id + '/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-secret': secret },
        body: JSON.stringify({ status })
      });
      loadCenters();
    }

    async function delCenter(id) {
      if (!confirm("Bu o'quv markazini va uning barcha o'quvchilarini o'chirmoqchimisiz?")) return;
      const secret = localStorage.getItem('super_admin_secret');
      await fetch('/api/superadmin/centers/' + id, {
        method: 'DELETE',
        headers: { 'x-admin-secret': secret }
      });
      loadCenters();
    }
  </script>
</body>
</html>`);
});

// Har bir API so'rovda qaysi o'quv markazi kirganini va tasdiqlanganini tekshirish
async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.replace('Bearer ', '').trim();
    if (!token) return res.status(401).json({ error: 'Tizimga kiring' });

    const sessionRes = await db.execute({
      sql: `SELECT s.center_id, c.center_name, COALESCE(c.status, 'approved') as status
            FROM sessions s
            JOIN centers c ON s.center_id = c.id
            WHERE s.token = ?`,
      args: [token]
    });

    if (sessionRes.rows.length === 0) {
      return res.status(401).json({ error: 'Sessiya tugagan, qayta kiring' });
    }

    if (sessionRes.rows[0].status !== 'approved') {
      return res.status(403).json({ error: 'Hisobingiz tasdiqlanmagan' });
    }

    req.centerId = Number(sessionRes.rows[0].center_id);
    req.centerName = sessionRes.rows[0].center_name;
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// --- TELEGRAM'DAGI "YUBORISH" TUGMASI UCHUN SMS REDIRECT SAHIFASI ---
app.get('/sms', (req, res) => {
  const phone = String(req.query.p || '').replace(/[^0-9+]/g, '');
  const text = String(req.query.m || '');
  const encoded = encodeURIComponent(text);

  res.send(`<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>SMS Yuborish</title>
</head>
<body style="font-family:sans-serif;text-align:center;padding-top:60px;">
  <p>SMS ilovasi ochilmoqda...</p>
  <a id="go" href="sms:${phone}&body=${encoded}" style="display:inline-block;padding:14px 28px;background:#007AFF;color:#fff;text-decoration:none;border-radius:10px;font-size:18px;">Yuborish</a>
  <script>
    var isAndroid = /Android/i.test(navigator.userAgent);
    var url = isAndroid ? "sms:${phone}?body=${encoded}" : "sms:${phone}&body=${encoded}";
    document.getElementById('go').href = url;
    window.location.replace(url);
  </script>
</body>
</html>`);
});

// Eskiz.uz orqali SMS
async function sendEskizSMS(phone, message, email, password) {
  try {
    const cleanPhone = phone.replace(/[^0-9]/g, '');
    const authRes = await axios.post('https://notify.eskiz.uz/api/auth/login', {
      email: email,
      password: password
    });
    const token = authRes.data.data.token;

    await axios.post('https://notify.eskiz.uz/api/message/sms/send', {
      mobile_phone: cleanPhone,
      message: message,
      from: '4546'
    }, {
      headers: { Authorization: `Bearer ${token}` }
    });
    return { success: true, method: 'Eskiz.uz' };
  } catch (error) {
    return { success: false, error: 'Eskiz.uz login/parol xato yoki balans yetarli emas' };
  }
}

// Telegram Bot orqali yuborish
async function sendTelegramSMS(phone, message, token, chatId, baseUrl) {
  try {
    let digits = String(phone).replace(/[^0-9]/g, '');
    if (digits.length === 9) digits = '998' + digits;
    const formattedPhone = digits ? `+${digits}` : phone;

    const text = `📲 **SMS XABARNOMA**\n📞 Kimga: ${formattedPhone}\n✉️ Matn: ${message}`;

    const payload = {
      chat_id: chatId,
      text: text,
      parse_mode: 'Markdown'
    };

    if (baseUrl && baseUrl.startsWith('https://')) {
      const btnUrl = `${baseUrl}/sms?p=${encodeURIComponent(formattedPhone)}&m=${encodeURIComponent(message)}`;
      payload.reply_markup = {
        inline_keyboard: [[
          { text: 'Yuborish', url: btnUrl }
        ]]
      };
    }

    await axios.post(`https://api.telegram.org/bot${token}/sendMessage`, payload);
    return { success: true, method: 'Telegram Bot' };
  } catch (error) {
    console.error('Telegram xatosi:', error.response?.data || error.message);
    return { success: false, error: 'Telegram Bot token yoki Chat ID noto‘g‘ri' };
  }
}

// --- ASOSIY CRM API YO'NALISHLARI ---

app.get('/api/init', requireAuth, async (req, res) => {
  try {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const today = new Date().toISOString().slice(0, 10);

    const [subjectsRes, studentsRes, attendanceRes, paymentsRes, settingsRes] = await Promise.all([
      db.execute({ sql: 'SELECT * FROM subjects WHERE center_id = ? ORDER BY name', args: [req.centerId] }),
      db.execute({
        sql: `SELECT s.*, sub.name as subject_name
              FROM students s
              LEFT JOIN subjects sub ON s.subject_id = sub.id
              WHERE s.center_id = ? ORDER BY s.id DESC`,
        args: [req.centerId]
      }),
      db.execute({ sql: 'SELECT * FROM attendance WHERE center_id = ? AND date = ?', args: [req.centerId, today] }),
      db.execute({ sql: 'SELECT * FROM payments WHERE center_id = ? AND month = ?', args: [req.centerId, currentMonth] }),
      db.execute({ sql: 'SELECT * FROM settings WHERE center_id = ?', args: [req.centerId] })
    ]);

    res.json({
      center_name: req.centerName,
      subjects: subjectsRes.rows,
      students: studentsRes.rows,
      todayAttendance: attendanceRes.rows,
      payments: paymentsRes.rows,
      settings: settingsRes.rows[0] || {}
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/subjects', requireAuth, async (req, res) => {
  try {
    const { name } = req.body;
    const result = await db.execute({
      sql: 'INSERT INTO subjects (center_id, name) VALUES (?, ?)',
      args: [req.centerId, name.trim()]
    });
    io.emit(`sync_data_${req.centerId}`);
    res.json({ id: Number(result.lastInsertRowid), name: name.trim() });
  } catch (err) {
    res.status(400).json({ error: 'Bu fan allaqachon mavjud' });
  }
});

app.post('/api/students', requireAuth, async (req, res) => {
  try {
    const { full_name, subject_id, lesson_days, lesson_time, student_phone, parent_phone } = req.body;
    const result = await db.execute({
      sql: `INSERT INTO students (center_id, full_name, subject_id, lesson_days, lesson_time, student_phone, parent_phone)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [req.centerId, full_name, subject_id, lesson_days, lesson_time, student_phone, parent_phone]
    });
    io.emit(`sync_data_${req.centerId}`);
    res.json({ id: Number(result.lastInsertRowid) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/students/:id', requireAuth, async (req, res) => {
  try {
    const { full_name, subject_id, lesson_days, lesson_time, student_phone, parent_phone } = req.body;
    await db.execute({
      sql: `UPDATE students SET full_name=?, subject_id=?, lesson_days=?, lesson_time=?, student_phone=?, parent_phone=?
            WHERE id=? AND center_id=?`,
      args: [full_name, subject_id, lesson_days, lesson_time, student_phone, parent_phone, req.params.id, req.centerId]
    });
    io.emit(`sync_data_${req.centerId}`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/students/:id', requireAuth, async (req, res) => {
  try {
    await db.execute({ sql: 'DELETE FROM attendance WHERE student_id = ? AND center_id = ?', args: [req.params.id, req.centerId] });
    await db.execute({ sql: 'DELETE FROM payments WHERE student_id = ? AND center_id = ?', args: [req.params.id, req.centerId] });
    await db.execute({ sql: 'DELETE FROM students WHERE id = ? AND center_id = ?', args: [req.params.id, req.centerId] });
    io.emit(`sync_data_${req.centerId}`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/attendance', requireAuth, async (req, res) => {
  try {
    const { student_id, date, status } = req.body;
    const host = req.get('host');
    const proto = req.headers['x-forwarded-proto'] || req.protocol;
    const currentUrl = `${proto}://${host}`;

    await db.execute({
      sql: `INSERT INTO attendance (center_id, student_id, date, status) VALUES (?, ?, ?, ?)
            ON CONFLICT(student_id, date) DO UPDATE SET status=excluded.status`,
      args: [req.centerId, student_id, date, status]
    });

    io.emit(`sync_data_${req.centerId}`);

    if (status === 'kelmadi') {
      const studentRes = await db.execute({
        sql: `SELECT s.*, sub.name as subject_name FROM students s
              LEFT JOIN subjects sub ON s.subject_id = sub.id
              WHERE s.id = ? AND s.center_id = ?`,
        args: [student_id, req.centerId]
      });

      const settingsRes = await db.execute({
        sql: 'SELECT * FROM settings WHERE center_id = ?',
        args: [req.centerId]
      });

      const student = studentRes.rows[0];
      const settings = settingsRes.rows[0];

      if (!student || !settings) return res.json({ success: true });

      const msg = settings.sms_template
        .replace('{ism}', student.full_name)
        .replace('{sana}', date)
        .replace('{fan}', student.subject_name || '');

      let smsResult;
      if (settings.sms_method === 'eskiz') {
        smsResult = await sendEskizSMS(student.parent_phone, msg, settings.eskiz_email, settings.eskiz_password);
      } else {
        smsResult = await sendTelegramSMS(student.parent_phone, msg, settings.tg_bot_token, settings.tg_chat_id, currentUrl);
      }

      return res.json({ success: true, sms: smsResult });
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/payments', requireAuth, async (req, res) => {
  try {
    const { student_id, month, paid } = req.body;
    await db.execute({
      sql: `INSERT INTO payments (center_id, student_id, month, paid) VALUES (?, ?, ?, ?)
            ON CONFLICT(student_id, month) DO UPDATE SET paid=excluded.paid`,
      args: [req.centerId, student_id, month, paid ? 1 : 0]
    });
    io.emit(`sync_data_${req.centerId}`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/reports/:student_id', requireAuth, async (req, res) => {
  try {
    const month = req.query.month || new Date().toISOString().slice(0, 7);
    const rowsRes = await db.execute({
      sql: `SELECT date, status FROM attendance
            WHERE center_id = ? AND student_id = ? AND date LIKE ? ORDER BY date ASC`,
      args: [req.centerId, req.params.student_id, `${month}%`]
    });
    const rows = rowsRes.rows;
    const missed = rows.filter(r => r.status === 'kelmadi').map(r => r.date);
    const attended = rows.filter(r => r.status === 'keldi').length;
    res.json({ month, attendedCount: attended, missedCount: missed.length, missedDates: missed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/settings', requireAuth, async (req, res) => {
  try {
    const { sms_method, eskiz_email, eskiz_password, tg_bot_token, tg_chat_id, sms_template } = req.body;
    await db.execute({
      sql: `UPDATE settings SET sms_method=?, eskiz_email=?, eskiz_password=?, tg_bot_token=?, tg_chat_id=?, sms_template=?
            WHERE center_id=?`,
      args: [sms_method, eskiz_email, eskiz_password, tg_bot_token, tg_chat_id, sms_template, req.centerId]
    });
    io.emit(`sync_data_${req.centerId}`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Kirish sahifasi va asosiy sayt uchun wrapper
app.get('/auth-helper.js', (req, res) => {
  res.type('application/javascript').send(`
    (function() {
      const token = localStorage.getItem('educrm_token');
      const centerName = localStorage.getItem('educrm_center') || "O'quv Markazi";

      const origFetch = window.fetch;
      window.fetch = function(url, options = {}) {
        if (typeof url === 'string' && url.startsWith('/api/') && !url.startsWith('/api/auth/') && !url.startsWith('/api/superadmin/')) {
          options.headers = Object.assign({}, options.headers, {
            'Authorization': 'Bearer ' + (localStorage.getItem('educrm_token') || '')
          });
        }
        return origFetch(url, options).then(res => {
          if ((res.status === 401 || res.status === 403) && typeof url === 'string' && !url.startsWith('/api/auth/') && !url.startsWith('/api/superadmin/')) {
            localStorage.removeItem('educrm_token');
            location.reload();
          }
          return res;
        });
      };

      window.logoutCenter = function() {
        localStorage.removeItem('educrm_token');
        localStorage.removeItem('educrm_center');
        location.reload();
      };

      window.addEventListener('DOMContentLoaded', () => {
        if (!token) {
          document.body.innerHTML = \`
            <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f1f5f9;font-family:sans-serif;padding:16px;">
              <div style="background:#fff;padding:28px;border-radius:16px;box-shadow:0 10px 25px rgba(0,0,0,0.08);width:100%;max-width:380px;">
                <h2 style="margin:0 0 6px;text-align:center;color:#1e293b;">🎓 eduCRM Tizimi</h2>
                <p id="authSub" style="margin:0 0 20px;text-align:center;color:#64748b;font-size:14px;">O'quv markazingiz hisobiga kiring</p>
                <div id="authErr" style="display:none;background:#fee2e2;color:#b91c1c;padding:10px;border-radius:8px;font-size:13px;margin-bottom:12px;"></div>
                <div id="authOk" style="display:none;background:#dcfce7;color:#166534;padding:10px;border-radius:8px;font-size:13px;margin-bottom:12px;"></div>
                <div id="centerField" style="display:none;margin-bottom:12px;">
                  <label style="display:block;font-size:13px;font-weight:600;margin-bottom:4px;">O'quv markazi nomi</label>
                  <input id="inpCenter" type="text" placeholder="Masalan: Registon O'quv Markazi" style="width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:8px;box-sizing:border-box;">
                </div>
                <div style="margin-bottom:12px;">
                  <label style="display:block;font-size:13px;font-weight:600;margin-bottom:4px;">Login</label>
                  <input id="inpUser" type="text" placeholder="Login kiriting" style="width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:8px;box-sizing:border-box;">
                </div>
                <div style="margin-bottom:18px;">
                  <label style="display:block;font-size:13px;font-weight:600;margin-bottom:4px;">Parol</label>
                  <input id="inpPass" type="password" placeholder="Parol kiriting" style="width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:8px;box-sizing:border-box;">
                </div>
                <button id="btnSubmit" style="width:100%;padding:12px;background:#2563eb;color:#fff;border:none;border-radius:8px;font-size:15px;font-weight:600;cursor:pointer;">Kirish</button>
                <p style="text-align:center;margin-top:16px;font-size:13px;color:#475569;">
                  <span id="toggleText">Yangi o'quv markazimisiz?</span>
                  <a href="#" id="btnToggle" style="color:#2563eb;font-weight:600;text-decoration:none;"> Ro'yxatdan o'tish</a>
                </p>
              </div>
            </div>\`;

          let isRegister = false;
          document.getElementById('btnToggle').onclick = (e) => {
            e.preventDefault();
            isRegister = !isRegister;
            document.getElementById('centerField').style.display = isRegister ? 'block' : 'none';
            document.getElementById('btnSubmit').textContent = isRegister ? "Ro'yxatdan o'tish" : "Kirish";
            document.getElementById('authSub').textContent = isRegister ? "Yangi o'quv markazi ochish" : "O'quv markazingiz hisobiga kiring";
            document.getElementById('toggleText').textContent = isRegister ? "Akkauntingiz bormi?" : "Yangi o'quv markazimisiz?";
            document.getElementById('btnToggle').textContent = isRegister ? " Kirish" : " Ro'yxatdan o'tish";
            document.getElementById('authErr').style.display = 'none';
            document.getElementById('authOk').style.display = 'none';
          };

          document.getElementById('btnSubmit').onclick = async () => {
            const errBox = document.getElementById('authErr');
            const okBox = document.getElementById('authOk');
            errBox.style.display = 'none';
            okBox.style.display = 'none';

            const payload = {
              center_name: document.getElementById('inpCenter').value,
              username: document.getElementById('inpUser').value,
              password: document.getElementById('inpPass').value
            };
            const endpoint = isRegister ? '/api/auth/register' : '/api/auth/login';
            const res = await origFetch(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (!res.ok) {
              errBox.textContent = data.error || 'Xatolik yuz berdi';
              errBox.style.display = 'block';
            } else if (data.pending) {
              okBox.textContent = data.message;
              okBox.style.display = 'block';
              document.getElementById('inpCenter').value = '';
              document.getElementById('inpUser').value = '';
              document.getElementById('inpPass').value = '';
            } else {
              localStorage.setItem('educrm_token', data.token);
              localStorage.setItem('educrm_center', data.center_name);
              location.reload();
            }
          };
        } else {
          const bar = document.createElement('div');
          bar.style.cssText = 'background:#1e293b;color:#fff;padding:8px 16px;display:flex;justify-content:space-between;align-items:center;font-family:sans-serif;font-size:13px;';
          bar.innerHTML = '<span>🏫 <b>' + centerName + '</b></span><button onclick="logoutCenter()" style="background:#ef4444;color:#fff;border:none;padding:5px 12px;border-radius:6px;cursor:pointer;font-size:12px;">Chiqish</button>';
          document.body.prepend(bar);
        }
      });
    })();
  `);
});

app.get('/', (req, res) => {
  const indexPath = path.join(__dirname, 'public', 'index.html');
  fs.readFile(indexPath, 'utf8', (err, html) => {
    if (err) return res.status(500).send('index.html topilmadi');
    const injected = html.replace('<head>', '<head><script src="/auth-helper.js"></script>');
    res.send(injected);
  });
});

app.use(express.static(path.join(__dirname, 'public')));

io.on('connection', (socket) => {
  socket.emit('server_ready');
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Platforma ishga tushdi: http://localhost:${PORT}`);
});
