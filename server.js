const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const sqlite3 = require('sqlite3').verbose();
const axios = require('axios');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const db = new sqlite3.Database('./database.db', (err) => {
    if (err) console.error('Baza xatosi:', err.message);
    else console.log('SQLite bazasiga muvaffaqiyatli ulandi.');
});

db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS subjects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE NOT NULL
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS students (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name TEXT NOT NULL,
        subject_id INTEGER,
        lesson_days TEXT NOT NULL,
        lesson_time TEXT NOT NULL,
        student_phone TEXT,
        parent_phone TEXT NOT NULL,
        FOREIGN KEY(subject_id) REFERENCES subjects(id)
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS attendance (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        status TEXT NOT NULL,
        UNIQUE(student_id, date),
        FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        month TEXT NOT NULL,
        paid INTEGER DEFAULT 0,
        UNIQUE(student_id, month),
        FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        sms_method TEXT DEFAULT 'eskiz',
        eskiz_email TEXT DEFAULT '',
        eskiz_password TEXT DEFAULT '',
        tg_bot_token TEXT DEFAULT '',
        tg_chat_id TEXT DEFAULT '',
        sms_template TEXT DEFAULT 'Hurmatli ota-ona! Farzandingiz {ism} bugun ({sana}) {fan} darsiga kelmadi.'
    )`);

    db.run(`INSERT OR IGNORE INTO settings (id) VALUES (1)`);
});

// Telegramdagi "Yuborish" tugmasi bosilganda telefonning SMS ilovasini tayyor raqam va matn bilan ochadi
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

app.get('/api/init', (req, res) => {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const today = new Date().toISOString().slice(0, 10);

    db.all('SELECT * FROM subjects ORDER BY name', (err, subjects) => {
        db.all(`SELECT s.*, sub.name as subject_name 
                FROM students s 
                LEFT JOIN subjects sub ON s.subject_id = sub.id 
                ORDER BY s.id DESC`, (err, students) => {
            db.all('SELECT * FROM attendance WHERE date = ?', [today], (err, todayAttendance) => {
                db.all('SELECT * FROM payments WHERE month = ?', [currentMonth], (err, payments) => {
                    db.get('SELECT * FROM settings WHERE id = 1', (err, settings) => {
                        res.json({ subjects, students, todayAttendance, payments, settings });
                    });
                });
            });
        });
    });
});

app.post('/api/subjects', (req, res) => {
    const { name } = req.body;
    db.run('INSERT INTO subjects (name) VALUES (?)', [name.trim()], function (err) {
        if (err) return res.status(400).json({ error: 'Bu fan allaqachon mavjud' });
        io.emit('sync_data');
        res.json({ id: this.lastID, name });
    });
});

app.post('/api/students', (req, res) => {
    const { full_name, subject_id, lesson_days, lesson_time, student_phone, parent_phone } = req.body;
    db.run(
        `INSERT INTO students (full_name, subject_id, lesson_days, lesson_time, student_phone, parent_phone) 
         VALUES (?, ?, ?, ?, ?, ?)`,
        [full_name, subject_id, lesson_days, lesson_time, student_phone, parent_phone],
        function (err) {
            if (err) return res.status(500).json({ error: err.message });
            io.emit('sync_data');
            res.json({ id: this.lastID });
        }
    );
});

app.put('/api/students/:id', (req, res) => {
    const { full_name, subject_id, lesson_days, lesson_time, student_phone, parent_phone } = req.body;
    db.run(
        `UPDATE students SET full_name=?, subject_id=?, lesson_days=?, lesson_time=?, student_phone=?, parent_phone=? WHERE id=?`,
        [full_name, subject_id, lesson_days, lesson_time, student_phone, parent_phone, req.params.id],
        function (err) {
            if (err) return res.status(500).json({ error: err.message });
            io.emit('sync_data');
            res.json({ success: true });
        }
    );
});

app.delete('/api/students/:id', (req, res) => {
    db.run('DELETE FROM students WHERE id = ?', [req.params.id], (err) => {
        if (err) return res.status(500).json({ error: err.message });
        io.emit('sync_data');
        res.json({ success: true });
    });
});

app.post('/api/attendance', (req, res) => {
    const { student_id, date, status } = req.body;
    const host = req.get('host');
    const proto = req.headers['x-forwarded-proto'] || req.protocol;
    const currentUrl = `${proto}://${host}`;

    db.run(
        `INSERT INTO attendance (student_id, date, status) VALUES (?, ?, ?)
         ON CONFLICT(student_id, date) DO UPDATE SET status=excluded.status`,
        [student_id, date, status],
        function (err) {
            if (err) return res.status(500).json({ error: err.message });

            io.emit('sync_data');

            if (status === 'kelmadi') {
                db.get(
                    `SELECT s.*, sub.name as subject_name FROM students s 
                     LEFT JOIN subjects sub ON s.subject_id = sub.id WHERE s.id = ?`,
                    [student_id],
                    (err, student) => {
                        db.get('SELECT * FROM settings WHERE id = 1', async (err, settings) => {
                            if (!student || !settings) return;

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

                            res.json({ success: true, sms: smsResult });
                        });
                    }
                );
            } else {
                res.json({ success: true });
            }
        }
    );
});

app.post('/api/payments', (req, res) => {
    const { student_id, month, paid } = req.body;
    db.run(
        `INSERT INTO payments (student_id, month, paid) VALUES (?, ?, ?)
         ON CONFLICT(student_id, month) DO UPDATE SET paid=excluded.paid`,
        [student_id, month, paid ? 1 : 0],
        (err) => {
            if (err) return res.status(500).json({ error: err.message });
            io.emit('sync_data');
            res.json({ success: true });
        }
    );
});

app.get('/api/reports/:student_id', (req, res) => {
    const month = req.query.month || new Date().toISOString().slice(0, 7);
    db.all(
        `SELECT date, status FROM attendance 
         WHERE student_id = ? AND date LIKE ? ORDER BY date ASC`,
        [req.params.student_id, `${month}%`],
        (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            const missed = rows.filter(r => r.status === 'kelmadi').map(r => r.date);
            const attended = rows.filter(r => r.status === 'keldi').length;
            res.json({ month, attendedCount: attended, missedCount: missed.length, missedDates: missed });
        }
    );
});

app.post('/api/settings', (req, res) => {
    const { sms_method, eskiz_email, eskiz_password, tg_bot_token, tg_chat_id, sms_template } = req.body;
    db.run(
        `UPDATE settings SET sms_method=?, eskiz_email=?, eskiz_password=?, tg_bot_token=?, tg_chat_id=?, sms_template=? WHERE id=1`,
        [sms_method, eskiz_email, eskiz_password, tg_bot_token, tg_chat_id, sms_template],
        (err) => {
            if (err) return res.status(500).json({ error: err.message });
            io.emit('sync_data');
            res.json({ success: true });
        }
    );
});

fs.watch(path.join(__dirname, 'public'), () => {
    io.emit('code_updated');
});

io.on('connection', (socket) => {
    socket.emit('server_ready');
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Platforma ishga tushdi: http://localhost:${PORT}`);
});