import pg from 'pg';

// date 컬럼은 JS Date로 바꾸지 않고 'YYYY-MM-DD' 문자열 그대로 쓴다(시간대 때문에 하루가 밀리는 것을 막음).
pg.types.setTypeParser(1082, s => s);

let pool;
export function getPool() {
  if (!process.env.DATABASE_URL) return null;
  if (!pool) {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3, idleTimeoutMillis: 10000 });
  }
  return pool;
}
