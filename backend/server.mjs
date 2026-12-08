import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { handleHealth, handleTutor } from '../functions/api/tutor.js';

const maxBodyBytes = 8 * 1024 * 1024;
const maxTutorRequests = 16;
const diagnosticsInterval = 60_000;
const port = Number(process.env.PORT || 3000);
const tutorUrl = new URL('/api/tutor', process.env.PUBLIC_WEB_ORIGIN || 'https://adaptivemath-main.vercel.app');
let activeTutorRequests = 0;
let diagnostics;
let diagnosticsRefresh;

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(body));
}

async function readBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function tutorDiagnostics() {
  if (diagnostics?.expires > Date.now()) return diagnostics.data;
  diagnosticsRefresh ??= (async () => {
    const signal = AbortSignal.timeout(6000);
    const result = await handleHealth(process.env, (url, options) => fetch(url, { ...options, signal }));
    const data = await result.json();
    diagnostics = { data, expires: Date.now() + diagnosticsInterval };
    return data;
  })().finally(() => { diagnosticsRefresh = undefined; });
  return diagnosticsRefresh;
}

const server = createServer({ requestTimeout: 60_000 }, async (request, response) => {
  try {
    const path = request.url.split('?', 1)[0];
    if (path === '/health' || path === '/api/health') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return sendJson(response, 405, { error: 'Dùng GET hoặc HEAD.' }, { Allow: 'GET, HEAD' });
      }
      const ok = Boolean(process.env.GEMINI_API_KEY);
      return sendJson(response, ok ? 200 : 503, { ok, service: 'adaptivemath-api' });
    }

    if (path !== '/api/tutor') return sendJson(response, 404, { error: 'Không tìm thấy API.' });
    if (request.method !== 'GET' && request.method !== 'POST') {
      return sendJson(response, 405, { error: 'Dùng GET hoặc POST.' }, { Allow: 'GET, POST' });
    }

    if (request.method === 'GET') {
      return sendJson(response, 200, await tutorDiagnostics());
    }
    if (request.headers['sec-fetch-site'] === 'cross-site') {
      request.resume();
      return sendJson(response, 403, { error: 'Yêu cầu từ trang khác đã bị chặn.' });
    }
    if (Number(request.headers['content-length']) > maxBodyBytes) {
      request.resume();
      return sendJson(response, 413, { error: 'Dữ liệu gửi lên quá lớn.' });
    }
    if (activeTutorRequests >= maxTutorRequests) {
      request.resume();
      return sendJson(response, 429, { error: 'Gia sư AI đang bận. Em thử lại sau ít giây nhé.' }, { 'Retry-After': '3' });
    }

    activeTutorRequests++;
    try {
      const abort = new AbortController();
      response.once('close', () => {
        if (!response.writableFinished) abort.abort();
      });
      // The configured frontend origin supplies exercise images for the tutor.
      // The Host and forwarded headers never select the image origin.
      const tutorRequest = new Request(tutorUrl, {
        method: 'POST',
        headers: request.headers,
        signal: abort.signal,
      });
      const result = await handleTutor(tutorRequest, process.env, fetch, null, async () => {
        const body = await readBody(request);
        if (body === null) {
          return Response.json({ error: 'Dữ liệu gửi lên quá lớn.' }, {
            status: 413,
            headers: { 'Cache-Control': 'no-store' },
          });
        }
        return JSON.parse(body.toString('utf8'));
      });
      if (abort.signal.aborted) return;
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.flushHeaders();
      if (result.body) await pipeline(Readable.fromWeb(result.body), response);
      else response.end();
    } finally {
      request.resume();
      activeTutorRequests--;
    }
  } catch (error) {
    if (response.destroyed || error.code === 'ERR_STREAM_PREMATURE_CLOSE') return;
    console.error('AdaptiveMath request failed:', error.name);
    if (response.headersSent) response.destroy();
    else sendJson(response, 500, { error: 'Máy chủ Gia sư AI gặp lỗi.' });
  }
});

server.listen(port, '0.0.0.0', () => console.log(`AdaptiveMath API listening on ${server.address().port}`));
process.once('SIGTERM', () => server.close());
