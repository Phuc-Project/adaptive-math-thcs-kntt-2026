/**
 * Xác thực Firebase ID token (RS256) bằng WebCrypto — không cần thư viện ngoài.
 * Khoá công khai (JWKS) của Google được cache theo Cache-Control của chính Google.
 */
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

/** Các project Firebase mà máy chủ chấp nhận token. */
export const DEFAULT_PROJECTS = ['adaptivemath-tmhp-2026', 'adaptivemath-36726'];

let jwksCache = { keys: null, until: 0 };
let jwksRefresh;

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getJwks(fetchImpl) {
  if (jwksCache.keys && Date.now() < jwksCache.until) return jwksCache.keys;
  jwksRefresh ??= (async () => {
    const res = await fetchImpl(JWKS_URL, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error('jwks ' + res.status);
    const body = await res.json();
    const m = /max-age=(\d+)/.exec(res.headers.get('cache-control') || '');
    jwksCache = { keys: body.keys || [], until: Date.now() + (m ? Number(m[1]) * 1000 : 3600_000) };
    return jwksCache.keys;
  })().finally(() => { jwksRefresh = undefined; });
  return jwksRefresh;
}

export async function verifyFirebaseToken(token, projectId, fetchImpl = fetch) {
  if (typeof token !== 'string' || token.length > 8192) throw new Error('token-format');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('token-format');
  const dec = new TextDecoder();
  const header = JSON.parse(dec.decode(b64urlToBytes(parts[0])));
  const payload = JSON.parse(dec.decode(b64urlToBytes(parts[1])));
  if (header.alg !== 'RS256') throw new Error('token-alg');

  const now = Math.floor(Date.now() / 1000);
  const allowed = Array.isArray(projectId) ? projectId : [projectId, ...DEFAULT_PROJECTS].filter(Boolean);
  if (!allowed.includes(payload.aud)) throw new Error('token-aud');
  if (!allowed.some((pid) => payload.iss === 'https://securetoken.google.com/' + pid)) throw new Error('token-iss');
  if (!payload.sub || typeof payload.sub !== 'string') throw new Error('token-sub');
  if (!(payload.exp > now)) throw new Error('token-expired');
  if (payload.iat > now + 300) throw new Error('token-iat');

  const jwk = (await getJwks(fetchImpl)).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('token-kid');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + '.' + parts[1]),
  );
  if (!ok) throw new Error('token-signature');
  return payload;
}

/** Chỉ dùng trong kiểm thử. */
export function resetJwksCache() {
  jwksCache = { keys: null, until: 0 };
}
