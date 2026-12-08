// Kiểm tra nhanh bản đang chạy thật (CHỈ ĐỌC — không tạo tài khoản, không ghi dữ liệu).
//   node prod-smoke.js https://adaptivemath-main.vercel.app
'use strict';
const { chromium } = require('playwright');

const BASE = (process.argv[2] || 'https://adaptivemath-main.vercel.app').replace(/\/$/, '');
const API = process.argv[3] || 'https://adaptivemath-api-b7td.onrender.com';
const results = [];
const check = (n, ok, d) => {
  results.push(ok);
  console.log((ok ? '  ✔ ' : '  ✘ ') + n + (!ok && d ? '  →  ' + d : ''));
};

(async () => {
  const health = await fetch(API + '/health').then((r) => r.json()).catch((e) => ({ error: e.message }));
  check('Render /health trả ok', health.ok === true, JSON.stringify(health));
  const tutor = await fetch(BASE + '/api/tutor', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  check('Vercel → Render /api/tutor chặn khi chưa đăng nhập (401)', tutor.status === 401, 'HTTP ' + tutor.status);
  const js = await fetch(BASE + '/js/core/classroom.js').then((r) => r.text());
  check('Bản web có tính năng danh sách lớp', js.includes('matchRoster') && js.includes("replace(/[^A-Z0-9]/g, '')"));
  const rules = await fetch(BASE + '/js/views/exams.js').then((r) => r.text());
  check('Bản web có bước chọn lớp khi giao đề', rules.includes('exam-class-picker'));

  const browser = await chromium.launch();
  const errors = [];
  try {
    for (const vp of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
      const page = await browser.newPage({ viewport: vp });
      page.on('pageerror', (e) => errors.push(vp.width + ': ' + e.message));
      page.on('console', (m) => {
        if (m.type() === 'error' && !/favicon|404/.test(m.text())) errors.push(vp.width + ': ' + m.text());
      });
      await page.goto(BASE + '/#/login', { waitUntil: 'networkidle', timeout: 60000 });
      await page.waitForFunction(() => window.AM && window.AM.auth && window.AM.auth.state.resolved, null, { timeout: 30000 });
      check('[' + vp.width + 'px] Firebase khởi động, trang đăng nhập hiện', await page.isVisible('input[type=email]'));
      check('[' + vp.width + 'px] Không trang lỗi', !(await page.isVisible('text=Trang này gặp sự cố')));
      // Sai mật khẩu: Firebase thật phải trả lỗi rõ ràng, không treo.
      await page.fill('input[type=email]', 'khong-ton-tai-' + Date.now() + '@example.com');
      await page.fill('input[type=password]', 'saimatkhau1');
      await page.click('button.btn-primary.btn-block');
      await page.waitForTimeout(4000);
      check('[' + vp.width + 'px] Đăng nhập sai báo lỗi, không vào app', !(await page.evaluate(() => window.AM.auth.isSignedIn())));
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log('\nLỗi JS (' + errors.length + '):\n' + errors.join('\n'));
  const ok = results.filter(Boolean).length;
  console.log('\nKẾT QUẢ: ' + ok + '/' + results.length + ' đạt');
  process.exit(ok === results.length ? 0 : 1);
})();
