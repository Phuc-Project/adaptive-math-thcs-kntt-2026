#!/usr/bin/env node
/**
 * Nhập lớp + danh sách học sinh (từ sổ điểm) cho MỘT tài khoản giáo viên trên Firebase thật.
 *
 *   TEACHER_EMAIL=... TEACHER_PASSWORD=... TEACHER_NAME="Cô ..." \
 *     node backend/database/scripts/nhap-lop.mjs duong-dan/roster.json [--dry-run]
 *
 * roster.json: { "classes": [ { "name": "Lớp 8A4", "grade": 8, "students": [ { "no": 1, "name": "..." } ] } ] }
 * (chỉ STT + họ tên — đừng đưa ngày sinh, dân tộc, điểm số vào tệp này).
 *
 * Chạy bằng quyền của chính giáo viên qua REST API công khai của Firebase, nên đi qua
 * đúng firestore.rules như trên web: không cần khoá quản trị, không vượt quyền được.
 *
 * - Tài khoản chưa có: tạo mới với vai trò giáo viên. Đã có: đăng nhập, kiểm tra vai trò.
 * - Lớp cùng tên đã có (của giáo viên này): giữ nguyên mã lớp, chỉ cập nhật danh sách.
 *   Chạy lại nhiều lần không tạo lớp trùng.
 */
import { readFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';

const API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyDSkNdcpVV1y-M-M5p2-I6EkGmG5DF51vI';
const PROJECT = process.env.FIREBASE_PROJECT || 'adaptivemath-tmhp-2026';
const REFERER = process.env.APP_ORIGIN || 'https://adaptivemath-main.vercel.app/';
const DOCS = `projects/${PROJECT}/databases/(default)/documents`;
// Chạy thử trên Firebase Emulator khi có biến môi trường của emulator.
const FS_HOST = process.env.FIRESTORE_EMULATOR_HOST ? `http://${process.env.FIRESTORE_EMULATOR_HOST}` : 'https://firestore.googleapis.com';
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST
  ? `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com`
  : 'https://identitytoolkit.googleapis.com';
const FS = `${FS_HOST}/v1/${DOCS}`;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const file = args.find((a) => !a.startsWith('--'));
const email = (process.env.TEACHER_EMAIL || '').trim().toLowerCase();
const password = process.env.TEACHER_PASSWORD || '';
const teacherName = (process.env.TEACHER_NAME || 'Giáo viên').trim();
// Chế độ quản trị: cho tài khoản đăng nhập bằng Google (không có mật khẩu).
// Dùng access token OAuth của chủ project + UID của giáo viên; hồ sơ giáo viên phải
// có sẵn, đúng email và đúng vai trò — công cụ không tạo hay đổi vai trò ai.
const ADMIN_TOKEN = process.env.ADMIN_ACCESS_TOKEN || '';
const TEACHER_UID = (process.env.TEACHER_UID || '').trim();
const ADMIN = !!ADMIN_TOKEN;

function fail(msg) {
  console.error('LỖI: ' + msg);
  process.exit(1);
}

if (!file) fail('Thiếu đường dẫn tệp roster.json');
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('TEACHER_EMAIL không hợp lệ');
if (ADMIN && !/^[A-Za-z0-9]{10,128}$/.test(TEACHER_UID)) fail('Chế độ quản trị cần TEACHER_UID hợp lệ');
if (!ADMIN && password.length < 6) fail('TEACHER_PASSWORD cần ít nhất 6 ký tự');

/** Kiểm tra dữ liệu đầu vào trước khi chạm vào máy chủ. */
function loadRoster(path) {
  const data = JSON.parse(readFileSync(path, 'utf8'));
  if (!data || !Array.isArray(data.classes) || !data.classes.length) fail('Tệp không có "classes"');
  return data.classes.map((c, i) => {
    const name = String(c.name || '').trim();
    const grade = Number(c.grade);
    if (!name) fail(`Lớp thứ ${i + 1} thiếu tên`);
    if (![6, 7, 8, 9].includes(grade)) fail(`${name}: khối phải là 6–9`);
    if (!Array.isArray(c.students) || !c.students.length || c.students.length > 80) fail(`${name}: cần 1–80 học sinh`);
    const seen = new Set();
    const students = c.students.map((s) => {
      const no = Number(s.no);
      const sName = String(s.name || '').replace(/\s+/g, ' ').trim();
      if (!Number.isInteger(no) || no < 1 || seen.has(no)) fail(`${name}: STT ${s.no} không hợp lệ hoặc trùng`);
      if (!sName || sName.length > 80) fail(`${name}: tên ở STT ${no} không hợp lệ`);
      if (Object.keys(s).some((k) => !['no', 'name'].includes(k))) fail(`${name}: chỉ được có "no" và "name"`);
      seen.add(no);
      return { no, name: sName };
    });
    return { name, grade, students };
  });
}

// ------------------------------------------------------------ REST helpers

async function call(url, body, token, method = 'POST') {
  const headers = { 'Content-Type': 'application/json', Referer: REFERER };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error?.message || 'HTTP ' + res.status);
    err.status = res.status;
    throw err;
  }
  return json;
}

const toValue = (v) => {
  if (v === null || v === undefined) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'object') return { mapValue: { fields: toFields(v) } };
  return { stringValue: String(v) };
};
const toFields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, toValue(v)]));
const fromValue = (v) => {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, fromValue(x)]));
  return undefined;
};
const fromDoc = (d) => Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, fromValue(v)]));

async function getDoc(path, token) {
  try {
    return fromDoc(await call(`${FS}/${path}`, null, token, 'GET'));
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

const write = (path, data, { mustNotExist = false, mask = null, stamps = [] } = {}) => ({
  update: { name: `${DOCS}/${path}`, fields: toFields(data) },
  ...(mask ? { updateMask: { fieldPaths: mask } } : {}),
  ...(mustNotExist ? { currentDocument: { exists: false } } : {}),
  ...(stamps.length ? { updateTransforms: stamps.map((f) => ({ fieldPath: f, setToServerValue: 'REQUEST_TIME' })) } : {}),
});

const commit = (writes, token) => call(`${FS}:commit`, { writes }, token);

// ------------------------------------------------------------ steps

async function signInOrUp() {
  const base = `${AUTH_HOST}/v1/accounts:`;
  try {
    const r = await call(`${base}signInWithPassword?key=${API_KEY}`, { email, password, returnSecureToken: true });
    console.log('• Đăng nhập tài khoản đã có:', email);
    return { uid: r.localId, token: r.idToken, created: false };
  } catch (err) {
    if (!/EMAIL_NOT_FOUND|INVALID_LOGIN_CREDENTIALS/.test(err.message)) throw err;
    if (DRY) {
      console.log('• (thử) Sẽ tạo tài khoản mới:', email);
      return null;
    }
    try {
      const r = await call(`${base}signUp?key=${API_KEY}`, { email, password, returnSecureToken: true });
      await call(`${base}update?key=${API_KEY}`, { idToken: r.idToken, displayName: teacherName, returnSecureToken: false });
      console.log('• Đã tạo tài khoản mới:', email);
      return { uid: r.localId, token: r.idToken, created: true };
    } catch (e) {
      if (/EMAIL_EXISTS/.test(e.message)) fail('Email đã có tài khoản nhưng mật khẩu không khớp — không ghi đè.');
      throw e;
    }
  }
}

async function ensureTeacherProfile(auth) {
  const existing = await getDoc(`users/${auth.uid}`, auth.token);
  if (existing) {
    if (existing.role !== 'teacher' && existing.role !== 'admin') {
      fail(`Tài khoản đang là "${existing.role}". Cần quản trị viên đổi vai trò sang "teacher" trước.`);
    }
    console.log('• Hồ sơ đã có, vai trò:', existing.role);
    return existing;
  }
  const profile = {
    email, displayName: teacherName, role: 'teacher', classCode: null, className: null, grade: null, goal: null,
    xp: 0, level: 0, currentStreak: 0, masteredTopics: 0, totalQuestions: 0, hasDiagnostic: false,
  };
  await commit([write(`users/${auth.uid}`, profile, { mustNotExist: true, stamps: ['createdAt', 'lastLoginAt'] })], auth.token);
  console.log('• Đã tạo hồ sơ giáo viên');
  return profile;
}

async function myClasses(auth) {
  const res = await call(`${FS}:runQuery`, {
    structuredQuery: {
      from: [{ collectionId: 'classes' }],
      where: { fieldFilter: { field: { fieldPath: 'teacherId' }, op: 'EQUAL', value: { stringValue: auth.uid } } },
    },
  }, auth.token);
  return res.filter((r) => r.document).map((r) => ({ code: r.document.name.split('/').pop(), ...fromDoc(r.document) }));
}

function randomCode() {
  let out = '';
  for (let i = 0; i < 6; i++) out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return out;
}

async function createClass(auth, cls, profile) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = randomCode();
    try {
      await commit([write(`classes/${code}`, {
        name: cls.name, teacherId: auth.uid, teacherName: profile.displayName || teacherName, grade: cls.grade, rosterSize: 0,
      }, { mustNotExist: true, stamps: ['createdAt'] })], auth.token);
      return code;
    } catch (err) {
      if (!/ALREADY_EXISTS|already exists|FAILED_PRECONDITION|PERMISSION_DENIED/i.test(err.message)) throw err;
    }
  }
  throw new Error('Không tạo được mã lớp duy nhất');
}

async function saveRoster(auth, code, cls) {
  await commit([
    write(`classes/${code}/roster/main`, { students: cls.students }, { stamps: ['updatedAt'] }),
    write(`classes/${code}`, { grade: cls.grade, rosterSize: cls.students.length }, { mask: ['grade', 'rosterSize'] }),
  ], auth.token);
  const back = await getDoc(`classes/${code}/roster/main`, auth.token);
  if (!back || back.students.length !== cls.students.length) throw new Error(`${cls.name}: đọc lại danh sách không khớp`);
}

// ------------------------------------------------------------ main

const classes = loadRoster(file);
console.log(`Tệp hợp lệ: ${classes.map((c) => `${c.name} (${c.students.length} HS)`).join(', ')}`);

const auth = ADMIN ? await adminAuth() : await signInOrUp();
if (auth) await importAll(auth);

async function adminAuth() {
  const profile = await getDoc(`users/${TEACHER_UID}`, ADMIN_TOKEN);
  if (!profile) fail('Không có hồ sơ users/' + TEACHER_UID + ' — giáo viên cần đăng nhập web một lần trước.');
  if (String(profile.email || '').toLowerCase() !== email) fail(`UID này thuộc email "${profile.email}", không phải ${email}.`);
  if (profile.role !== 'teacher') fail(`Tài khoản đang là "${profile.role}", không phải giáo viên.`);
  console.log('• Chế độ quản trị: giáo viên', profile.displayName || email, '(' + TEACHER_UID + ')');
  return { uid: TEACHER_UID, token: ADMIN_TOKEN, admin: true };
}

async function importAll(auth) {
  const profile = DRY || auth.admin ? await getDoc(`users/${auth.uid}`, auth.token) : await ensureTeacherProfile(auth);
  const owned = await myClasses(auth);
  const summary = [];
  for (const cls of classes) {
    const found = owned.filter((c) => c.name === cls.name);
    if (found.length > 1) fail(`Có ${found.length} lớp tên "${cls.name}" — hãy xoá lớp trùng trên web trước.`);
    if (DRY) {
      summary.push({ lop: cls.name, ma: found[0]?.code || '(sẽ tạo)', si_so: cls.students.length });
      continue;
    }
    const code = found[0]?.code || (await createClass(auth, cls, profile || {}));
    await saveRoster(auth, code, cls);
    summary.push({ lop: cls.name, ma: code, khoi: cls.grade, si_so: cls.students.length, moi: !found.length });
  }
  console.table(summary);
  console.log(DRY ? 'Chạy thử xong — chưa ghi gì.' : 'Xong. Giáo viên đăng nhập web để xem mã lớp và danh sách.');
}
