/**
 * Làm sạch dữ liệu học sinh gửi lên: tin nhắn, ảnh tự chụp, tên ảnh đề trong kho tĩnh.
 */
const MAX_UPLOADS = 2;
const MAX_UPLOAD_B64 = 2_800_000; // ≈ 2 MB ảnh
export const MAX_REFS = 4;
export const REF_RE = /^g[6-9][ab]\/\d{4}(s\d?)?(-\d)?\.webp$/;
const MIME_OK = ['image/jpeg', 'image/png', 'image/webp'];
export const TOPIC_RE = /^[6-9]-C\d{1,2}-B\d{1,2}$/;

function bytesToB64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** Ảnh đề/lời giải lấy thẳng từ kho tĩnh của chính site — client chỉ gửi tên file. */
export async function loadRefs(refs, request, env, fetchImpl, signal) {
  const list = (refs || []).filter((r) => typeof r === 'string' && REF_RE.test(r)).slice(0, MAX_REFS);
  const loaded = await Promise.all(
    list.map(async (ref) => {
      const url = new URL('/data/exercises/img/' + ref, request.url);
      const res = env.ASSETS ? await env.ASSETS.fetch(url) : await fetchImpl(url, { signal });
      return res.ok ? { mime: 'image/webp', data: bytesToB64(await res.arrayBuffer()) } : null;
    }),
  );
  return loaded.filter(Boolean);
}

export function cleanUploads(images) {
  const out = [];
  for (const img of (images || []).slice(0, MAX_UPLOADS)) {
    if (!img || MIME_OK.indexOf(img.mime) === -1) continue;
    if (typeof img.data !== 'string' || img.data.length > MAX_UPLOAD_B64) continue;
    if (!/^[A-Za-z0-9+/=]+$/.test(img.data)) continue;
    out.push({ mime: img.mime, data: img.data });
  }
  return out;
}

export function cleanMessages(messages) {
  const out = [];
  for (const m of (messages || []).slice(-6)) {
    if (!m || typeof m.text !== 'string') continue;
    out.push({ role: m.role === 'model' ? 'model' : 'user', text: m.text.slice(0, 4000) });
  }
  // Gemini cần lượt đầu và lượt cuối là của người hỏi.
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

/** Hồ sơ năng lực gửi lên để lập lộ trình — chặn mọi giá trị ngoài khoảng. */
export function cleanSummary(sm) {
  sm = sm && typeof sm === 'object' ? sm : {};
  const topics = (Array.isArray(sm.topics) ? sm.topics : [])
    .filter((t) => t && TOPIC_RE.test(String(t.id)))
    .slice(0, 40)
    .map((t) => ({
      id: String(t.id),
      title: String(t.title || '').slice(0, 120),
      chapter: Number(t.chapter) || 0,
      chapterTitle: String(t.chapterTitle || '').slice(0, 120),
      mastery: Math.max(0, Math.min(1, Number(t.mastery) || 0)),
      tested: !!t.tested,
      practiced: !!t.practiced,
      exDone: Number(t.exDone) || 0,
      exStuck: Number(t.exStuck) || 0,
      exTotal: Number(t.exTotal) || 0,
      errors: Number(t.errors) || 0,
    }));
  const grade = [6, 7, 8, 9].indexOf(Number(sm.grade)) !== -1 ? Number(sm.grade) : null;
  return {
    grade,
    goal: String(sm.goal || '').slice(0, 80),
    target: Math.max(0.5, Math.min(1, Number(sm.target) || 0.75)),
    dailyMinutes: Math.max(15, Math.min(180, Number(sm.dailyMinutes) || 45)),
    daysLeft: sm.daysLeft == null ? null : Math.max(0, Math.min(400, Number(sm.daysLeft) || 0)),
    theta: typeof sm.theta === 'number' ? sm.theta : null,
    weeks: Math.max(1, Math.min(4, Number(sm.weeks) || 2)),
    signals: sm.signals && typeof sm.signals === 'object' ? sm.signals : null,
    recent: Array.isArray(sm.recent) ? sm.recent.slice(0, 10) : [],
    topics,
  };
}
