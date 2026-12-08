/**
 * Giới hạn tần suất theo tài khoản (trong bộ nhớ của một tiến trình).
 * 20 câu hỏi / 5 phút / tài khoản; tối đa 10.000 tài khoản được theo dõi cùng lúc.
 */
const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX = 20;
const MAX_RATE_ACCOUNTS = 10_000;
const hits = new Map();
let nextRateCleanup = 0;

/** 0 nếu được phép, ngược lại là số giây phải chờ. */
export function retryAfter(uid) {
  const now = Date.now();
  if (now >= nextRateCleanup) {
    for (const [key, list] of hits) {
      if (now - list.at(-1) >= RATE_WINDOW_MS) hits.delete(key);
    }
    nextRateCleanup = now + 60_000;
  }
  if (!hits.has(uid) && hits.size >= MAX_RATE_ACCOUNTS) return 60;
  const list = (hits.get(uid) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (list.length >= RATE_MAX) {
    return Math.ceil((RATE_WINDOW_MS - (now - list[0])) / 1000);
  }
  list.push(now);
  hits.set(uid, list);
  return 0;
}

/** Chỉ dùng trong kiểm thử. */
export function resetRateLimit() {
  hits.clear();
  nextRateCleanup = 0;
}
