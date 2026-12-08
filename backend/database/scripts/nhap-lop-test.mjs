// Kiểm thử công cụ nhập lớp trên Firebase Emulator (rules thật).
// firebase emulators:exec --only auth,firestore --project demo-adaptivemath "node backend/database/scripts/nhap-lop-test.mjs"
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const { FIRESTORE_EMULATOR_HOST, FIREBASE_AUTH_EMULATOR_HOST } = process.env;
assert.ok(FIRESTORE_EMULATOR_HOST && FIREBASE_AUTH_EMULATOR_HOST, 'Cần chạy trong firebase emulators:exec');
const PROJECT = 'demo-adaptivemath';
const DOCS = `projects/${PROJECT}/databases/(default)/documents`;
const dir = mkdtempSync(join(tmpdir(), 'nhap-lop-'));
let passed = 0;
const ok = (n) => { passed++; console.log('  ✔ ' + n); };

const roster = (n, prefix) => Array.from({ length: n }, (_, i) => ({ no: i + 1, name: `${prefix} ${i + 1}` }));
function file(name, data) {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(data));
  return p;
}
const good = file('good.json', { classes: [
  { name: 'Lớp 8A4', grade: 8, students: roster(39, 'Học sinh tám') },
  { name: 'Lớp 7A2', grade: 7, students: roster(45, 'Học sinh bảy') },
  { name: 'Lớp 9A', grade: 9, students: roster(39, 'Học sinh chín') },
] });

function run(path, env = {}, extra = []) {
  const r = spawnSync(process.execPath, [join(HERE, 'nhap-lop.mjs'), path, ...extra], {
    env: { ...process.env, FIREBASE_PROJECT: PROJECT, FIREBASE_API_KEY: 'demo', TEACHER_EMAIL: 'gv@test.example', TEACHER_PASSWORD: '08101979', TEACHER_NAME: 'Cô Kiểm Thử', ...env },
    encoding: 'utf8',
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

async function signIn(email, password) {
  const r = await fetch(`http://${FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  return r.json();
}
async function query(token, uid) {
  const r = await fetch(`http://${FIRESTORE_EMULATOR_HOST}/v1/${DOCS}:runQuery`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'classes' }], where: { fieldFilter: { field: { fieldPath: 'teacherId' }, op: 'EQUAL', value: { stringValue: uid } } } } }),
  });
  return (await r.json()).filter((x) => x.document).map((x) => x.document);
}
async function get(token, path) {
  const r = await fetch(`http://${FIRESTORE_EMULATOR_HOST}/v1/${DOCS}/${path}`, { headers: { Authorization: 'Bearer ' + token } });
  return r.status === 200 ? r.json() : null;
}

// 1. Dữ liệu sai bị chặn trước khi chạm máy chủ
assert.notEqual(run(file('bad-grade.json', { classes: [{ name: 'X', grade: 5, students: roster(2, 'A') }] })).code, 0);
assert.notEqual(run(file('bad-dup.json', { classes: [{ name: 'X', grade: 8, students: [{ no: 1, name: 'A' }, { no: 1, name: 'B' }] }] })).code, 0);
assert.notEqual(run(file('bad-pii.json', { classes: [{ name: 'X', grade: 8, students: [{ no: 1, name: 'A', dob: '1/1/2012' }] }] })).code, 0);
assert.notEqual(run(good, { TEACHER_PASSWORD: '123' }).code, 0);
ok('Tệp sai khối / trùng STT / có thông tin cá nhân / mật khẩu ngắn đều bị từ chối');

// 2. Chạy thử không ghi gì
const dry = run(good, {}, ['--dry-run']);
assert.equal(dry.code, 0, dry.out);
assert.equal((await signIn('gv@test.example', '08101979')).localId, undefined);
ok('--dry-run không tạo tài khoản');

// 3. Chạy thật: tạo tài khoản + 3 lớp + danh sách
const first = run(good);
assert.equal(first.code, 0, first.out);
const me = await signIn('gv@test.example', '08101979');
assert.ok(me.localId, 'đăng nhập được bằng mật khẩu đã cấp');
const profile = await get(me.idToken, `users/${me.localId}`);
assert.equal(profile.fields.role.stringValue, 'teacher');
let classes = await query(me.idToken, me.localId);
assert.equal(classes.length, 3);
const sizes = Object.fromEntries(classes.map((d) => [d.fields.name.stringValue, Number(d.fields.rosterSize.integerValue)]));
assert.deepEqual(sizes, { 'Lớp 8A4': 39, 'Lớp 7A2': 45, 'Lớp 9A': 39 });
const c7 = classes.find((d) => d.fields.name.stringValue === 'Lớp 7A2');
assert.equal(c7.fields.grade.integerValue, '7');
const code7 = c7.name.split('/').pop();
const r7 = await get(me.idToken, `classes/${code7}/roster/main`);
assert.equal(r7.fields.students.arrayValue.values.length, 45);
ok('Tạo tài khoản giáo viên, 3 lớp đúng khối, sĩ số 39/45/39');

// 4. Chạy lại: không trùng lớp, giữ mã lớp, cập nhật danh sách
const changed = file('changed.json', { classes: [{ name: 'Lớp 7A2', grade: 7, students: roster(44, 'Học sinh bảy') }] });
const again = run(changed);
assert.equal(again.code, 0, again.out);
classes = await query(me.idToken, me.localId);
assert.equal(classes.length, 3);
const c7b = classes.find((d) => d.fields.name.stringValue === 'Lớp 7A2');
assert.equal(c7b.name.split('/').pop(), code7);
assert.equal(c7b.fields.rosterSize.integerValue, '44');
assert.equal(c7b.fields.teacherId.stringValue, me.localId);
ok('Chạy lại không tạo lớp trùng, giữ nguyên mã lớp, cập nhật sĩ số');

// 5. Sai mật khẩu với email đã có: không ghi đè
const wrong = run(good, { TEACHER_PASSWORD: 'saimatkhau' });
assert.notEqual(wrong.code, 0);
assert.match(wrong.out, /mật khẩu không khớp|INVALID|EMAIL_EXISTS/);
ok('Sai mật khẩu với email đã có thì dừng, không ghi đè');

// 6. Tài khoản học sinh không bị âm thầm biến thành giáo viên
const signup = await (await fetch(`http://${FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'hs@test.example', password: '08101979', returnSecureToken: true }),
})).json();
await fetch(`http://${FIRESTORE_EMULATOR_HOST}/v1/${DOCS}/users?documentId=${signup.localId}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + signup.idToken },
  body: JSON.stringify({ fields: { role: { stringValue: 'student' }, email: { stringValue: 'hs@test.example' } } }),
});
const student = run(good, { TEACHER_EMAIL: 'hs@test.example' });
assert.notEqual(student.code, 0);
assert.match(student.out, /student/);
ok('Email đang là tài khoản học sinh: dừng và báo cần quản trị viên');

// 7. Chế độ quản trị (giáo viên đăng nhập Google, không có mật khẩu)
const g = await (await fetch(`http://${FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'google-gv@test.example', password: 'khongdung', returnSecureToken: true }),
})).json();
await fetch(`http://${FIRESTORE_EMULATOR_HOST}/v1/${DOCS}/users?documentId=${g.localId}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + g.idToken },
  body: JSON.stringify({ fields: { role: { stringValue: 'teacher' }, email: { stringValue: 'google-gv@test.example' }, displayName: { stringValue: 'Cô Google' } } }),
});
const adminEnv = { ADMIN_ACCESS_TOKEN: 'owner', TEACHER_UID: g.localId, TEACHER_EMAIL: 'google-gv@test.example', TEACHER_PASSWORD: '' };
assert.notEqual(run(good, { ...adminEnv, TEACHER_EMAIL: 'nguoi-khac@test.example' }).code, 0);
assert.notEqual(run(good, { ...adminEnv, TEACHER_UID: signup.localId, TEACHER_EMAIL: 'hs@test.example' }).code, 0);
ok('Chế độ quản trị: sai email hoặc tài khoản học sinh thì dừng');
const adm = run(good, adminEnv);
assert.equal(adm.code, 0, adm.out);
const gClasses = await query(g.idToken, g.localId);
assert.equal(gClasses.length, 3);
assert.ok(gClasses.every((d) => d.fields.teacherName.stringValue === 'Cô Google'));
const gc = gClasses[0].name.split('/').pop();
assert.ok(await get(g.idToken, `classes/${gc}/roster/main`), 'giáo viên đọc được danh sách lớp của mình');
assert.equal(run(good, adminEnv).code, 0);
assert.equal((await query(g.idToken, g.localId)).length, 3);
ok('Chế độ quản trị: tạo 3 lớp thuộc đúng giáo viên, chạy lại không trùng');

console.log(`\nKẾT QUẢ: ${passed}/${passed} đạt`);
