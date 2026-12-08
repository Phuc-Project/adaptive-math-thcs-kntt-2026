'use strict';

// Kiểm tra firestore.rules THẬT cho danh sách lớp (roster) trên Firebase Emulator.
// firebase emulators:exec --only auth,firestore --project demo-adaptivemath "node tools/kiem-thu/firestore-roster-test.js"
const assert = require('node:assert/strict');
const { FIRESTORE_EMULATOR_HOST, FIREBASE_AUTH_EMULATOR_HOST } = process.env;
const project = 'demo-adaptivemath';
assert.match(FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);
assert.match(FIREBASE_AUTH_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);
const database = `projects/${project}/databases/(default)/documents`;
const firestore = `http://${FIRESTORE_EMULATOR_HOST}/v1/${database}`;

function value(v) {
  if (v === null) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(value) } };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x)])) } };
  return { stringValue: v };
}

const update = (path, data) => ({
  update: { name: `${database}/${path}`, fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, value(v)])) },
});
const remove = (path) => ({ delete: `${database}/${path}` });

async function request(url, method, data, token, status = 200) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(url, { method, headers, body: data && JSON.stringify(data) });
  const body = await response.json();
  assert.equal(response.status, status, `${method} ${url}: ${body.error?.message || response.status}`);
  return body;
}

const commit = (u, writes, status) => request(`${firestore}:commit`, 'POST', { writes }, u.idToken, status);
const get = (u, path, status) => request(`${firestore}/${path}`, 'GET', null, u?.idToken, status);

async function user(role, label) {
  const email = `${label}-${Date.now()}@test.example`;
  const account = await request(`http://${FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`, 'POST', {
    email, password: 'local-test-only', returnSecureToken: true,
  });
  await commit(account, [update(`users/${account.localId}`, { role, email })]);
  return account;
}

(async () => {
  const [teacher, student, outsider] = await Promise.all([user('teacher', 't'), user('student', 's'), user('teacher', 'o')]);
  const room = 'classes/ROSTER';
  const roster = `${room}/roster/main`;
  const students = [{ no: 1, name: 'Lý Minh An' }, { no: 2, name: 'Đỗ Gia Bình' }];
  let passed = 0;
  const ok = (name) => { passed++; console.log('  ✔ ' + name); };

  await commit(teacher, [update(room, { name: 'Lớp 8A4', teacherId: teacher.localId, grade: 8, rosterSize: 2 })]);
  ok('Giáo viên tạo lớp có khối và sĩ số');

  await commit(teacher, [update(roster, { students }), update(room, { name: 'Lớp 8A4', teacherId: teacher.localId, grade: 8, rosterSize: 2 })]);
  ok('Giáo viên ghi danh sách lớp cùng lớp trong một batch');

  await get(student, roster);
  ok('Học sinh đã đăng nhập đọc được danh sách để chọn tên');
  await get(null, roster, 403);
  ok('Chưa đăng nhập không đọc được');
  await request(`${firestore}/${room}/roster`, 'GET', null, student.idToken, 403);
  ok('Học sinh không liệt kê được bộ roster');

  await commit(student, [update(roster, { students: [{ no: 1, name: 'X' }] })], 403);
  ok('Học sinh không sửa được danh sách');
  await commit(outsider, [update(roster, { students: [{ no: 1, name: 'X' }] })], 403);
  ok('Giáo viên khác không sửa được danh sách');
  await commit(teacher, [update(`${room}/roster/other`, { students })], 403);
  ok('Chỉ cho phép tài liệu roster/main');
  await commit(teacher, [update(roster, { students, dob: '01/01/2012' })], 403);
  ok('Không cho lưu thêm trường thông tin cá nhân');
  await commit(teacher, [update(roster, { students: Array.from({ length: 81 }, (_, i) => ({ no: i + 1, name: 'HS' + i })) })], 403);
  ok('Danh sách quá 80 em bị từ chối');
  await commit(teacher, [update(roster, { students: [] })], 403);
  ok('Danh sách rỗng bị từ chối');

  await commit(student, [update(`${room}/members/${student.localId}`, { uid: student.localId, displayName: 'Lý Minh An', email: 'x', rosterNo: 1 })]);
  ok('Học sinh vào lớp kèm rosterNo');
  await commit(student, [update(`${room}/members/${student.localId}`, { uid: student.localId, displayName: 'Lý Minh An', email: 'x', rosterNo: 1, xp: 5 })]);
  ok('Học sinh vẫn đồng bộ tiến độ khi có rosterNo');
  await commit(student, [update(`${room}/members/${student.localId}`, { uid: student.localId, rosterNo: 'abc' })], 403);
  await commit(student, [update(`${room}/members/${student.localId}`, { uid: student.localId, rosterNo: 0 })], 403);
  await commit(student, [update(`${room}/members/${student.localId}`, { uid: student.localId, rosterName: 'x'.repeat(81) })], 403);
  ok('STT sai kiểu / bằng 0 / tên quá dài bị từ chối');
  await commit(student, [update(`${room}/members/${student.localId}`, { uid: student.localId, displayName: 'Lý Minh An', rosterNo: null, rosterName: null })]);
  ok('Học sinh "không có tên trong danh sách" (null) vẫn hợp lệ');

  await commit(outsider, [remove(roster)], 403);
  ok('Giáo viên khác không xoá được danh sách');
  await commit(teacher, [remove(`${room}/members/${student.localId}`), remove(roster), remove(room)]);
  ok('Chủ lớp xoá được thành viên, danh sách và lớp');

  console.log(`\nKẾT QUẢ: ${passed}/${passed} đạt`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
