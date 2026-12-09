// DB 연결 확인용. 접속 주소나 오류 원문은 응답에 넣지 않는다(비밀값 노출 방지).
import pg from 'pg';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!process.env.DATABASE_URL) {
    res.status(503).json({ ok: false, db: 'not_configured' });
    return;
  }
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  try {
    await client.connect();
    const r = await client.query('select now() as now');
    res.status(200).json({ ok: true, db: 'connected', serverTime: r.rows[0].now });
  } catch {
    res.status(500).json({ ok: false, db: 'error' });
  } finally {
    await client.end().catch(() => {});
  }
}
