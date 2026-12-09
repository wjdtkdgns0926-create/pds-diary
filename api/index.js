// Vercel 서버 함수. vercel.json에서 /api/* 요청을 모두 이 파일로 보낸다.
import { getPool } from '../lib/db.js';
import { handle } from '../lib/app.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const db = getPool();
  if (!db) {
    res.status(503).json({ ok: false, error: '데이터베이스가 설정되지 않았습니다' });
    return;
  }
  const url = new URL(req.url, 'http://localhost');
  const path = url.searchParams.get('__path') ?? url.pathname;
  url.searchParams.delete('__path');
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  try {
    const out = await handle(db, {
      method: req.method,
      path: '/api/' + String(path).replace(/^\/?(api\/)?/, ''),
      query: Object.fromEntries(url.searchParams),
      body: body || {},
      headers: req.headers,
    });
    for (const [k, val] of Object.entries(out.headers || {})) res.setHeader(k, val);
    res.status(out.status).json(out.body);
  } catch (e) {
    if (e.status) {
      res.status(e.status).json({ ok: false, error: e.message });
    } else {
      // 원인 메시지에 접속 정보가 섞일 수 있어 응답에는 넣지 않고 서버 로그에만 짧게 남긴다.
      console.error('server_error', e.code || '', e.name);
      res.status(500).json({ ok: false, error: '서버 오류가 발생했습니다' });
    }
  }
}
