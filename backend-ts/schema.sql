-- 这份文件由 backend-ts/schema.sql 的生成脚本从 Release/data/agentteams.db 导出（2026-11-25）
--
-- 用途：
--   1. 记录"当前库长什么样"（表 / 索引 / 视图），供审查与迁移比对；
--   2. 给"全新机器没有库"这个问题提供一个可执行的备选方案（见 docs/DEBT.md D-9）；
--   3. verify-schema-sql.mjs 用它做**漂移检查**：库结构变了但这份没更新 → 测试红。
--
-- 重新生成：node backend-ts/export-schema.mjs（脚本见同目录，或询问维护者）
-- 注意：本文件**不会**被服务自动执行 —— 是否改成"启动时建库"是待决策项（DEBT D-9）。


CREATE TABLE agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider TEXT,
    base_url TEXT,
    model TEXT,
    api_key TEXT,
    system_prompt TEXT,
    avatar_color TEXT,
    avatar TEXT,
    created_at TEXT
, temperature REAL NOT NULL DEFAULT 0.7, max_tokens INTEGER NOT NULL DEFAULT 0, top_p REAL NOT NULL DEFAULT 1.0, avatar_image TEXT, a2a_url TEXT, thinking TEXT NOT NULL DEFAULT 'off', context_window INTEGER NOT NULL DEFAULT 0);

CREATE TABLE approvals (
      id TEXT PRIMARY KEY,
      gid TEXT NOT NULL,
      kind TEXT NOT NULL,
      ref_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      requested_by TEXT NOT NULL DEFAULT '',
      decided_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      decided_at TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL DEFAULT ''
    , review TEXT NOT NULL DEFAULT '');

CREATE TABLE board_cursor (
      gid TEXT NOT NULL,
      who TEXT NOT NULL,
      last_rowid INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (gid, who)
    );

CREATE TABLE board_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      gid TEXT NOT NULL,
      kind TEXT NOT NULL,
      task_id TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

CREATE TABLE board_msgs (
      id TEXT PRIMARY KEY,
      gid TEXT NOT NULL,
      sender TEXT NOT NULL DEFAULT '',
      recipient TEXT NOT NULL DEFAULT '*',
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      read_at TEXT NOT NULL DEFAULT ''
    );

CREATE TABLE conv_sessions (
        id TEXT PRIMARY KEY, group_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0);

CREATE TABLE delegations (
    id TEXT PRIMARY KEY,
    gid TEXT NOT NULL,
    parent TEXT NOT NULL,
    agent TEXT NOT NULL,
    task TEXT NOT NULL,
    status TEXT NOT NULL,
    result TEXT NOT NULL DEFAULT '',
    progress TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

CREATE TABLE group_agents (
    group_id TEXT NOT NULL,
    agent_id TEXT NOT NULL, muted INTEGER NOT NULL DEFAULT 0, nickname TEXT, role TEXT,
    PRIMARY KEY (group_id, agent_id)
);

CREATE TABLE groups (
    id TEXT PRIMARY KEY,
    name TEXT,
    description TEXT,
    group_system_prompt TEXT,
    created_at TEXT
, mode TEXT NOT NULL DEFAULT 'Parallel', host_agent_id TEXT, kind TEXT NOT NULL DEFAULT 'group', workspace_path TEXT, workspace_group_id TEXT, avatar TEXT, archived INTEGER NOT NULL DEFAULT 0, template_id TEXT, project_skill TEXT DEFAULT '', tester_agent_id TEXT DEFAULT NULL);

CREATE TABLE memory_cursor (
      gid TEXT NOT NULL,
      who TEXT NOT NULL,
      last_rowid INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (gid, who)
    );

CREATE TABLE memory_pool (
    id TEXT PRIMARY KEY,
    gid TEXT NOT NULL,
    author TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL,
    agent_id TEXT,
    agent_name TEXT,
    role INTEGER NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
, prompt_tokens INTEGER, completion_tokens INTEGER, images TEXT, ws TEXT, session_id TEXT);

CREATE TABLE pending_merges (
  id TEXT PRIMARY KEY,
  gid TEXT NOT NULL,
  run_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  summary TEXT NOT NULL DEFAULT '',
  diff TEXT NOT NULL DEFAULT '',
  baseline TEXT NOT NULL DEFAULT '{}',
  stage_dir TEXT NOT NULL DEFAULT '',
  workspace TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  decided_at TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
, report TEXT NOT NULL DEFAULT '');

CREATE TABLE pending_questions (
    id TEXT PRIMARY KEY,
    gid TEXT NOT NULL,
    run_id TEXT NOT NULL DEFAULT '',
    task_id TEXT NOT NULL DEFAULT '',
    dispatch_id TEXT NOT NULL DEFAULT '',
    asked_by TEXT NOT NULL DEFAULT '',
    question TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'pending',
    answer TEXT NOT NULL DEFAULT '',
    answered_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    answered_at TEXT NOT NULL DEFAULT ''
  , kind TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '', workspace_hash TEXT NOT NULL DEFAULT '');

CREATE TABLE ui_design_briefs (
    question_id TEXT PRIMARY KEY,
    gid TEXT NOT NULL,
    brief_json TEXT NOT NULL DEFAULT '',
    directions_json TEXT NOT NULL DEFAULT '',
    engine_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );

CREATE TABLE ralph_runs (      id TEXT PRIMARY KEY,
      gid TEXT NOT NULL,
      objective TEXT NOT NULL DEFAULT '',
      max_rounds INTEGER NOT NULL DEFAULT 8,
      rounds INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'running',
      last_report TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    , agent_id TEXT NOT NULL DEFAULT '');

CREATE TABLE run_checkpoints (
  run_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  task_id TEXT NOT NULL DEFAULT '',
  attempt INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  workspace_hash TEXT NOT NULL DEFAULT '',
  verify_report TEXT NOT NULL DEFAULT '',
  output TEXT NOT NULL DEFAULT '',
  changes TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL,
  lease_expires_at INTEGER NOT NULL DEFAULT 0,
  last_heartbeat_at INTEGER NOT NULL DEFAULT 0,
  next_retry_at INTEGER NOT NULL DEFAULT 0,
  stop_unverified INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, phase, task_id, attempt)
);

CREATE TABLE run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  gid TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL,
  task_id TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE run_idempotency (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE task_feedback (
  id TEXT PRIMARY KEY, gid TEXT NOT NULL, run_id TEXT NOT NULL DEFAULT '',
  task_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'build',
  detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, consumed_at TEXT NOT NULL DEFAULT '');

CREATE TABLE team_bindings (
        id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL,
        workspace_path TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

CREATE TABLE team_triggers (
  id TEXT PRIMARY KEY,
  gid TEXT NOT NULL,
  kind TEXT NOT NULL,
  spec TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE tickets (
            id TEXT PRIMARY KEY, gid TEXT NOT NULL, no INTEGER NOT NULL DEFAULT 0,
            title TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'bug', severity TEXT,
            side TEXT, status TEXT NOT NULL DEFAULT 'new',
            repro TEXT, expected TEXT, actual TEXT, evidence TEXT, impact TEXT,
            created_by TEXT, assignee TEXT,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deps TEXT, deliverable TEXT, task_key TEXT, claimed_at TEXT, blocked_reason TEXT, revision INTEGER NOT NULL DEFAULT 1, touch_paths TEXT NOT NULL DEFAULT '[]');

CREATE TABLE token_usage (
        gid TEXT NOT NULL, agent TEXT NOT NULL, day TEXT NOT NULL,
        tin INTEGER NOT NULL DEFAULT 0, tout INTEGER NOT NULL DEFAULT 0,
        req INTEGER NOT NULL DEFAULT 0, thinking INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (gid, agent, day)
    );

CREATE TABLE work_run_items (
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  who TEXT NOT NULL,
  task TEXT NOT NULL,
  deliverable TEXT NOT NULL DEFAULT '[]',
  deps TEXT NOT NULL DEFAULT '[]',
  verify TEXT NOT NULL DEFAULT '',
  output TEXT NOT NULL DEFAULT '',
  ticket_id TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'ready',
  PRIMARY KEY (run_id, task_id)
);

CREATE TABLE work_run_meta (
  run_id TEXT PRIMARY KEY,
  gid TEXT NOT NULL,
  workspace_path TEXT,
  contract TEXT NOT NULL DEFAULT '',
  plan_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE work_runs (
  id TEXT PRIMARY KEY,
  gid TEXT NOT NULL,
  request TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, auto INTEGER NOT NULL DEFAULT 0, round INTEGER NOT NULL DEFAULT 0, stop_reason TEXT NOT NULL DEFAULT '', phase TEXT NOT NULL DEFAULT 'execute');

CREATE INDEX idx_ap_gid ON approvals(gid, status, created_at);

CREATE INDEX idx_be_gid ON board_events(gid, id);

CREATE INDEX idx_binding_team ON team_bindings(team_id);

CREATE INDEX idx_bm_gid ON board_msgs(gid, recipient, created_at);

CREATE INDEX idx_conv_sessions_gid ON conv_sessions(group_id, created_at);

CREATE INDEX idx_del_gid ON delegations(gid, created_at);

CREATE INDEX idx_mem_gid ON memory_pool(gid, created_at);

CREATE INDEX idx_messages_group ON messages(group_id, created_at);

CREATE INDEX idx_pm_gid ON pending_merges(gid, created_at);

CREATE INDEX idx_q_task ON pending_questions(gid, task_id, status);

CREATE INDEX idx_re_run ON run_events(run_id, id);

CREATE INDEX idx_tf_task ON task_feedback(gid, task_id, consumed_at);

CREATE INDEX idx_tt_gid ON team_triggers(gid);

CREATE INDEX idx_wr_gid ON work_runs(gid, updated_at);

CREATE TABLE run_dispatches (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  member TEXT NOT NULL,
  worktree TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'started',
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL DEFAULT '',
  last_heartbeat_at TEXT NOT NULL DEFAULT '',
  result_json TEXT NOT NULL DEFAULT ''
);

CREATE INDEX idx_dispatch_run_task ON run_dispatches(run_id, task_id, started_at);
