import { handleTutor, handleHealth } from '../../functions/api/tutor.js';

/**
 * Adapter cho các kiểm thử dùng Gemini giả lập.
 */
export default async function handler(request, context) {
  const env = process.env;
  if (request.method === 'GET') return handleHealth(env, fetch);
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Dùng POST.' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
  const waitUntil = context && context.waitUntil ? context.waitUntil.bind(context) : null;
  return handleTutor(request, env, fetch, waitUntil);
}
