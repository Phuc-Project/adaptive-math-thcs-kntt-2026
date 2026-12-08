/**
 * /api/tutor — Gia sư AI.
 *
 * Vì sao cần máy chủ: khóa Gemini mà nằm trong JavaScript của trang thì ai mở
 * F12 cũng lấy được. Máy chủ giữ khóa trong biến môi trường, xác thực học sinh
 * bằng Firebase ID token, tự dựng prompt sư phạm (js/core/tutorPrompt.js) rồi
 * chuyển tiếp câu trả lời của Gemini về trình duyệt theo dạng luồng (SSE).
 *
 * Biến môi trường:
 *   GEMINI_API_KEY      (bắt buộc)
 *   GEMINI_MODEL        (tuỳ chọn) — mặc định thử lần lượt MODEL_FALLBACKS
 *   GEMINI_MODEL_STRONG (tuỳ chọn) — model mạnh hơn cho "Lời giải chi tiết" và "Kiểm tra bài làm"
 *   TUTOR_THINKING      (tuỳ chọn) — ép mức suy nghĩ: minimal|low|medium|high
 *   TUTOR_CACHE         (tuỳ chọn, binding KV) — cache câu trả lời dùng chung
 *   FIREBASE_PROJECT_ID (tuỳ chọn) — mặc định adaptivemath-tmhp-2026
 *   TUTOR_REQUIRE_AUTH  (tuỳ chọn) — "0" để tắt xác thực khi thử nghiệm
 *
 * Hai tác vụ:
 *   task "chat" (mặc định) — hỏi đáp về một bài → text/event-stream
 *   task "roadmap" — lập lộ trình từ hồ sơ năng lực → JSON { plan, model }
 */
import promptLib from '../../js/core/tutorPrompt.js';
import knowledgeLib from '../../js/core/tutorKnowledge.js';
import { json } from '../lib/http.js';
import { verifyFirebaseToken, resetJwksCache, DEFAULT_PROJECTS } from '../lib/firebase-auth.js';
import { retryAfter, resetRateLimit } from '../lib/rate-limit.js';
import { MODEL_FALLBACKS, GEMINI_BASE, callGemini, geminiErrorMessage, googleMessage, usageOf } from '../lib/gemini.js';
import { SSE_HEADERS, streamToClient, sseOnce } from '../lib/sse.js';
import { sha256Hex, cacheGet, cachePut } from '../lib/cache.js';
import { MAX_REFS, REF_RE, TOPIC_RE, loadRefs, cleanUploads, cleanMessages, cleanSummary } from '../lib/input.js';

export { verifyFirebaseToken };

/** Chỉ dùng trong kiểm thử: xoá cache khoá Google và bộ đếm tần suất. */
export function _resetJwksCache() {
  resetJwksCache();
  resetRateLimit();
}

async function authenticate(request, env, fetchImpl) {
  if (env.TUTOR_REQUIRE_AUTH === '0') return { uid: 'anon' };
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  try {
    const claims = await verifyFirebaseToken(token, [env.FIREBASE_PROJECT_ID, ...DEFAULT_PROJECTS].filter(Boolean), fetchImpl);
    return { uid: claims.aud + ':' + claims.sub };
  } catch (e) {
    const code = String(e.message);
    return {
      response: json(401, {
        error:
          code === 'token-expired'
            ? 'Phiên đăng nhập đã hết hạn — em tải lại trang rồi hỏi lại nhé.'
            : 'Cần đăng nhập để dùng Gia sư AI (' + code + ').',
        code,
      }),
    };
  }
}

export async function handleTutor(request, env, fetchImpl = fetch, waitUntil = null, readPayload = () => request.json()) {
  if (!env.GEMINI_API_KEY) {
    return json(503, { error: 'Máy chủ chưa cấu hình GEMINI_API_KEY (Vercel → Settings → Environment Variables), cần Redeploy sau khi thêm.' });
  }

  const who = await authenticate(request, env, fetchImpl);
  if (who.response) return who.response;
  if (request.signal.aborted) return json(408, { error: 'Yêu cầu đã bị huỷ.' });
  const wait = retryAfter(who.uid);
  if (wait) {
    return json(429, { error: 'Em hỏi nhanh quá — nghỉ vài phút rồi hỏi tiếp nhé.' }, { 'Retry-After': String(wait) });
  }

  let req;
  try {
    req = await readPayload();
  } catch (e) {
    return json(400, { error: 'Dữ liệu gửi lên không hợp lệ.' });
  }
  // The Node adapter supplies a bounded reader and can return HTTP 413.
  if (req instanceof Response) return req;
  if (!req || typeof req !== 'object' || Array.isArray(req)) {
    return json(400, { error: 'Dữ liệu gửi lên không hợp lệ.' });
  }
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(100_000)]);
  if (req.task === 'roadmap') return handleRoadmap(req, env, fetchImpl, signal);

  for (const key of ['messages', 'images', 'imageRefs', 'solutionRefs']) {
    if (req[key] != null && !Array.isArray(req[key])) {
      return json(400, { error: 'Dữ liệu gửi lên không hợp lệ.' });
    }
  }

  const messages = cleanMessages(req.messages);
  if (!messages.length || messages[messages.length - 1].role !== 'user') {
    return json(400, { error: 'Thiếu câu hỏi.' });
  }

  const mode = promptLib.MODES[req.mode] ? req.mode : 'ask';
  const uploads = cleanUploads(req.images);
  const refs = (req.imageRefs || []).filter((r) => typeof r === 'string' && REF_RE.test(r)).slice(0, MAX_REFS);
  const solRefs = (req.solutionRefs || []).filter((r) => typeof r === 'string' && REF_RE.test(r)).slice(0, 2);
  const context = req.context && typeof req.context === 'object' ? req.context : {};
  // Kiến thức SGK của đúng chủ đề — máy chủ tự tra theo mã, không nhận nội dung từ client.
  const knowledge = TOPIC_RE.test(String(context.topicId || '')) ? knowledgeLib.forTopic(String(context.topicId)) : '';

  // 1) Cache: câu hỏi một chạm về cùng một bài → trả lại ngay, không tốn lượt gọi Gemini.
  const keyParts = promptLib.cacheKeyParts({ mode, quick: !!req.quick, messages, uploads, imageRefs: refs, solutionRefs: solRefs, context });
  const cacheKey = keyParts ? await sha256Hex(keyParts) : null;
  if (cacheKey) {
    const hit = await cacheGet(env, request, cacheKey);
    if (hit) return sseOnce(hit, { cached: true });
  }

  // 2) Trả luồng ngay; ảnh đề/lời giải và lời gọi Gemini chạy bên trong luồng.
  const onComplete = cacheKey
    ? (text) => {
        const p = cachePut(env, request, cacheKey, text);
        if (waitUntil) waitUntil(p);
      }
    : null;
  const stream = streamToClient(async () => {
    const [refImages, solImages] = await Promise.all([
      loadRefs(refs, request, env, fetchImpl, signal),
      promptLib.MODE_CFG[mode].solImg ? loadRefs(solRefs, request, env, fetchImpl, signal) : Promise.resolve([]),
    ]);
    const body = promptLib.buildGeminiBody({ mode, context, messages, refImages, solImages, uploads, knowledge, codeExecution: env.TUTOR_CODE_EXEC !== '0' });
    const strong = (mode === 'solution' || mode === 'check') && env.GEMINI_MODEL_STRONG ? String(env.GEMINI_MODEL_STRONG) : null;
    return callGemini(body, env, fetchImpl, 'stream', signal, strong);
  }, onComplete);
  return new Response(stream, { headers: SSE_HEADERS });
}

/**
 * Lộ trình AI: gọi generateContent (không stream) với responseSchema, rồi kiểm lại JSON.
 * Phản hồi được mở ngay và giữ kết nối bằng dấu cách (JSON.parse bỏ qua khoảng
 * trắng đầu). Lỗi trả về trong cùng thân JSON: { error }.
 */
export async function handleRoadmap(req, env, fetchImpl = fetch, signal) {
  const sm = cleanSummary(req.summary);
  if (!sm.grade || sm.topics.length === 0) {
    return json(400, { error: 'Thiếu dữ liệu hồ sơ năng lực để lập lộ trình.' });
  }
  const body = promptLib.buildRoadmapBody(sm);
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const ping = setInterval(() => {
        try {
          controller.enqueue(enc.encode(' '));
        } catch (e) {
          /* đã đóng */
        }
      }, 5000);
      let out;
      try {
        out = await buildRoadmap(body, sm, env, fetchImpl, signal);
      } catch (e) {
        out = { error: e && e.status !== undefined ? geminiErrorMessage(e) : 'Gia sư AI đang gặp lỗi, em thử lại nhé.' };
      }
      clearInterval(ping);
      controller.enqueue(enc.encode(JSON.stringify(out)));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' },
  });
}

async function buildRoadmap(body, sm, env, fetchImpl, signal) {
  const { res, model } = await callGemini(body, env, fetchImpl, 'generate', signal);
  let raw = null;
  let usageMeta = null;
  let finish = null;
  try {
    const data = await res.json();
    usageMeta = data.usageMetadata || null;
    const cand = (data.candidates || [])[0];
    finish = cand && cand.finishReason;
    const text = ((cand && cand.content && cand.content.parts) || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
    raw = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch (e) {
    return {
      error:
        finish === 'MAX_TOKENS'
          ? 'Lộ trình AI dài quá nên bị cắt. Em chọn số tuần ít hơn rồi thử lại nhé.'
          : 'Gia sư AI trả về lộ trình không đọc được, em thử lại nhé.',
    };
  }
  const plan = promptLib.sanitizeRoadmap(raw, sm.topics.map((t) => t.id), sm.dailyMinutes);
  if (!plan) return { error: 'Lộ trình AI trả về không hợp lệ, em thử lại nhé.' };
  return { plan, model, usage: usageOf(usageMeta) };
}

/**
 * GET /api/tutor — kiểm tra nhanh cấu hình máy chủ (không lộ khóa):
 * có GEMINI_API_KEY chưa, khóa có hợp lệ không, model nào dùng được.
 */
export async function handleHealth(env, fetchImpl = fetch) {
  const out = {
    ok: false,
    hasKey: !!env.GEMINI_API_KEY,
    requireAuth: env.TUTOR_REQUIRE_AUTH !== '0',
    model: env.GEMINI_MODEL || null,
    models: {},
  };
  if (!env.GEMINI_API_KEY) {
    out.error = 'Chưa đặt biến môi trường GEMINI_API_KEY (Vercel → Project → Settings → Environment Variables), rồi Redeploy.';
    return json(200, out);
  }
  const models = env.GEMINI_MODEL ? [env.GEMINI_MODEL].concat(MODEL_FALLBACKS) : MODEL_FALLBACKS;
  for (const m of models) {
    if (out.models[m]) continue;
    try {
      const res = await fetchImpl(GEMINI_BASE + m, { headers: { 'x-goog-api-key': env.GEMINI_API_KEY } });
      out.models[m] = res.ok ? 'ok' : res.status + ' ' + googleMessage(await res.text().catch(() => '')).slice(0, 120);
      if (res.ok && !out.ok) {
        out.ok = true;
        out.firstWorkingModel = m;
      }
    } catch (e) {
      out.models[m] = 'lỗi mạng';
    }
  }
  if (!out.ok) out.error = 'Không model nào dùng được với khóa hiện tại — xem chi tiết trong "models".';
  return json(200, out);
}

// Giao diện Pages Function (Cloudflare) — giữ để triển khai được ở đó nếu cần.
export async function onRequestPost(context) {
  return handleTutor(context.request, context.env, fetch, context.waitUntil ? context.waitUntil.bind(context) : null);
}

export async function onRequestGet(context) {
  return handleHealth((context && context.env) || {}, fetch);
}
