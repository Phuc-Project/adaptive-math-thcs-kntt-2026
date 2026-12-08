/**
 * Cache câu trả lời "một chạm" — dùng chung cho mọi học sinh, bền 30 ngày.
 *
 * Ưu tiên KV (binding TUTOR_CACHE); không có KV thì dùng Cache API nếu môi
 * trường có (Cloudflare). Trên Render không có cả hai: cache tự tắt, không lỗi.
 */
const CACHE_TTL = 30 * 24 * 3600;

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function cacheRequest(request, key) {
  return new Request(new URL('/__tutor_cache/' + key, request.url).toString());
}

export async function cacheGet(env, request, key) {
  try {
    if (env.TUTOR_CACHE) return await env.TUTOR_CACHE.get('t:' + key);
    if (typeof caches !== 'undefined' && caches.default) {
      const hit = await caches.default.match(cacheRequest(request, key));
      return hit ? await hit.text() : null;
    }
  } catch (e) {
    /* cache hỏng không được làm hỏng câu trả lời */
  }
  return null;
}

export async function cachePut(env, request, key, text) {
  try {
    if (env.TUTOR_CACHE) return await env.TUTOR_CACHE.put('t:' + key, text, { expirationTtl: CACHE_TTL });
    if (typeof caches !== 'undefined' && caches.default) {
      await caches.default.put(
        cacheRequest(request, key),
        new Response(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=' + CACHE_TTL } }),
      );
    }
  } catch (e) {
    /* bỏ qua */
  }
}
