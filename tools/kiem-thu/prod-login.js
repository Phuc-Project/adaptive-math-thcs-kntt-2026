// Đăng nhập thử trên bản web thật (Vercel) bằng giao diện. Chỉ đọc: không tạo lớp, không ghi dữ liệu.
//   PROD_EMAIL=... PROD_PASSWORD=... node prod-login.js https://adaptivemath-main.vercel.app
'use strict';
const path = require('path');
const { chromium } = require('playwright');

const BASE = (process.argv[2] || 'https://adaptivemath-main.vercel.app').replace(/\/$/, '');
const email = process.env.PROD_EMAIL;
const password = process.env.PROD_PASSWORD;
const SHOTS = path.join(__dirname, 'anh-chup', 'prod');

(async () => {
  if (!email || !password) throw new Error('Cần PROD_EMAIL và PROD_PASSWORD');
  require('fs').mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(BASE + '/#/login', { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForFunction(() => window.AM && window.AM.auth && window.AM.auth.state.resolved, null, { timeout: 30000 });
    await page.fill('input[type=email]', email);
    await page.fill('input[type=password]', password);
    await page.click('button.btn-primary.btn-block');
    await page.waitForTimeout(6000);
    const signedIn = await page.evaluate(() => window.AM.auth.isSignedIn());
    console.log('Đăng nhập:', signedIn ? 'THÀNH CÔNG' : 'THẤT BẠI');
    if (!signedIn) {
      const msg = await page.locator('.banner, [role=alert], .error, .form-error').allInnerTexts().catch(() => []);
      console.log('Thông báo trên trang:', JSON.stringify(msg));
      await page.screenshot({ path: path.join(SHOTS, 'dang-nhap-that-bai.png') });
    } else {
      const info = await page.evaluate(() => ({ role: window.AM.auth.role(), name: window.AM.auth.displayName() }));
      console.log('Vai trò:', info.role, '| Tên:', info.name);
      await page.evaluate(() => (location.hash = '#/teacher'));
      await page.waitForTimeout(5000);
      console.log('Trang lớp:', (await page.locator('main, #app').first().innerText()).slice(0, 800));
      await page.screenshot({ path: path.join(SHOTS, 'lop-cua-toi.png'), fullPage: true });
    }
  } finally {
    console.log('Lỗi JS:', errors.length ? errors : 'không');
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
