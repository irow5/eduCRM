let isRegisterMode = false;
let token = localStorage.getItem('educrm_token') || '';
let centerName = localStorage.getItem('educrm_center') || '';

let subjects = [];
let students = [];
let attendance = [];
let payments = [];

document.addEventListener('DOMContentLoaded', () => {
    const today = new Date().toISOString().split('T')[0];
    document.getElementById('attendanceDate').value = today;
    document.getElementById('reportMonth').value = today.slice(0, 7);

    if (token) {
        showApp();
    } else {
        showAuth();
    }
});

function showAuth() {
    document.getElementById('authOverlay').classList.remove('hidden');
    document.getElementById('appContainer').classList.add('hidden');
}

function showApp() {
    document.getElementById('authOverlay').classList.add('hidden');
    document.getElementById('appContainer').classList.remove('hidden');
    document.getElementById('centerNameDisplay').textContent = centerName || "O'quv Markazi";
    loadAllData();
}

function toggleAuthMode(e) {
    e.preventDefault();
    isRegisterMode = !isRegisterMode;
    const centerGroup = document.getElementById('centerNameGroup');
    const centerInput = document.getElementById('authCenterName');

    if (isRegisterMode) {
        centerGroup.classList.remove('hidden');
        centerInput.required = true;
        document.getElementById('authTitle').textContent = "Yangi o'quv markazi ochish";
        document.getElementById('authSubtitle').textContent = "Markazingiz uchun yangi kabinet yarating";
        document.getElementById('authSubmitBtn').textContent = "Ro'yxatdan o'tish";
        document.getElementById('authSwitchText').textContent = "Allaqachon ro'yxatdan o'tganmisiz?";
        document.getElementById('authSwitchLink').textContent = "Tizimga kirish";
    } else {
        centerGroup.classList.add('hidden');
        centerInput.required = false;
        document.getElementById('authTitle').textContent = "Tizimga kirish";
        document.getElementById('authSubtitle').textContent = "O'quv markazingiz kabinetiga kiring";
        document.getElementById('authSubmitBtn').textContent = "Kirish";
        document.getElementById('authSwitchText').textContent = "Yangi o'quv markazimisiz?";
        document.getElementById('authSwitchLink').textContent = "Ro'yxatdan o'tish";
    }
}

async function handleAuth(e) {
    e.preventDefault();
    const username = document.getElementById('authUsername').value.trim();
    const password = document.getElementById('authPassword').value.trim();
    const cName = document.getElementById('authCenterName').value.trim();

    const url = isRegisterMode ? '/api/auth/register' : '/api/auth/login';
    const body = isRegisterMode ? { centerName: cName, username, password } : { username, password };

    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        const data = await res.json();

        if (!res.ok) {
            alert(data.error || "Xatolik yuz berdi");
            return;
        }

        token = data.token;
        centerName = data.centerName || cName || username;
        localStorage.setItem('educrm_token', token);
        localStorage.setItem('educrm_center', centerName);
        showToast("Muvaffaqiyatli kirdingiz!");
        showApp();
    } catch (err) {
        alert("Server bilan aloqa xatosi: " + err.message);
    }
}

function logout() {
    localStorage.removeItem('educrm_token');
    localStorage.removeItem('educrm_center');
    token = '';
    showAuth();
}

async function apiFetch(url, options = {}) {
    options.headers = {
        ...options.headers,
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token
    };
    const res = await fetch(url, options);
    if (res.status === 401) {
        logout();
        throw new Error("Sessiya tugadi, qayta kiring");
    }
    return res;
}

function showTab(tabId, btn) {
    document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
    document.getElementById(tabId).classList.add('active');
    btn.classList.add('active');
}

function showToast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 3000);
}

async function loadAllData() {
    try {
        const date = document.getElementById('attendanceDate').value;
        const month = date.slice(0, 7);

        const [subRes, stRes, attRes, payRes, setRes] = await Promise.all([
            apiFetch('/api/subjects'),
            apiFetch('/api/students'),
            apiFetch(`/api/attendance?date=${date}`),
            apiFetch(`/api/payments?month=${month}`),
            apiFetch('/api/settings')
        ]);

        subjects = await subRes.json();
        students = await stRes.json();
        attendance = await attRes.json();
        payments = await payRes.json();
        const settings = await setRes.json();

        renderSubjects();
        renderStudentsTable();
        renderAttendanceTable();
        renderReportsList();

        if (settings) {
            if (settings.smsMethod) {
                const radio = document.querySelector(`input[name="smsMethod"][value="${settings.smsMethod}"]`);
                if (radio) radio.checked = true;
                toggleSmsFields();
            }
            document.getElementById('eskizEmail').value = settings.eskizEmail || '';
            document.getElementById('eskizPassword').value = settings.eskizPassword || '';
            document.getElementById('tgBotToken').value = settings.tgBotToken || '';
            document.getElementById('tgChatId').value = settings.tgChatId || '';
            document.getElementById('smsTemplate').value = settings.smsTemplate || "Hurmatli ota-ona, farzandingiz {ism} bugun ({sana}) {fan} darsiga kelmadi.";
        }
    } catch (e) {
        console.error(e);
    }
}

function renderSubjects() {
    const list = document.getElementById('subjectsList');
    const stSelect = document.getElementById('stSubject');
    const filterSelect = document.getElementById('filterSubject');

    list.innerHTML = subjects.map(s => `
        <span class="tag">${s.name} <b style="cursor:pointer" onclick="deleteSubject(${s.id})">×</b></span>
    `).join('');

    stSelect.innerHTML = subjects.map(s => `<option value="${s.name}">${s.name}</option>`).join('');
    filterSelect.innerHTML = `<option value="all">Barcha fanlar</option>` +
        subjects.map(s => `<option value="${s.name}">${s.name}</option>`).join('');
}

async function addSubject() {
    const name = document.getElementById('newSubjectName').value.trim();
    if (!name) return;
    await apiFetch('/api/subjects', { method: 'POST', body: JSON.stringify({ name }) });
    document.getElementById('newSubjectName').value = '';
    showToast("Fan qo'shildi");
    loadAllData();
}

async function deleteSubject(id) {
    await apiFetch(`/api/subjects/${id}`, { method: 'DELETE' });
    loadAllData();
}

async function saveStudent(e) {
    e.preventDefault();
    const id = document.getElementById('editStudentId').value;
    const payload = {
        name: document.getElementById('stName').value,
        subject: document.getElementById('stSubject').value,
        days: document.getElementById('stDays').value,
        time: document.getElementById('stTime').value,
        phone: document.getElementById('stPhone').value,
        parentPhone: document.getElementById('stParentPhone').value
    };

    if (id) {
        await apiFetch(`/api/students/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        showToast("O'quvchi yangilandi");
    } else {
        await apiFetch('/api/students', { method: 'POST', body: JSON.stringify(payload) });
        showToast("O'quvchi qo'shildi");
    }
    resetStudentForm();
    loadAllData();
}

function resetStudentForm() {
    document.getElementById('studentForm').reset();
    document.getElementById('editStudentId').value = '';
    document.getElementById('saveStudentBtn').textContent = "O'quvchini saqlash";
    document.getElementById('cancelEditBtn').classList.add('hidden');
}

function editStudent(id) {
    const st = students.find(s => s.id === id);
    if (!st) return;
    document.getElementById('editStudentId').value = st.id;
    document.getElementById('stName').value = st.name;
    document.getElementById('stSubject').value = st.subject;
    document.getElementById('stDays').value = st.days;
    document.getElementById('stTime').value = st.time;
    document.getElementById('stPhone').value = st.phone || '';
    document.getElementById('stParentPhone').value = st.parentPhone;
    document.getElementById('saveStudentBtn').textContent = "O'zgarishlarni saqlash";
    document.getElementById('cancelEditBtn').classList.remove('hidden');
}

async function deleteStudent(id) {
    if (!confirm("O'quvchini o'chirmoqchimisiz?")) return;
    await apiFetch(`/api/students/${id}`, { method: 'DELETE' });
    showToast("O'quvchi o'chirildi");
    loadAllData();
}

function renderStudentsTable() {
    const tbody = document.getElementById('studentsTableBody');
    tbody.innerHTML = students.map(st => `
        <tr>
            <td><b>${st.name}</b></td>
            <td>${st.subject}</td>
            <td>${st.days}</td>
            <td>${st.time}</td>
            <td>${st.phone || '-'}</td>
            <td>${st.parentPhone}</td>
            <td>
                <button onclick="editStudent(${st.id})">✏️</button>
                <button onclick="deleteStudent(${st.id})">🗑️</button>
            </td>
        </tr>
    `).join('');
}

function renderAttendanceTable() {
    const filter = document.getElementById('filterSubject').value;
    const filtered = filter === 'all' ? students : students.filter(s => s.subject === filter);
    const tbody = document.getElementById('attendanceTableBody');

    tbody.innerHTML = filtered.map(st => {
        const att = attendance.find(a => a.studentId === st.id);
        const status = att ? att.status : '';
        const pay = payments.find(p => p.studentId === st.id);
        const isPaid = pay && pay.paid;

        return `
            <tr>
                <td><b>${st.name}</b></td>
                <td>${st.subject}</td>
                <td>${st.days} | ${st.time}</td>
                <td>${st.parentPhone}</td>
                <td>
                    <button class="btn-present ${status === 'present' ? 'active' : ''}" onclick="markAttendance(${st.id}, 'present')">✅ Keldi</button>
                    <button class="btn-absent ${status === 'absent' ? 'active' : ''}" onclick="markAttendance(${st.id}, 'absent')">❌ Kelmadi</button>
                </td>
                <td>
                    <button class="${isPaid ? 'btn-paid' : 'btn-unpaid'}" onclick="togglePayment(${st.id}, ${!isPaid})">
                        ${isPaid ? "✅ To'langan" : "⏳ To'lanmagan"}
                    </button>
                </td>
            </tr>
        `;
    }).join('');
}

async function markAttendance(studentId, status) {
    const date = document.getElementById('attendanceDate').value;
    await apiFetch('/api/attendance', {
        method: 'POST',
        body: JSON.stringify({ studentId, date, status })
    });
    showToast(status === 'absent' ? "Kelmadi belgilandi (SMS yuborildi)" : "Keldi belgilandi");
    loadAllData();
}

async function togglePayment(studentId, paid) {
    const month = document.getElementById('attendanceDate').value.slice(0, 7);
    await apiFetch('/api/payments', {
        method: 'POST',
        body: JSON.stringify({ studentId, month, paid })
    });
    showToast("To'lov holati yangilandi");
    loadAllData();
}

async function renderReportsList() {
    const month = document.getElementById('reportMonth').value;
    const res = await apiFetch(`/api/attendance?month=${month}`);
    const monthAtt = await res.json();
    const tbody = document.getElementById('reportsTableBody');

    tbody.innerHTML = students.map(st => {
        const stRecords = monthAtt.filter(a => a.studentId === st.id);
        const presentCount = stRecords.filter(a => a.status === 'present').length;
        const absentRecords = stRecords.filter(a => a.status === 'absent');
        const absentDates = absentRecords.map(a => a.date).join(', ') || '-';

        return `
            <tr>
                <td><b>${st.name}</b></td>
                <td>${st.subject}</td>
                <td>${presentCount} kun</td>
                <td>${absentRecords.length} kun</td>
                <td>${absentDates}</td>
            </tr>
        `;
    }).join('');
}

function toggleSmsFields() {
    const method = document.querySelector('input[name="smsMethod"]:checked').value;
    document.getElementById('eskizFields').classList.toggle('hidden', method !== 'eskiz');
    document.getElementById('telegramFields').classList.toggle('hidden', method !== 'telegram');
}

async function saveSettings(e) {
    e.preventDefault();
    const payload = {
        smsMethod: document.querySelector('input[name="smsMethod"]:checked').value,
        eskizEmail: document.getElementById('eskizEmail').value,
        eskizPassword: document.getElementById('eskizPassword').value,
        tgBotToken: document.getElementById('tgBotToken').value,
        tgChatId: document.getElementById('tgChatId').value,
        smsTemplate: document.getElementById('smsTemplate').value
    };
    await apiFetch('/api/settings', { method: 'POST', body: JSON.stringify(payload) });
    showToast("Sozlamalar saqlandi!");
}
