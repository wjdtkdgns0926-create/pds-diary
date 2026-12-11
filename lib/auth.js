// 회원 인증. 비밀번호는 bcryptjs(널리 쓰이는 bcrypt 구현)에 맡기고,
// 세션은 서버 DB에 저장하는 방식(무작위 값 + DB 조회)으로 직접 구현한다.
//
// 세션 값을 만드는 데 서명용 비밀키를 쓰지 않는다.
//   - 브라우저에 주는 값: crypto.randomBytes(32)로 만든 무작위 문자열(쿠키, HttpOnly)
//   - DB에 저장하는 값: 그 문자열의 SHA-256 해시(원래 값은 DB에도 남지 않음)
//   - 요청이 오면 쿠키 값을 해시해 sessions 표에서 찾고, 만료·취소 여부를 확인한다.
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { HttpError } from './validate.js';

export const BCRYPT_COST = 12;                       // 2^12번 반복. 해시 1번에 약 0.3초
export const SESSION_DAYS = 7;                       // 로그인 유지 기간(로그인한 시각부터 7일, 연장 없음)
export const COOKIE_NAME = 'pds_session';
export const LOGIN_WINDOW_MIN = 15;                  // 이 시간 안에
export const LOGIN_MAX_FAILS = 5;                    // 이만큼 틀리면 잠시 막는다
// 6번 과제(로그인 없던 시절)에 넣은 기록을 넘겨받을 아이디. 이 아이디로 처음 가입하는 순간 주인 없는 기록이 이 계정으로 옮겨진다.
export const LEGACY_OWNER = 'damiano';

// 아이디가 없을 때도 같은 시간이 걸리도록 비교에 쓰는 가짜 해시.
// 무작위 48글자를 해시한 값이고 그 글자는 버렸다(비밀값 아님, 어떤 비밀번호와도 맞지 않음).
const DUMMY_HASH = '$2b$12$vLe8blbrsAJyo/4Ct5tYP.8fSAEfFXT4pufWx0gPq4J/2I1/VHaSi';

export const LOGIN_FAIL_MESSAGE = '아이디 또는 비밀번호가 올바르지 않습니다';

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function newToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function usernameOf(v) {
  if (typeof v !== 'string') throw new HttpError(400, '아이디를 입력해 주세요');
  const s = v.trim().toLowerCase();
  if (!/^[a-z0-9_]{3,30}$/.test(s)) throw new HttpError(400, '아이디는 영문 소문자·숫자·밑줄(_) 3~30자여야 합니다');
  return s;
}

export function newPasswordOf(v, username) {
  if (typeof v !== 'string' || v.length < 8) throw new HttpError(400, '비밀번호는 8자 이상이어야 합니다');
  if (v.length > 64 || Buffer.byteLength(v, 'utf8') > 72) throw new HttpError(400, '비밀번호가 너무 깁니다(영문 기준 64자 이하)');
  if (username && v.toLowerCase().includes(username)) throw new HttpError(400, '비밀번호에 아이디를 넣을 수 없습니다');
  return v;
}

export async function hashPassword(pw) { return bcrypt.hash(pw, BCRYPT_COST); }
export async function checkPassword(pw, hash) {
  if (typeof pw !== 'string' || pw.length === 0 || Buffer.byteLength(pw, 'utf8') > 72) {
    await bcrypt.compare('x', DUMMY_HASH);
    return false;
  }
  return bcrypt.compare(pw, hash || DUMMY_HASH);
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k && !(k in out)) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionCookie(token, { secure = true } = {}) {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`;
}
export function clearCookie({ secure = true } = {}) {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

// 세션을 새로 만들고 쿠키에 넣을 원래 값을 돌려준다(DB에는 해시만 저장).
export async function createSession(c, userId) {
  const token = newToken();
  const row = (await c.query(
    `insert into sessions (id, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))
     returning created_at, expires_at`, [hashToken(token), userId, SESSION_DAYS])).rows[0];
  return { token, created_at: row.created_at, expires_at: row.expires_at };
}

// 쿠키의 세션 값으로 사용자를 찾는다. 없거나·만료됐거나·취소된 세션이면 null.
export async function userFromRequest(db, headers) {
  const token = parseCookies(headers.cookie)[COOKIE_NAME];
  if (!token || token.length > 100) return null;
  const row = (await db.query(
    `select u.id, u.username, s.id as sid, s.created_at as session_created_at, s.expires_at as session_expires_at
     from sessions s join users u on u.id = s.user_id
     where s.id = $1 and s.revoked_at is null and s.expires_at > now()`, [hashToken(token)])).rows[0];
  return row || null;
}

// 같은 아이디로 최근 15분 동안 5번 넘게 틀리면 잠시 막는다.
// 없는 아이디도 똑같이 세고 똑같이 막아서, 막히는지 여부로 아이디가 있는지 알 수 없게 한다.
export async function tooManyFails(db, usernameKey) {
  const n = (await db.query(
    `select count(*)::int as n from login_attempts
     where username_key = $1 and ok = false and attempted_at > now() - make_interval(mins => $2)`,
    [usernameKey, LOGIN_WINDOW_MIN])).rows[0].n;
  return n >= LOGIN_MAX_FAILS;
}
export async function recordAttempt(db, usernameKey, ok) {
  await db.query('insert into login_attempts (username_key, ok) values ($1, $2)', [usernameKey, ok]);
}
