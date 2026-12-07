'use strict';

// Run with Auth and Firestore emulators on project demo-adaptivemath.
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

function update(path, data) {
  return {
    update: { name: `${database}/${path}`, fields: Object.fromEntries(Object.entries(data).map(([key, v]) => [key, value(v)])) },
  };
}

async function request(url, method, data, token, status = 200) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(url, { method, headers, body: data && JSON.stringify(data) });
  const body = await response.json();
  assert.equal(response.status, status, `${method} ${url}: ${body.error?.message || response.status}`);
  return body;
}

function commit(user, writes, status) {
  return request(`${firestore}:commit`, 'POST', { writes }, user.idToken, status);
}

function get(user, path, status) {
  return request(`${firestore}/${path}`, 'GET', null, user?.idToken, status);
}

async function user(role, label) {
  const email = `${label}-${Date.now()}@test.example`;
  const account = await request(`http://${FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`, 'POST', {
    email, password: 'local-test-only', returnSecureToken: true,
  });
  await commit(account, [update(`users/${account.localId}`, { role, email })]);
  return account;
}

(async () => {
  const [teacher, student, outsider] = await Promise.all([user('teacher', 'teacher'), user('student', 'member'), user('teacher', 'outsider')]);
  const room = 'classes/TESTAM';
  const exam = `${room}/exams/example`;
  const sub = `${exam}/subs/${student.localId}`;
  const key = `${exam}/key/main`;
  await commit(teacher, [update(room, { name: 'Toán 8', teacherId: teacher.localId })]);
  await get(teacher, `${room}/exams`);
  await get(outsider, `${room}/exams`, 403);
  const profile = (classCode) => ({ ...update(`users/${student.localId}`, { classCode }), updateMask: { fieldPaths: ['classCode'] } });
  const member = `${room}/members/${student.localId}`;
  await commit(student, [profile('TESTAM')], 403);
  await commit(student, [update(member, { uid: student.localId }), profile('TESTAM')]);
  await commit(student, [profile(null)], 403);
  const requestHelp = (help) => ({ ...update(member, { help }), updateMask: { fieldPaths: ['help'] } });
  const original = { message: 'Câu hỏi thứ nhất', status: 'pending', askedAt: 1, reply: '' };
  const replacement = { ...original, message: 'Câu hỏi thay thế', askedAt: 2 };
  const replyTo = (question) => requestHelp({ ...question, status: 'answered', reply: 'Vẽ hình trước.', answeredAt: 3 });
  await commit(student, [requestHelp(original)]);
  await commit(student, [requestHelp(replacement)]);
  await commit(teacher, [replyTo(original)], 403);
  await commit(teacher, [replyTo(replacement)]);
  const pages = Array.from({ length: 12 }, (_, i) => update(`${exam}/pages/${i + 1}`, { n: i + 1, img: 'data:image/webp;base64,AA==' }));
  const meta = { teacherId: teacher.localId, nTn: 2, nTl: 1, tnPoints: 3, tlPoints: 6, hasKey: true };
  await commit(teacher, [update(exam, meta), ...pages, update(key, { ans: ['A', ''] })]);
  await get(student, `${exam}/pages`);
  await get(student, key, 403);
  await get(null, key, 403);
  const answer = { uid: student.localId, name: 'Học sinh', answers: ['A', ''], tl: [null], startedAt: null, submittedAt: Date.now() };
  const attempt = update(sub, answer);
  attempt.updateTransforms = [{ fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }];
  await commit(student, [attempt]);
  await get(student, key);
  await get(teacher, `${exam}/subs`);
  const assess = (points, forSubmission = answer.submittedAt) => ({
    ...update(sub, { assessment: { points, feedback: 'Lập luận rõ ràng.', forSubmission } }),
    updateMask: { fieldPaths: ['assessment'] },
    updateTransforms: [{ fieldPath: 'assessment.at', setToServerValue: 'REQUEST_TIME' }],
    currentDocument: { exists: true },
  });
  await commit(student, [assess(5.5)], 403);
  await commit(outsider, [assess(5.5)], 403);
  await commit(teacher, [assess(6.5)], 403);
  await commit(teacher, [assess(5.5, answer.submittedAt - 1)], 403);
  await commit(teacher, [assess(5.5)]);
  const graded = await get(student, sub);
  assert.equal(graded.fields.assessment.mapValue.fields.points.doubleValue, 5.5);
  await commit(student, [attempt], 403);
  await commit(teacher, [{ delete: attempt.update.name }]);
  await get(student, key, 403);
  await commit(student, [{ ...attempt, update: { ...attempt.update, fields: { ...attempt.update.fields, submittedAt: value(answer.submittedAt + 1) } } }]);
  await commit(teacher, [assess(5.5)], 403);
  await commit(teacher, [update(exam, { ...meta, deleting: true })]);
  await get(student, `${exam}/pages`, 403);
  await commit(teacher, [{ delete: attempt.update.name }]);
  await commit(student, [attempt], 403);
  await commit(student, [{ delete: `${database}/${member}` }, profile(null)]);
  console.log('Firestore Emulator: phân quyền, công bố đề, nộp lại, chấm tự luận và phản hồi đúng câu hỏi đều đạt.');
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
