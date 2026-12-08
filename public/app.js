const socket = io();

let state = {
    subjects: [],
    students: [],
    todayAttendance: [],
    payments: [],
    settings: {}
};

// Dastlabki sanalarni o'rnatish
document.getElementById('attendanceDate').value = new Date().toISOString().slice(0, 10);
document.getElementById('reportMonth').value = new Date().toISOString().slice(0, 7);

// Real-time sinxronizatsiya (Ma'lumot o'zgarganda)
socket.on('sync_data', () => {
    loadAllData(false);
});

// Kod yoki fayllar yangilanganda avtomatik sahifani yangilash (Ma'lumotlar bazada saqlanib qoladi)
socket.on('code_updated', () => {
    showToast("Yangi yangilanish aniqlandi! Sahifa yangilanmoqda...");
    setTimeout(() => window.location.reload(), 800);
});

let isFirstLoad = true;
socket.on('server_ready', () => {
    if (!isFirstLoad) {
        window.location.reload();
    }
    isFirstLoad = false;
});

function showToast(msg) {
    const toast = document.getElementById('toast');
    toast.innerText = msg;
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 3500);
}

function showTab(tabId, btn) {
    document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
    document.getElementById(tabId).classList.add('active');
    btn.classList.add('active');

    if (tabId === 'reports-tab') renderReportsList();
}

// Barcha ma'lumotlarni serverdan yuklash
async function loadAllData(updateInputs = true) {
    const res = await fetch('/api/init');
    state = await res.json();

    renderSubjects();
    renderStudentsTable();
    renderAttendanceTable();
    if (updateInputs) fillSettingsForm();
    if (document.getElementById('reports-tab').classList.contains('active')) {
        renderReportsList();
    }
}

// Fanlarni chizish
function renderSubjects() {
    const filterSelect = document.getElementById('filterSubject');
    const stSelect = document.getElementById('stSubject');
    const listDiv = document.getElementById('subjectsList');

    const currentFilter = filterSelect.value;
    filterSelect.innerHTML = '<option value="all">Barcha fanlar</option>';
    stSelect.innerHTML = '<option value="">Fanni tanlang...</option>';
    listDiv.innerHTML = '';

    state.subjects.forEach(sub => {
        filterSelect.innerHTML += `<option value="${sub.id}">${sub.name}</option>`;
        stSelect.innerHTML += `<option value="${sub.id}">${sub.name}</option>`;
        listDiv.innerHTML += `<span class="tag">${sub.name}</span>`;
    });

    filterSelect.value = currentFilter || 'all';
}

async function addSubject() {
    const input = document.getElementById('newSubjectName');
    if (!input.value.trim()) return;

    const res = await fetch('/api/subjects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: input.value })
    });

    if (res.ok) {
        input.value = '';
        showToast("Yangi fan qo'shildi!");
    } else {
        const err = await res.json();
        showToast(err.error);
    }
}

// O'quvchi qo'shish va tahrirlash
async function saveStudent(e) {
    e.preventDefault();
    const id = document.getElementById('editStudentId').value;
    const data = {
        full_name: document.getElementById('stName').value,
        subject_id: document.getElementById('stSubject').value,
        lesson_days: document.getElementById('stDays').value,
        lesson_time: document.getElementById('stTime').value,
        student_phone: document.getElementById('stPhone').value,
        parent_phone: document.getElementById('stParentPhone').value
    };

    const url = id ? `/api/students/${id}` : '/api/students';
    const method = id ? 'PUT' : 'POST';

    const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
    });

    if (res.ok) {
        resetStudentForm();
        showToast(id ? "O'quvchi ma'lumotlari yangilandi!" : "Yangi o'quvchi qo'shildi!");
    }
}

function editStudent(id) {
    const st = state.students.find(s => s.id === id);
    if (!st) return;

    document.getElementById('editStudentId').value = st.id;
    document.getElementById('stName').value = st.full_name;
    document.getElementById('stSubject').value = st.subject_id;
    document.getElementById('stDays').value = st.lesson_days;
    document.getElementById('stTime').value = st.lesson_time;
    document.getElementById('stPhone').value = st.student_phone;
    document.getElementById('stParentPhone').value = st.parent_phone;

    document.getElementById('saveStudentBtn').innerText = "O'zgarishlarni saqlash";
    document.getElementById('cancelEditBtn').classList.remove('hidden');
}

function resetStudentForm() {
    document.getElementById('studentForm').reset();
    document.getElementById('editStudentId').value = '';
    document.getElementById('saveStudentBtn').innerText = "O'quvchini saqlash";
    document.getElementById('cancelEditBtn').classList.add('hidden');
}

async function deleteStudent(id) {
    if (!confirm("Rostdan ham bu o'quvchini o'chirmoqchimisiz?")) return;
    await fetch(`/api/students/${id}`, { method: 'DELETE' });
    showToast("O'quvchi o'chirildi");
}

function renderStudentsTable() {
    const tbody = document.getElementById('studentsTableBody');
    tbody.innerHTML = '';

    state.students.forEach(st => {
        tbody.innerHTML += `
            <tr>
                <td><strong>${st.full_name}</strong></td>
                <td>${st.subject_name || '-'}</td>
                <td>${st.lesson_days}</td>
                <td>⏰ ${st.lesson_time}</td>
                <td>${st.student_phone || '-'}</td>
                <td>${st.parent_phone}</td>
                <td>
                    <button class="btn-edit" onclick="editStudent(${st.id})">✏️ Tahrirlash</button>
                    <button class="btn-delete" onclick="deleteStudent(${st.id})">🗑️</button>
                </td>
            </tr>
        `;
    });
}

// Yo'qlama va To'lov jadvali
function renderAttendanceTable() {
    const tbody = document.getElementById('attendanceTableBody');
    const selectedSub = document.getElementById('filterSubject').value;
    tbody.innerHTML = '';

    const filtered = selectedSub === 'all'
        ? state.students
        : state.students.filter(s => String(s.subject_id) === selectedSub);

    filtered.forEach(st => {
        const att = state.todayAttendance.find(a => a.student_id === st.id);
        const pay = state.payments.find(p => p.student_id === st.id);
        const isPaid = pay && pay.paid === 1;

        tbody.innerHTML += `
            <tr>
                <td><strong>${st.full_name}</strong></td>
                <td>${st.subject_name || '-'}</td>
                <td>${st.lesson_days} | <b>${st.lesson_time}</b></td>
                <td>${st.parent_phone}</td>
                <td>
                    <button class="btn-present ${att?.status === 'keldi' ? 'active' : ''}" 
                        onclick="markAttendance(${st.id}, 'keldi')">✅ Keldi</button>
                    <button class="btn-absent ${att?.status === 'kelmadi' ? 'active' : ''}" 
                        onclick="markAttendance(${st.id}, 'kelmadi')">❌ Kelmadi</button>
                </td>
                <td>
                    <label style="cursor:pointer; display:flex; align-items:center; gap:6px;">
                        <input type="checkbox" style="width:18px; height:18px;" 
                            ${isPaid ? 'checked' : ''} onchange="togglePayment(${st.id}, this.checked)">
                        <span>${isPaid ? '✅ To‘langan' : '⏳ To‘lanmagan'}</span>
                    </label>
                </td>
            </tr>
        `;
    });
}

async function markAttendance(studentId, status) {
    const date = document.getElementById('attendanceDate').value;
    const res = await fetch('/api/attendance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ student_id: studentId, date, status })
    });

    const result = await res.json();
    if (status === 'kelmadi' && result.sms) {
        if (result.sms.success) {
            showToast(`📩 Ota-onaga (${result.sms.method}) SMS yuborildi!`);
        } else {
            showToast(`⚠️ Yo'qlama saqlandi, lekin SMS xatosi: ${result.sms.error}`);
        }
    }
}

async function togglePayment(studentId, paid) {
    const month = new Date().toISOString().slice(0, 7);
    await fetch('/api/payments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ student_id: studentId, month, paid })
    });
    showToast(paid ? "Oylik to'lov belgilandi!" : "To'lov bekor qilindi");
}

// Oylik hisobotlar
async function renderReportsList() {
    const tbody = document.getElementById('reportsTableBody');
    const month = document.getElementById('reportMonth').value;
    tbody.innerHTML = '<tr><td colspan="5">Yuklanmoqda...</td></tr>';

    let html = '';
    for (const st of state.students) {
        const res = await fetch(`/api/reports/${st.id}?month=${month}`);
        const rep = await res.json();

        const badges = rep.missedDates.length > 0
            ? rep.missedDates.map(d => `<span class="badge-missed">${d}</span>`).join('')
            : '<span style="color:#10b981;">Dars qoldirmagan</span>';

        html += `
            <tr>
                <td><strong>${st.full_name}</strong></td>
                <td>${st.subject_name || '-'}</td>
                <td>${rep.attendedCount} kun</td>
                <td><strong>${rep.missedCount} kun</strong></td>
                <td>${badges}</td>
            </tr>
        `;
    }
    tbody.innerHTML = html;
}

// SMS Sozlamalari
function toggleSmsFields() {
    const method = document.querySelector('input[name="smsMethod"]:checked').value;
    document.getElementById('eskizFields').classList.toggle('hidden', method !== 'eskiz');
    document.getElementById('telegramFields').classList.toggle('hidden', method !== 'telegram');
}

function fillSettingsForm() {
    const s = state.settings;
    if (!s) return;
    const radio = document.querySelector(`input[name="smsMethod"][value="${s.sms_method}"]`);
    if (radio) radio.checked = true;
    toggleSmsFields();

    document.getElementById('eskizEmail').value = s.eskiz_email || '';
    document.getElementById('eskizPassword').value = s.eskiz_password || '';
    document.getElementById('tgBotToken').value = s.tg_bot_token || '';
    document.getElementById('tgChatId').value = s.tg_chat_id || '';
    document.getElementById('smsTemplate').value = s.sms_template || '';
}

async function saveSettings(e) {
    e.preventDefault();
    const data = {
        sms_method: document.querySelector('input[name="smsMethod"]:checked').value,
        eskiz_email: document.getElementById('eskizEmail').value,
        eskiz_password: document.getElementById('eskizPassword').value,
        tg_bot_token: document.getElementById('tgBotToken').value,
        tg_chat_id: document.getElementById('tgChatId').value,
        sms_template: document.getElementById('smsTemplate').value
    };

    const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
    });

    if (res.ok) showToast("SMS sozlamalari saqlandi!");
}

// Boshlash
loadAllData();