// Danh sách lớp theo sổ điểm: giáo viên nhập danh sách, học sinh chọn đúng tên khi vào lớp,
// giáo viên thấy bao nhiêu em đã vào app; giao đề phải chọn lớp; quyền Firestore của roster.
'use strict';
const path = require('path');
const { chromium } = require('playwright');
const { createDb } = require('./db');
const { createGemini } = require('./gemini-mock');
const { setup } = require('./pw-common');
const srv = require('./server');

const ROOT = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
const PORT = 9100 + Math.floor(Math.random() * 90);
const BASE = 'http://localhost:' + PORT + '/';
const results = [];
const check = (n, ok, d) => {
  results.push(ok);
  console.log((ok ? '  ✔ ' : '  ✘ ') + n + (!ok && d ? '  →  ' + d : ''));
};
const step = (t) => console.log('\n' + t);

const ROSTER_8A4 = ['Lý Minh An', 'Đỗ Gia Bình', 'Phan Thu Cúc'];

async function newPage(browser, db, label, errors) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await setup(ctx, db);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('[' + label + '] ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/404|permission|insufficient/i.test(m.text())) errors.push('[' + label + '] ' + m.text());
  });
  page.on('dialog', (d) => d.accept());
  return page;
}

async function register(page, role, name, email) {
  await page.goto(BASE + '#/login');
  await page.click('text=Chưa có tài khoản? Đăng ký');
  if (role === 'teacher') await page.click('.role-option:has-text("Giáo viên")');
  await page.fill('input[autocomplete=name]', name);
  await page.fill('input[type=email]', email);
  await page.fill('input[type=password]', 'matkhau123');
  await page.click('button.btn-primary.btn-block');
  await page.waitForFunction(() => window.AM && window.AM.auth && window.AM.auth.isSignedIn() && window.AM.auth.role());
  await page.waitForTimeout(400);
}

async function go(page, hash) {
  await page.evaluate((h) => (location.hash = h), hash);
  await page.waitForTimeout(700);
}

const uidOf = (db, email) => [...db.users.values()].find((u) => u.email === email).uid;
const codeOf = (db, name) => {
  for (const [k, v] of db.docs) if (/^classes\/[A-Z0-9]{6}$/.test(k) && v.name === name) return k.split('/')[1];
  return null;
};

async function createClass(T, name) {
  await go(T, '#/teacher');
  await T.fill('input[placeholder^="Ví dụ"]', name);
  await T.click('button:has-text("Tạo lớp")');
  await T.waitForTimeout(600);
}

async function joinWithCode(S, code) {
  await go(S, '#/classroom');
  await S.locator('input.code-field').fill(code);
  await S.click('button:has-text("Tìm lớp")');
  await S.waitForSelector('.join-confirm');
}

(async () => {
  const db = createDb();
  const gem = createGemini();
  const { close } = await srv.start(ROOT, PORT, gem.gemini);
  const browser = await chromium.launch();
  const errors = [];
  try {
    step('[1] Giáo viên tạo lớp và nhập danh sách từ sổ điểm');
    const T = await newPage(browser, db, 'GV', errors);
    await register(T, 'teacher', 'Cô Ngà', 'nga@test.vn');
    for (const name of ['Lớp 8A4', 'Lớp 7A2', 'Lớp 9A', 'Lớp tự tạo']) await createClass(T, name);
    const c8 = codeOf(db, 'Lớp 8A4');
    const c7 = codeOf(db, 'Lớp 7A2');
    const c9 = codeOf(db, 'Lớp 9A');
    const cFree = codeOf(db, 'Lớp tự tạo');
    check('Tạo đủ 4 lớp', !!(c8 && c7 && c9 && cFree));

    await go(T, '#/teacher?class=' + c8);
    check('Lớp chưa có danh sách hiện ô nhập sổ điểm', await T.isVisible('#roster-import'));
    // Dán thẳng từ Excel: dòng tiêu đề + cột ngày sinh, dân tộc — chỉ STT + họ tên được giữ.
    const TAB = String.fromCharCode(9);
    const NL = String.fromCharCode(10);
    const pasted = ['STT', 'Họ và tên', 'Ngày sinh'].join(TAB) + NL +
      ROSTER_8A4.map((n, i) => [i + 1, n, '0' + (i + 1) + '/01/2012', 'Kinh'].join(TAB)).join(NL) + NL + NL;
    await T.fill('#roster-import', pasted);
    await T.locator('section:has(#roster-import) select').selectOption('8');
    await T.click('button:has-text("Lưu danh sách")');
    await T.waitForSelector('#official-roster');
    const saved = db.docs.get('classes/' + c8 + '/roster/main');
    check('Lưu danh sách 3 em đúng STT', saved && saved.students.length === 3 && saved.students[2].no === 3 && saved.students[2].name === 'Phan Thu Cúc', JSON.stringify(saved));
    check('Lớp được gắn khối 8 và sĩ số 3', db.docs.get('classes/' + c8).grade === 8 && db.docs.get('classes/' + c8).rosterSize === 3);
    check('Ban đầu 0/3 em đã vào app', await T.isVisible('text=0/3 em đã vào app'));

    // Hai lớp còn lại nhập qua API (giống công cụ nhập hàng loạt).
    check('Dán từ Excel không lưu ngày sinh / dân tộc / dòng tiêu đề', saved && saved.students.every((s) => !/2012|Kinh|STT|Họ và tên/.test(s.name)), JSON.stringify(saved && saved.students));
    const r7 = await T.evaluate((c) => window.AM.classroom.saveRoster(c, [{ no: 1, name: 'Mai Thanh Dung' }, { no: 2, name: 'Tạ Quốc Huy' }], 7).then((r) => r.length), c7);
    const r9 = await T.evaluate((c) => window.AM.classroom.saveRoster(c, [{ no: 1, name: 'Kiều Hải Nam' }], 9).then((r) => r.length), c9);
    check('Nhập danh sách 7A2 và 9A', r7 === 2 && r9 === 1);

    step('[2] Học sinh vào lớp và chọn đúng tên mình');
    const S1 = await newPage(browser, db, 'HS1', errors);
    await register(S1, 'student', 'Lý Minh An', 'vietanh@test.vn');
    // Gõ mã chữ thường, có gạch nối và dấu cách như học sinh hay gõ.
    await joinWithCode(S1, ' ' + c8.slice(0, 3).toLowerCase() + '-' + c8.slice(3) + ' ');
    check('Học sinh thấy danh sách tên để chọn', await S1.isVisible('#roster-pick'));
    check('Tên trùng khớp được chọn sẵn', (await S1.locator('#roster-pick').inputValue()) === '1');
    await S1.click('button:has-text("Vào lớp này")');
    await S1.waitForTimeout(900);
    const m1 = db.docs.get('classes/' + c8 + '/members/' + uidOf(db, 'vietanh@test.vn'));
    check('Dòng thành viên ghi rosterNo = 1 và tên đã chọn', m1 && m1.rosterNo === 1 && m1.rosterName === 'Lý Minh An', JSON.stringify(m1));

    const S2 = await newPage(browser, db, 'HS2', errors);
    await register(S2, 'student', 'Bình Đỗ', 'bao@test.vn');
    await joinWithCode(S2, c8);
    check('Tên không khớp thì chưa chọn sẵn', (await S2.locator('#roster-pick').inputValue()) === '');
    await S2.click('button:has-text("Vào lớp này")');
    await S2.waitForTimeout(400);
    check('Chưa chọn tên thì không cho vào lớp', await S2.isVisible('text=Em hãy chọn đúng họ tên'));
    check('Chưa ghi dòng thành viên khi chưa chọn tên', !db.docs.has('classes/' + c8 + '/members/' + uidOf(db, 'bao@test.vn')));
    await S2.locator('#roster-pick').selectOption('2');
    await S2.click('button:has-text("Vào lớp này")');
    await S2.waitForTimeout(900);
    check('Chọn tên xong vào lớp được', db.docs.get('classes/' + c8 + '/members/' + uidOf(db, 'bao@test.vn'))?.rosterNo === 2);

    const S3 = await newPage(browser, db, 'HS3', errors);
    await register(S3, 'student', 'Học sinh mới chuyển', 'moi@test.vn');
    await joinWithCode(S3, c8);
    await S3.locator('#roster-pick').selectOption('0');
    await S3.click('button:has-text("Vào lớp này")');
    await S3.waitForTimeout(900);
    const m3 = db.docs.get('classes/' + c8 + '/members/' + uidOf(db, 'moi@test.vn'));
    check('"Không có tên" vẫn vào lớp, rosterNo = null', m3 && m3.rosterNo === null, JSON.stringify(m3));

    const S4 = await newPage(browser, db, 'HS4', errors);
    await register(S4, 'student', 'Em lớp tự tạo', 'tutao@test.vn');
    await joinWithCode(S4, cFree);
    check('Lớp không có danh sách: không hiện ô chọn tên', !(await S4.isVisible('#roster-pick')));
    await S4.click('button:has-text("Vào lớp này")');
    await S4.waitForTimeout(900);
    check('Lớp không có danh sách vẫn vào bình thường', db.docs.has('classes/' + cFree + '/members/' + uidOf(db, 'tutao@test.vn')));

    step('[3] Giáo viên thấy bao nhiêu em đã vào app');
    await go(T, '#/teacher?class=' + c8);
    await T.waitForSelector('#official-roster');
    check('Hiện 2/3 em đã vào app', await T.isVisible('text=2/3 em đã vào app'));
    await T.click('#official-roster button:has-text("Chưa vào")');
    const missingRows = await T.locator('#official-roster tbody tr').allInnerTexts();
    check('Lọc "Chưa vào" chỉ còn Phan Thu Cúc', missingRows.length === 1 && /Phan Thu Cúc/.test(missingRows[0]), JSON.stringify(missingRows));
    check('Tài khoản ngoài danh sách được nêu tên', await T.isVisible('text=chưa khớp tên nào trong sổ điểm'));
    await go(T, '#/teacher');
    await T.waitForTimeout(800);
    check('Trang danh sách lớp hiện số em đã vào app từng lớp', await T.isVisible('text=Lớp 8 · 2/3 em đã vào app'));
    check('Trang danh sách lớp hiện tổng học sinh theo sổ điểm', await T.isVisible('text=học sinh theo sổ điểm'));
    const totals = await T.locator('.stat-tile, .stat').allInnerTexts().catch(() => []);
    check('Tổng: 6 em theo sổ, 2/6 đã vào app', totals.join(' | ').includes('2/6'), totals.join(' | '));

    step('[3b] Sổ điểm được đánh số lại: không ghép nhầm em');
    await T.evaluate((c) => window.AM.classroom.saveRoster(c, [
      { no: 1, name: 'Em Mới Chuyển Đến' }, { no: 2, name: 'Đỗ Gia Bình' }, { no: 3, name: 'Phan Thu Cúc' }, { no: 4, name: 'Lý Minh An' },
    ], 8), c8);
    await go(T, '#/teacher?class=' + c8);
    await T.waitForSelector('#official-roster');
    const rowsAfter = await T.locator('#official-roster tbody tr').allInnerTexts();
    check('Em đã chọn tên vẫn khớp đúng dòng mới (STT 4)', /Lý Minh An.*Đã vào app/s.test(rowsAfter[3] || ''), JSON.stringify(rowsAfter));
    check('Em mới ở STT 1 không bị gán nhầm tài khoản', /Chưa vào app/.test(rowsAfter[0] || ''), JSON.stringify(rowsAfter));
    check('Hiện 2/4 em đã vào app', await T.isVisible('text=2/4 em đã vào app'));

    step('[4] Giao đề: bắt buộc chọn lớp, khối lấy theo lớp');
    await go(T, '#/exams');
    await T.waitForTimeout(600);
    check('Giáo viên nhiều lớp phải chọn lớp trước khi giao đề', await T.isVisible('#exam-class-picker'));
    check('Danh sách chọn lớp có 8A4 (Lớp 8, sĩ số 4)', await T.isVisible('#exam-class-picker >> text=Lớp 8 · Sĩ số 4'));
    check('Chưa chọn lớp thì không hiện form tải đề', !(await T.isVisible('text=Tải đề lên')) && !(await T.isVisible('input[type=file]')));
    await T.click('#exam-class-picker a:has-text("Lớp 7A2")');
    await T.waitForTimeout(900);
    const gradeSelected = await T.evaluate(() =>
      [...document.querySelectorAll('select')].map((s) => s.options[s.selectedIndex] && s.options[s.selectedIndex].text),
    );
    check('Form giao đề lớp 7A2 chọn sẵn khối Lớp 7', gradeSelected.includes('Lớp 7'), JSON.stringify(gradeSelected));
    check('Đúng lớp đang chọn', await T.isVisible('.ex-chip.is-active:has-text("Lớp 7A2")'));

    step('[5] Quyền Firestore của danh sách lớp');
    const tUid = uidOf(db, 'nga@test.vn');
    const s1Uid = uidOf(db, 'vietanh@test.vn');
    const rosterPath = 'classes/' + c8 + '/roster/main';
    check('Học sinh đọc được danh sách lớp (để chọn tên)', !db.handle('get', { uid: s1Uid, path: rosterPath }).error);
    check('Chưa đăng nhập không đọc được', !!db.handle('get', { uid: null, path: rosterPath }).error);
    check('Học sinh không sửa được danh sách', !!db.handle('set', { uid: s1Uid, path: rosterPath, data: { students: [{ no: 1, name: 'X' }] } }).error);
    check('Học sinh không liệt kê được roster', !!db.handle('list', { uid: s1Uid, path: 'classes/' + c8 + '/roster' }).error);
    const T2 = await newPage(browser, db, 'GV2', errors);
    await register(T2, 'teacher', 'Thầy Khác', 'khac@test.vn');
    const t2Uid = uidOf(db, 'khac@test.vn');
    check('Giáo viên lớp khác không sửa được danh sách', !!db.handle('set', { uid: t2Uid, path: rosterPath, data: { students: [{ no: 1, name: 'X' }] } }).error);
    const tooMany = Array.from({ length: 81 }, (_, i) => ({ no: i + 1, name: 'HS ' + (i + 1) }));
    check('Danh sách quá 80 em bị từ chối', !!db.handle('set', { uid: tUid, path: rosterPath, data: { students: tooMany } }).error);
    check('Khoá lạ trong danh sách bị từ chối', !!db.handle('set', { uid: tUid, path: rosterPath, data: { students: [{ no: 1, name: 'A' }], dob: 'x' } }).error);
    const memberPath = 'classes/' + c8 + '/members/' + s1Uid;
    const mem = db.docs.get(memberPath);
    check('STT không phải số nguyên bị từ chối', !!db.handle('set', { uid: s1Uid, path: memberPath, data: { ...mem, rosterNo: 'abc' } }).error);
    check('Tên chọn quá dài bị từ chối', !!db.handle('set', { uid: s1Uid, path: memberPath, data: { ...mem, rosterName: 'x'.repeat(81) } }).error);
    check('Tài liệu khác "main" bị từ chối', !!db.handle('set', { uid: tUid, path: 'classes/' + c8 + '/roster/khac', data: { students: [{ no: 1, name: 'A' }] } }).error);

    step('[6] Xoá lớp xoá luôn danh sách lớp');
    await go(T, '#/teacher?class=' + c9);
    await T.waitForSelector('#official-roster');
    await T.click('button[title="Xoá lớp"]');
    await T.waitForTimeout(1200);
    check('Lớp 9A bị xoá', !db.docs.has('classes/' + c9));
    check('Danh sách lớp 9A không còn mồ côi', !db.docs.has('classes/' + c9 + '/roster/main'));
  } catch (err) {
    check('Kịch bản chạy hết không lỗi', false, err.stack);
  } finally {
    await browser.close();
    close();
  }
  console.log('\nLỗi JS trên trang (' + errors.length + '):\n' + errors.join('\n'));
  const ok = results.filter(Boolean).length;
  console.log('\nKẾT QUẢ: ' + ok + '/' + results.length + ' đạt');
  process.exit(ok === results.length && errors.length === 0 ? 0 : 1);
})();
