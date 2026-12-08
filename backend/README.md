# Backend AdaptiveMath

```
backend/
├── server.mjs              Máy chủ Node chạy trên Render (/health, /api/tutor)
├── api/
│   └── tutor.js            API Gia sư AI: hỏi đáp (SSE), lộ trình AI, kiểm tra cấu hình
├── lib/
│   ├── firebase-auth.js    Xác thực Firebase ID token (RS256, JWKS của Google)
│   ├── rate-limit.js       Giới hạn 20 câu hỏi / 5 phút / tài khoản
│   ├── gemini.js           Gọi Gemini, tự chuyển model dự phòng, thông báo lỗi tiếng Việt
│   ├── sse.js              Luồng trả lời cho trình duyệt, giữ kết nối bằng ping
│   ├── cache.js            Cache câu trả lời dùng chung (KV / Cache API nếu có)
│   ├── input.js            Làm sạch tin nhắn, ảnh, hồ sơ năng lực gửi lên
│   └── http.js             Phản hồi JSON
└── database/
    ├── firestore.rules     Quy tắc bảo mật Firestore (triển khai bằng firebase deploy)
    ├── firestore.indexes.json
    └── scripts/
        ├── nhap-lop.mjs        Nhập lớp + danh sách học sinh từ sổ điểm cho một giáo viên
        └── nhap-lop-test.mjs   Kiểm thử công cụ trên Firebase Emulator
```

## Vì sao dữ liệu học tập không đi qua backend

Trình duyệt đọc/ghi Firestore trực tiếp (`js/core/*.js`), còn **quyền** nằm ở
`database/firestore.rules` và được Google thực thi trên máy chủ của Firestore.
Cách này giữ app chạy được cả khi máy chủ Render ngủ hoặc khởi động lại (gói
miễn phí), và học sinh làm bài không phụ thuộc một máy chủ duy nhất. Backend chỉ
làm việc trình duyệt không được phép làm: giữ khóa Gemini.

## Lệnh thường dùng

```bash
node backend/server.mjs                                    # chạy máy chủ (cần GEMINI_API_KEY)
firebase deploy --only firestore:rules --account tmhp369@gmail.com   # đưa quy tắc lên
TEACHER_EMAIL=... TEACHER_PASSWORD=... node backend/database/scripts/nhap-lop.mjs roster.json --dry-run
```

Giáo viên đăng nhập bằng Google (không có mật khẩu): đặt `ADMIN_ACCESS_TOKEN`
(token OAuth của chủ project) và `TEACHER_UID` thay cho mật khẩu.

`functions/api/tutor.js` chỉ còn là lối vào cũ trỏ tới `api/tutor.js`, vì lệnh
build trên dashboard Render vẫn kiểm tra đường dẫn đó.
