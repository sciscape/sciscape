ALTER TABLE search_documents ADD COLUMN card TEXT;
ALTER TABLE search_documents ADD COLUMN cited INTEGER NOT NULL DEFAULT 0;
ALTER TABLE search_documents ADD COLUMN rated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE search_documents ADD COLUMN is_campaign INTEGER NOT NULL DEFAULT 0;
ALTER TABLE search_documents ADD COLUMN targets TEXT NOT NULL DEFAULT '[]';
ALTER TABLE search_documents ADD COLUMN subjects TEXT NOT NULL DEFAULT '[]';

CREATE INDEX search_documents_latest ON search_documents (accepted_at DESC, id DESC);
CREATE INDEX search_documents_cited ON search_documents (cited DESC, accepted_at DESC, id DESC);
CREATE INDEX search_documents_rated ON search_documents (rated DESC, accepted_at DESC, id DESC);
CREATE INDEX search_documents_publisher_key ON search_documents (key_x, accepted_at DESC, id DESC);
CREATE TABLE search_matches (
  publication_id TEXT NOT NULL REFERENCES search_documents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (kind, value, publication_id)
) WITHOUT ROWID;
CREATE INDEX search_matches_publication ON search_matches(publication_id);
CREATE TABLE search_blocks (
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (kind, value)
) WITHOUT ROWID;

CREATE TABLE search_edge_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  policy_observed_at INTEGER NOT NULL DEFAULT 0,
  policy_token TEXT NOT NULL DEFAULT '',
  policy_digest TEXT NOT NULL DEFAULT '',
  projection_started INTEGER NOT NULL DEFAULT 0,
  projection_ready INTEGER NOT NULL DEFAULT 0,
  graph_refreshed_at INTEGER NOT NULL DEFAULT 0,
  graph_digest TEXT NOT NULL DEFAULT '',
  max_charters INTEGER NOT NULL DEFAULT 500,
  totals TEXT,
  activity TEXT,
  contributors_available INTEGER NOT NULL DEFAULT 0
);
INSERT INTO search_edge_state (singleton) VALUES (1);

CREATE TABLE search_graph_campaigns (
  id TEXT PRIMARY KEY,
  canonical_id TEXT NOT NULL,
  key_x TEXT NOT NULL,
  title TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE search_graph_parts (
  kind TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (kind, ordinal)
) WITHOUT ROWID;

CREATE VIEW search_document_matches AS
  SELECT d.id AS publication_id, accounts.key AS kind, (a.value ->> '$.type') || ':' || (a.value ->> '$.id') AS value
  FROM search_documents d,
    json_each(json_object('account', d.card -> '$.admission_accounts', 'current_account', d.card -> '$.current_accounts')) accounts,
    json_each(accounts.value) a
  WHERE a.type = 'object'
  UNION ALL
  SELECT d.id, 'category', (c.value ->> '$.scheme') || ':' || (c.value ->> '$.code')
  FROM search_documents d, json_each(d.categories) c
  UNION ALL
  SELECT d.id, 'tag', t.value FROM search_documents d, json_each(d.tags) t
  UNION ALL
  SELECT d.id, 'charter', t.value FROM search_documents d, json_each(d.targets) t
  UNION ALL
  SELECT d.id, 'field', f.value ->> '$.field' FROM search_documents d, json_each(d.subjects) f;

CREATE TRIGGER search_matches_insert AFTER INSERT ON search_documents WHEN new.card IS NOT NULL BEGIN
  INSERT OR IGNORE INTO search_matches SELECT * FROM search_document_matches WHERE publication_id = new.id;
END;

CREATE TRIGGER search_matches_update AFTER UPDATE OF card, categories, tags, targets, subjects ON search_documents
WHEN old.card IS NOT new.card OR old.categories IS NOT new.categories OR old.tags IS NOT new.tags
  OR old.targets IS NOT new.targets OR old.subjects IS NOT new.subjects BEGIN
  DELETE FROM search_matches WHERE publication_id = new.id;
  INSERT OR IGNORE INTO search_matches SELECT * FROM search_document_matches WHERE publication_id = new.id;
END;
