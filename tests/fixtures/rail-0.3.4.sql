-- A database as the released v0.3.4 writes it, holding edits that were never sent.
CREATE TABLE accounts (
  login TEXT PRIMARY KEY,
  node_id TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'gh',
  pat_token TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  template_project_id TEXT,
  last_sync_at TEXT,
  sync_error TEXT
);
CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL,
  author_login TEXT NOT NULL DEFAULT '',
  author_avatar_url TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE issues (
  project_item_id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  account_login TEXT NOT NULL,
  repo_id TEXT NOT NULL DEFAULT '',
  repo_name TEXT NOT NULL DEFAULT '',
  number INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'OPEN',
  state_reason TEXT,
  status_option_id TEXT,
  status_name TEXT NOT NULL DEFAULT 'Todo',
  priority_option_id TEXT,
  priority_name TEXT,
  parent_issue_id TEXT,
  sub_issues_total INTEGER NOT NULL DEFAULT 0,
  sub_issues_completed INTEGER NOT NULL DEFAULT 0,
  comments_count INTEGER NOT NULL DEFAULT 0,
  labels_json TEXT NOT NULL DEFAULT '[]',
  assignees_json TEXT NOT NULL DEFAULT '[]',
  agent_sessions_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT '',
  pending_sync INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_login TEXT NOT NULL,
  op_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
CREATE TABLE project_fields (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  data_type TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  account_login TEXT NOT NULL,
  number INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  short_description TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  closed INTEGER NOT NULL DEFAULT 0,
  default_repo_id TEXT,
  default_repo_name TEXT,
  status_field_id TEXT,
  priority_field_id TEXT,
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE repos (
  id TEXT PRIMARY KEY,
  account_login TEXT NOT NULL,
  name_with_owner TEXT NOT NULL,
  is_private INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE INDEX idx_comments_issue_id ON comments(issue_id);
CREATE INDEX idx_issues_issue_id ON issues(issue_id);
CREATE INDEX idx_issues_project ON issues(project_id);
CREATE INDEX idx_project_fields_project ON project_fields(project_id);
CREATE INDEX idx_repos_account ON repos(account_login);
INSERT INTO accounts(login, node_id, avatar_url, source, pat_token, enabled, template_project_id, last_sync_at, sync_error) VALUES('alice', 'U_alice', '', 'pat', 'test-token', 1, NULL, NULL, NULL);
INSERT INTO comments(id, issue_id, author_login, author_avatar_url, body, url, created_at, updated_at) VALUES('temp-comment-1798478223765-kfvfm', 'I_2', 'alice', '', 'Waiting comment', '', '2026-12-28T17:17:03.765Z', '2026-12-28T17:17:03.765Z');
INSERT INTO issues(project_item_id, issue_id, project_id, account_login, repo_id, repo_name, number, title, body, url, state, state_reason, status_option_id, status_name, priority_option_id, priority_name, parent_issue_id, sub_issues_total, sub_issues_completed, comments_count, labels_json, assignees_json, agent_sessions_json, updated_at, pending_sync) VALUES('PVTI_1', 'I_1', 'PVT_1', 'alice', 'R_1', 'acme/demo', 1, 'Two edits waiting', 'Body 1', 'https://github.com/acme/demo/issues/1', 'CLOSED', 'COMPLETED', 'Done', 'Done', 'High', 'High', NULL, 0, 0, 0, '[]', '[]', '[]', '2026-12-28T17:17:03.760Z', 1);
INSERT INTO issues(project_item_id, issue_id, project_id, account_login, repo_id, repo_name, number, title, body, url, state, state_reason, status_option_id, status_name, priority_option_id, priority_name, parent_issue_id, sub_issues_total, sub_issues_completed, comments_count, labels_json, assignees_json, agent_sessions_json, updated_at, pending_sync) VALUES('PVTI_2', 'I_2', 'PVT_1', 'alice', 'R_1', 'acme/demo', 2, 'New title', 'New body', 'https://github.com/acme/demo/issues/2', 'OPEN', NULL, 'Todo', 'Todo', NULL, NULL, NULL, 0, 0, 1, '[]', '[]', '[]', '2026-12-28T17:17:03.762Z', 1);
INSERT INTO issues(project_item_id, issue_id, project_id, account_login, repo_id, repo_name, number, title, body, url, state, state_reason, status_option_id, status_name, priority_option_id, priority_name, parent_issue_id, sub_issues_total, sub_issues_completed, comments_count, labels_json, assignees_json, agent_sessions_json, updated_at, pending_sync) VALUES('PVTI_3', 'I_3', 'PVT_1', 'alice', 'R_1', 'acme/demo', 3, 'Untouched', 'Body 3', 'https://github.com/acme/demo/issues/3', 'OPEN', NULL, 'Todo', 'Todo', NULL, NULL, NULL, 0, 0, 0, '[]', '[]', '[{"provider":"claude","label":"Claude","url":null,"status":null,"source":"bot"}]', '2026-12-08T00:00:01Z', 0);
INSERT INTO issues(project_item_id, issue_id, project_id, account_login, repo_id, repo_name, number, title, body, url, state, state_reason, status_option_id, status_name, priority_option_id, priority_name, parent_issue_id, sub_issues_total, sub_issues_completed, comments_count, labels_json, assignees_json, agent_sessions_json, updated_at, pending_sync) VALUES('temp-item-1798478223767-dm1zu', 'temp-issue-1798478223767-dm1zu', 'PVT_1', 'alice', 'R_1', 'acme/demo', 0, 'Made offline', '', '', 'OPEN', NULL, 'In Progress', 'In Progress', 'Low', 'Low', NULL, 0, 0, 0, '[]', '[]', '[]', '2026-12-28T17:17:03.767Z', 1);
INSERT INTO outbox(id, account_login, op_type, payload_json, created_at, attempts, last_error) VALUES(1, 'alice', 'update_status', '{"projectId":"PVT_1","projectItemId":"PVTI_1","issueId":"I_1","statusFieldId":"F_S","statusOptionId":"Done","prevState":"OPEN","nextState":"CLOSED","nextStateReason":"COMPLETED"}', '2026-12-28T17:17:03.755Z', 0, NULL);
INSERT INTO outbox(id, account_login, op_type, payload_json, created_at, attempts, last_error) VALUES(2, 'alice', 'update_priority', '{"projectId":"PVT_1","projectItemId":"PVTI_1","priorityFieldId":"F_P","priorityOptionId":"High"}', '2026-12-28T17:17:03.760Z', 0, NULL);
INSERT INTO outbox(id, account_login, op_type, payload_json, created_at, attempts, last_error) VALUES(3, 'alice', 'update_issue_content', '{"issueId":"I_2","title":"New title","body":"New body"}', '2026-12-28T17:17:03.764Z', 0, NULL);
INSERT INTO outbox(id, account_login, op_type, payload_json, created_at, attempts, last_error) VALUES(4, 'alice', 'add_comment', '{"tempId":"temp-comment-1798478223765-kfvfm","issueId":"I_2","body":"Waiting comment"}', '2026-12-28T17:17:03.766Z', 0, NULL);
INSERT INTO outbox(id, account_login, op_type, payload_json, created_at, attempts, last_error) VALUES(5, 'alice', 'create_issue', '{"tempProjectItemId":"temp-item-1798478223767-dm1zu","tempIssueId":"temp-issue-1798478223767-dm1zu","projectId":"PVT_1","accountLogin":"alice","repoId":"R_1","repoNameWithOwner":"acme/demo","title":"Made offline","body":"","parentIssueId":null,"statusFieldId":"F_S","statusOptionId":"In Progress","statusName":"In Progress","priorityFieldId":"F_P","priorityOptionId":"Low","priorityName":"Low"}', '2026-12-28T17:17:03.768Z', 0, NULL);
INSERT INTO project_fields(id, project_id, name, data_type, options_json) VALUES('F_S', 'PVT_1', 'Status', 'SINGLE_SELECT', '[{"id":"Todo","name":"Todo","color":"GRAY","description":""},{"id":"In Progress","name":"In Progress","color":"GRAY","description":""},{"id":"Done","name":"Done","color":"GRAY","description":""}]');
INSERT INTO project_fields(id, project_id, name, data_type, options_json) VALUES('F_P', 'PVT_1', 'Priority', 'SINGLE_SELECT', '[{"id":"High","name":"High","color":"GRAY","description":""},{"id":"Low","name":"Low","color":"GRAY","description":""}]');
INSERT INTO projects(id, account_login, number, title, short_description, url, closed, default_repo_id, default_repo_name, status_field_id, priority_field_id, updated_at) VALUES('PVT_1', 'alice', 1, 'Demo', '', '', 0, 'R_1', 'acme/demo', 'F_S', 'F_P', '2026-12-08T00:00:00Z');
INSERT INTO settings(key, value) VALUES('theme', 'dark');
