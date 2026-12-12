let subjects = [];
let students = [];
let todayAttendance = [];
let payments = [];
let settings = {};

document.addEventListener('DOMContentLoaded', () => {
    const today = new Date().toISOString().split('T')[0];
    document.getElementById('attendanceDate').value = today;
    document.getElementById('reportMonth').value = today.slice(0, 7);
    document.getElementById('stStartDate').value = today;

    if (localStorage.getItem('educrm_token')) {
        loadAllData();
    }
});

function showTab(tabId, btn) {
    document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
    document.getElementById(tabId).classList.add('active');
    btn.classList.add('active');
    if (tabId === 'reports-tab') renderReportsList();
}

function showToast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 3000);
}

async function loadAllData() {
    try {
        const res = await fetch('/api/init');
        if (!res.ok) return;
        const data = await res.json();

        subjects = data.subjects || [];
        students = data.students || [];
        todayAttendance = data.todayAttendance || [];
        payments = data.payments || [];
        settings = data.settings || {};

        renderSubjects();
        renderStudentsTable();
        renderAttendanceTable();
        fillSettingsForm();
    } catch (err) {
        console.error('Yuklash xatosi:', err);
    }
}

function renderSubjects() {
    const list = document.getElementById('subjectsList');
    const stSelect = document.getElementById('stSubject');
    const filterSelect = document.getElementById('filterSubject');

    list.innerHTML = subjects.map(s => `<span class="tag">📚 ${s.name}</span>`).join('');

    if (subjects.length === 0) {
        stSelect.innerHTML = `<option value="">Avval fan qo'shing</option>`;
    } else {
        stSelect.innerHTML = subjects.map(s => `<option value="${s.id}">${s.name}</option>`).join('');
    }

    filterSelect.innerHTML = `<option value="all">Barcha fanlar</option>` +
        subjects.map(s => `<option value="${s.id}">${s.name}</option>`).join('');
}

async function addSubject() {
    const input = document.getElementById('newSubjectName');
    const name = input.value.trim();
    if (!name) return showToast("Fan nomini kiriting!");

    const res = await fetch('/api/subjects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
    });
    const data = await res.json();

    if (!res.ok) {
        showToast(data.error || "Xatolik yuz berdi");
        return;
    }

    input.value = '';
    showToast("Fan muvaffaqiyatli qo'shildi!");
    await loadAllData();
}

async function saveStudent(e) {
    e.preventDefault();
    const id = document.getElementById('editStudentId').value;
    const subjectId = document.getElementById('stSubject').value;

    if (!subjectId) {
        showToast("Avval fan qo'shing va tanlang!");
        return;
    }

    const payload = {
        full_name: document.getElementById('stName').value.trim(),
        subject_id: Number(subjectId),
        lesson_days: document.getElementById('stDays').value.trim(),
        lesson_time: document.getElementById('stTime').value,
        student_phone: document.getElementById('stPhone').value.trim(),
        parent_phone: document.getElementById('stParentPhone').value.trim(),
        start_date: document.getElementById('stStartDate').value
    };

    const url = id ? `/api/students/${id}` : '/api/students';
    const method = id ? 'PUT' : 'POST';

    const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });

    if (res.ok) {
        showToast(id ? "O'quvchi yangilandi!" : "O'quvchi qo'shildi!");
        resetStudentForm();
        await loadAllData();
    } else {
        const err = await res.json();
        showToast(err.error || "Saqlashda xatolik");
    }
}

function resetStudentForm() {
    document.getElementById('studentForm').reset();
    document.getElementById('editStudentId').value = '';
    document.getElementById('stStartDate').value = new Date().toISOString().split('T')[0];
    document.getElementById('saveStudentBtn').textContent = "O'quvchini saqlash";
    document.getElementById('cancelEditBtn').classList.add('hidden');
}

function editStudent(id) {
    const st = students.find(s => Number(s.id) === Number(id));
    if (!st) return;
    document.getElementById('editStudentId').value = st.id;
    document.getElementById('stName').value = st.full_name;
    document.getElementById('stSubject').value = st.subject_id || '';
    document.getElementById('stDays').value = st.lesson_days;
    document.getElementById('stTime').value = st.lesson_time;
    document.getElementById('stPhone').value = st.student_phone || '';
    document.getElementById('stParentPhone').value = st.parent_phone;
    document.getElementById('stStartDate').value = st.start_date || '';
    document.getElementById('saveStudentBtn').textContent = "O'zgarishlarni saqlash";
    document.getElementById('cancelEditBtn').classList.remove('hidden');
}

async function deleteStudent(id) {
    if (!confirm("O'quvchini o'chirmoqchimisiz?")) return;
    const res = await fetch(`/api/students/${id}`, { method: 'DELETE' });
    if (res.ok) {
        showToast("O'quvchi o'chirildi");
        await loadAllData();
    }
}

function renderStudentsTable() {
    const tbody = document.getElementById('studentsTableBody');
    tbody.innerHTML = students.map(st => `
        <tr>
            <td><b>${st.full_name}</b></td>
            <td>${st.subject_name || '-'}</td>
            <td>${st.start_date || '-'}</td>
            <td>${st.lesson_days}</td>
            <td>${st.lesson_time}</td>
            <td>${st.student_phone || '-'}</td>
            <td>${st.parent_phone}</td>
            <td>
                <button type="button" onclick="editStudent(${st.id})">✏️</button>
                <button type="button" onclick="deleteStudent(${st.id})">🗑️</button>
            </td>
        </tr>
    `).join('');
}

function renderAttendanceTable() {
    const filter = document.getElementById('filterSubject').value;
    const filtered = filter === 'all'
        ? students
        : students.filter(s => String(s.subject_id) === String(filter));

    const tbody = document.getElementById('attendanceTableBody');
    tbody.innerHTML = filtered.map(st => {
        const att = todayAttendance.find(a => Number(a.student_id) === Number(st.id));
        const status = att ? att.status : '';
        const pay = payments.find(p => Number(p.student_id) === Number(st.id));
        const isPaid = pay && Number(pay.paid) === 1;

        return `
            <tr>
                <td>
                    <b>${st.full_name}</b>
                    ${st.start_date ? `<br><small style="color:#64748b;">Boshlagan: ${st.start_date}</small>` : ''}
                </td>
                <td>${st.subject_name || '-'}</td>
                <td>${st.lesson_days} | ${st.lesson_time}</td>
                <td>${st.parent_phone}</td>
                <td>
                    <button type="button" class="btn-present ${status === 'keldi' ? 'active' : ''}" onclick="markAttendance(${st.id}, 'keldi')">✅ Keldi</button>
                    <button type="button" class="btn-absent ${status === 'kelmadi' ? 'active' : ''}" onclick="markAttendance(${st.id}, 'kelmadi')">❌ Kelmadi</button>
                </td>
                <td>
                    <button type="button" class="${isPaid ? 'btn-paid' : 'btn-unpaid'}" onclick="togglePayment(${st.id}, ${!isPaid})">
                        ${isPaid ? "✅ To'langan" : "⏳ To'lanmagan"}
                    </button>
                </td>
            </tr>
        `;
    }).join('');
}

async function markAttendance(studentId, status) {
    const date = document.getElementById('attendanceDate').value;
    const res = await fetch('/api/attendance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ student_id: studentId, date, status })
    });
    const data = await res.json();

    if (res.ok) {
        if (status === 'kelmadi') {
            showToast(data.sms && data.sms.success ? "Kelmadi belgilandi va xabar yuborildi!" : "Kelmadi belgilandi!");
        } else {
            showToast("Keldi belgilandi!");
        }
        await loadAllData();
    }
}

async function togglePayment(studentId, paid) {
    const month = document.getElementById('attendanceDate').value.slice(0, 7);
    const res = await fetch('/api/payments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ student_id: studentId, month, paid })
    });
    if (res.ok) {
        showToast("To'lov holati saqlandi!");
        await loadAllData();
    }
}

async function renderReportsList() {
    const month = document.getElementById('reportMonth').value;
    const tbody = document.getElementById('reportsTableBody');
    tbody.innerHTML = '<tr><td colspan="5">Yuklanmoqda...</td></tr>';

    const rowsHtml = await Promise.all(students.map(async st => {
        const res = await fetch(`/api/reports/${st.id}?month=${month}`);
        const rep = res.ok ? await res.json() : { attendedCount: 0, missedCount: 0, missedDates: [] };
        return `
            <tr>
                <td><b>${st.full_name}</b></td>
                <td>${st.subject_name || '-'}</td>
                <td>${rep.attendedCount} kun</td>
                <td>${rep.missedCount} kun</td>
                <td>${(rep.missedDates || []).join(', ') || '-'}</td>
            </tr>
        `;
    }));

    tbody.innerHTML = rowsHtml.join('');
}

function fillSettingsForm() {
    if (!settings) return;
    const method = settings.sms_method || 'telegram';
    const radio = document.querySelector(`input[name="smsMethod"][value="${method}"]`);
    if (radio) radio.checked = true;
    toggleSmsFields();

    document.getElementById('eskizEmail').value = settings.eskiz_email || '';
    document.getElementById('eskizPassword').value = settings.eskiz_password || '';
    document.getElementById('tgBotToken').value = settings.tg_bot_token || '';
    document.getElementById('tgChatId').value = settings.tg_chat_id || '';
    document.getElementById('smsTemplate').value = settings.sms_template || 'Hurmatli ota-ona! Farzandingiz {ism} bugun ({sana}) {fan} darsiga kelmadi.';
}

function toggleSmsFields() {
    const checked = document.querySelector('input[name="smsMethod"]:checked');
    const method = checked ? checked.value : 'telegram';
    document.getElementById('eskizFields').classList.toggle('hidden', method !== 'eskiz');
    document.getElementById('telegramFields').classList.toggle('hidden', method !== 'telegram');
}

async function saveSettings(e) {
    e.preventDefault();
    const payload = {
        sms_method: document.querySelector('input[name="smsMethod"]:checked').value,
        eskiz_email: document.getElementById('eskizEmail').value.trim(),
        eskiz_password: document.getElementById('eskizPassword').value.trim(),
        tg_bot_token: document.getElementById('tgBotToken').value.trim(),
        tg_chat_id: document.getElementById('tgChatId').value.trim(),
        sms_template: document.getElementById('smsTemplate').value
    };

    const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });

    if (res.ok) {
        showToast("Sozlamalar saqlandi!");
    }
}
