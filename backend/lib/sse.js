/**
 * Luồng Server-Sent Events gọn cho trình duyệt: {"t":"chữ"} … {"done":true}.
 */
import { geminiErrorMessage, usageOf } from './gemini.js';

export const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-store, no-transform',
  'X-Content-Type-Options': 'nosniff',
  'X-Accel-Buffering': 'no',
};

/**
 * Trả SSE cho trình duyệt NGAY LẬP TỨC rồi mới gọi Gemini bên trong luồng.
 *
 * Proxy cắt yêu cầu nào chưa gửi được byte đầu tiên sau ~25 giây; Gemini có
 * "suy nghĩ" nên đôi khi lâu hơn thế. Máy chủ gửi ": ping" mỗi 5 giây cho tới
 * khi có chữ, và mọi lỗi đều đi trong luồng dạng {"error": "..."}.
 *
 * produce() phải gọi Gemini và trả về { res: Response upstream, model }.
 */
export function streamToClient(produce, onComplete) {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  return new ReadableStream({
    async start(controller) {
      let closed = false;
      const write = (str) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(str));
        } catch (e) {
          closed = true;
        }
      };
      const send = (obj) => write('data: ' + JSON.stringify(obj) + '\n\n');
      let gotText = false;
      write(': open\n\n');
      const ping = setInterval(() => {
        if (!gotText) write(': ping\n\n');
      }, 5000);

      let full = '';
      let usage = null;
      let failed = false;
      let warning = null;
      try {
        const { res: upstream, model } = await produce();
        const reader = upstream.body.getReader();
        let buf = '';
        const handleLine = (line) => {
          if (!line.startsWith('data:')) return;
          const raw = line.slice(5).trim();
          if (!raw || raw === '[DONE]') return;
          let evt;
          try {
            evt = JSON.parse(raw);
          } catch (e) {
            return;
          }
          if (evt.usageMetadata) usage = usageOf(evt.usageMetadata);
          if (evt.promptFeedback && evt.promptFeedback.blockReason) {
            failed = true;
            send({ error: 'Câu hỏi bị bộ lọc an toàn từ chối. Em thử diễn đạt lại nhé.' });
            return;
          }
          const cand = (evt.candidates || [])[0];
          if (!cand) return;
          // Bỏ phần "thought" nếu có (không hiển thị, không lưu).
          const text = ((cand.content && cand.content.parts) || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
          if (text) {
            gotText = true;
            full += text;
            send({ t: text });
          }
          if (cand.finishReason === 'SAFETY' || cand.finishReason === 'PROHIBITED_CONTENT') {
            failed = true;
            send({ error: 'Câu trả lời bị bộ lọc an toàn chặn.' });
          } else if (cand.finishReason === 'MAX_TOKENS') {
            failed = true;
            warning = 'Câu trả lời dài quá nên bị cắt bớt. Em bấm "Gửi" với câu "tiếp tục" để xem phần còn lại.';
          } else if (cand.finishReason === 'RECITATION') {
            failed = true;
            warning = 'Gia sư dừng giữa chừng (trùng nội dung có bản quyền). Em hỏi lại theo cách khác nhé.';
          }
        };
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n')) !== -1) {
            handleLine(buf.slice(0, idx).replace(/\r$/, ''));
            buf = buf.slice(idx + 1);
          }
        }
        if (buf) handleLine(buf.replace(/\r$/, ''));
        if (!full && !failed) {
          failed = true;
          send({ error: 'Gia sư AI không trả lời được câu này (phản hồi rỗng). Em thử hỏi lại nhé.' });
        }
        if (warning) send({ warning });
        send({ done: true, model, usage });
        if (!failed && full && onComplete) onComplete(full);
      } catch (e) {
        send({ error: e && e.status !== undefined ? geminiErrorMessage(e) : 'Mất kết nối với Gemini giữa chừng.' });
        send({ done: true });
      } finally {
        clearInterval(ping);
        closed = true;
        try {
          controller.close();
        } catch (e) {
          /* đã đóng */
        }
      }
    },
  });
}

/** Trả một câu trả lời có sẵn (cache) dưới dạng SSE hai sự kiện. */
export function sseOnce(text, extra) {
  const body =
    'data: ' + JSON.stringify({ t: text }) + '\n\n' + 'data: ' + JSON.stringify(Object.assign({ done: true }, extra)) + '\n\n';
  return new Response(body, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
