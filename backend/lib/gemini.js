/**
 * Gọi Gemini có chuyển model dự phòng, và dịch lỗi của Google sang tiếng Việt.
 */
import promptLib from '../../js/core/tutorPrompt.js';

export const MODEL_FALLBACKS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'];
export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

/** Lấy câu thông báo lỗi của Google (error.message) từ thân phản hồi. */
export function googleMessage(text) {
  try {
    const j = JSON.parse(text);
    return (j && j.error && j.error.message) || '';
  } catch (e) {
    return String(text || '').slice(0, 200);
  }
}

/**
 * Thử lần lượt các model. Với mỗi model, body được chỉnh cho hợp (adaptBody).
 * Model từ chối tham số tuỳ chọn (400) thì gửi lại một lần bản tối giản.
 *
 * Chuyển sang model kế tiếp khi model hiện tại không dùng được: 404, 403, 429,
 * 500/503 hoặc lỗi mạng. Khóa sai (400 "API key not valid") thì dừng ngay.
 */
export async function callGemini(body, env, fetchImpl, method, signal, preferModel) {
  let models = env.GEMINI_MODEL ? [env.GEMINI_MODEL].concat(MODEL_FALLBACKS.filter((m) => m !== env.GEMINI_MODEL)) : MODEL_FALLBACKS;
  if (preferModel) models = [preferModel].concat(models.filter((m) => m !== preferModel));
  const path = method === 'generate' ? ':generateContent' : ':streamGenerateContent?alt=sse';
  const tried = [];
  let last = null;
  for (const model of models) {
    signal?.throwIfAborted();
    let payload = promptLib.adaptBody(body, model, env.TUTOR_THINKING);
    for (let attempt = 0; attempt < 2; attempt++) {
      let res;
      try {
        res = await fetchImpl(GEMINI_BASE + model + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
          body: JSON.stringify(payload),
          signal,
        });
      } catch (e) {
        last = { status: 0, text: String((e && e.message) || e) };
        break;
      }
      if (res.ok) return { res, model };
      last = { status: res.status, text: await res.text().catch(() => '') };
      if (res.status !== 400 || attempt === 1) break;
      if (/API key/i.test(last.text)) break;
      payload = promptLib.stripOptional(payload);
    }
    tried.push(model + ':' + last.status);
    if (last.status === 400 && /API key/i.test(last.text)) break;
    if ([0, 404, 403, 429, 500, 503].indexOf(last.status) === -1) break;
  }
  const err = new Error('gemini ' + (last ? last.status : '?'));
  err.status = last ? last.status : 502;
  err.detail = last ? googleMessage(last.text) : '';
  err.tried = tried;
  throw err;
}

/** Thông báo lỗi tiếng Việt, đủ cụ thể để biết phải sửa gì. */
export function geminiErrorMessage(e) {
  const d = String((e && e.detail) || '');
  if (/API key not valid|API_KEY_INVALID|API key expired/i.test(d)) {
    return 'Khóa GEMINI_API_KEY trên máy chủ không hợp lệ hoặc đã hết hạn. Tạo khóa mới tại aistudio.google.com rồi cập nhật biến môi trường và Redeploy.';
  }
  if (e && e.status === 429) return 'Gia sư AI đang quá tải hoặc đã hết hạn mức miễn phí hôm nay, em thử lại sau ít phút nhé.';
  if (e && e.status === 403) return 'Khóa Gemini không có quyền gọi model (403). Kiểm tra khóa API và dự án Google AI Studio.';
  if (e && e.status === 404) return 'Không tìm thấy model Gemini phù hợp (404). Đặt biến GEMINI_MODEL, ví dụ gemini-2.5-flash.';
  if (e && e.status === 0) return 'Máy chủ không kết nối được tới Gemini (lỗi mạng).';
  return 'Không gọi được Gemini (' + ((e && e.status) || 'lỗi mạng') + (d ? ': ' + d.slice(0, 160) : '') + ').';
}

export function usageOf(meta) {
  if (!meta) return null;
  return {
    in: meta.promptTokenCount || 0,
    out: meta.candidatesTokenCount || 0,
    think: meta.thoughtsTokenCount || 0,
    cached: meta.cachedContentTokenCount || 0,
  };
}
