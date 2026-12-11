# Plan-Do-See 다이어리

ALEPH 과제 6·7. 계획(Plan) → 실행(Do) → 회고(See)를 서버 데이터베이스에 저장하는 다이어리.
과제 7에서 회원 가입·로그인, 세션, 계정별 접근 제어, 5일 관찰 기능을 더했습니다.

**사이트 주소: https://pds-diary-nine.vercel.app/** (첫 화면은 로그인 화면)

- 앱: Vercel (정적 화면 `public/` + 서버 함수 `api/`)
- DB: Neon Postgres (Vercel 환경변수 `DATABASE_URL`)
- 비밀번호: `bcryptjs` 3.0.3 (bcrypt, cost 12)으로 해시해 저장. 평문은 저장·기록하지 않습니다.
- 세션: 무작위 32바이트 값을 HttpOnly 쿠키로 주고, DB에는 그 값의 SHA-256만 저장합니다. 7일 뒤 만료, 로그아웃·비밀번호 변경 시 즉시 무효. 서명용 비밀키는 쓰지 않습니다.
- 접근 제어: 모든 조회·수정·삭제에 `user_id = 로그인한 사람` 조건. 남의 자료는 404.
- 비밀값은 Vercel 환경변수에만 둡니다. `.env*` 파일은 커밋하지 않습니다.

검사: `TEST_DATABASE_URL=postgres://… npm test` (Postgres 필요)
