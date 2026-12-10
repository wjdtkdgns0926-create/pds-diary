// 데이터베이스 구조. 서버가 처음 요청을 받을 때 한 번 실행된다(IF NOT EXISTS라 여러 번 실행해도 안전).
// 날짜 규칙: 시각(timestamptz)은 UTC로 저장하고 화면에서 Asia/Seoul로 표시한다.
//           달력 날짜(date: 기간·마감일)는 한국 날짜 그대로 저장한다.
// 시간 단위: 예상 시간·실제 시간은 모두 '분'(정수)으로 저장한다.
export const SCHEMA_SQL = `
create table if not exists plans (
  id                 bigserial primary key,
  title              text        not null check (length(title) between 1 and 200),
  period_start       date        not null,
  period_end         date        not null check (period_end >= period_start),
  priority           smallint    not null check (priority between 1 and 3),
  success_criteria   text        not null default '',
  estimated_minutes  integer     not null check (estimated_minutes >= 0),
  applied_retro_id   bigint      null,
  version            integer     not null default 1,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- 계획을 저장하거나 수정할 때마다 그 시점의 계획 전체를 한 줄씩 쌓는다. version 1이 최초 계획.
create table if not exists plan_revisions (
  id          bigserial primary key,
  plan_id     bigint      not null references plans(id),
  version     integer     not null,
  snapshot    jsonb       not null,
  saved_at    timestamptz not null default now(),
  unique (plan_id, version)
);

create table if not exists tasks (
  id                 bigserial primary key,
  plan_id            bigint      not null references plans(id),
  title              text        not null check (length(title) between 1 and 200),
  note               text        not null default '',
  due_date           date        null,
  priority           smallint    not null check (priority between 1 and 3),
  tags               text[]      not null default '{}',
  estimated_minutes  integer     not null default 0 check (estimated_minutes >= 0),
  status             text        not null default 'open' check (status in ('open','done')),
  deleted_at         timestamptz null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- 완료 기록. 같은 할 일에 '취소되지 않은' 완료 기록은 하나만 있을 수 있다(부분 유니크 인덱스).
-- 같은 요청이 두 번 와도 idempotency_key가 같으면 새 줄이 생기지 않는다.
create table if not exists task_completions (
  id               bigserial primary key,
  task_id          bigint      not null references tasks(id),
  idempotency_key  text        not null unique,
  completed_at     timestamptz not null default now(),
  cancelled_at     timestamptz null
);
create unique index if not exists task_completions_one_active
  on task_completions(task_id) where cancelled_at is null;

-- 실행 기록. 계획·할 일의 값을 고치지 않고 별도 줄로 쌓는다.
create table if not exists executions (
  id              bigserial primary key,
  task_id         bigint      not null references tasks(id),
  started_at      timestamptz not null,
  ended_at        timestamptz not null check (ended_at >= started_at),
  actual_minutes  integer     not null check (actual_minutes >= 0),
  blocker         text        not null default '',
  note            text        not null default '',
  created_at      timestamptz not null default now()
);

-- 회고: 집계 값은 매번 원본 기록에서 다시 계산하고, 사람이 정한 개선점 한 줄을 저장한다.
create table if not exists retros (
  id           bigserial primary key,
  plan_id      bigint      not null references plans(id),
  improvement  text        not null check (length(improvement) between 1 and 300),
  snapshot     jsonb       not null,
  created_at   timestamptz not null default now()
);

-- 날짜별 회고 메모. 날짜 하나에 한 줄이며 다시 열어 수정할 수 있다(version이 저장 횟수).
create table if not exists day_retros (
  retro_date  date        primary key,
  good        text        not null default '',
  bad         text        not null default '',
  next_action text        not null default '',
  version     integer     not null default 1,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table plans add column if not exists deleted_at timestamptz null;
alter table executions add column if not exists version integer not null default 1;
alter table executions add column if not exists deleted_at timestamptz null;

-- 실행 기록을 고칠 때 고치기 전 값을 쌓는다.
create table if not exists execution_revisions (
  id            bigserial primary key,
  execution_id  bigint      not null references executions(id),
  version       integer     not null,
  snapshot      jsonb       not null,
  saved_at      timestamptz not null default now(),
  unique (execution_id, version)
);

create index if not exists tasks_plan_idx on tasks(plan_id);
create index if not exists tasks_due_idx on tasks(due_date);
create index if not exists executions_task_idx on executions(task_id);
`;
