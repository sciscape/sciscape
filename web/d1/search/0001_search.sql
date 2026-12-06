CREATE TABLE search_documents (
  rowid INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  accepted_at TEXT NOT NULL,
  title TEXT NOT NULL,
  keywords TEXT NOT NULL,
  abstract TEXT NOT NULL,
  key_x TEXT NOT NULL,
  papers_only INTEGER NOT NULL,
  categories TEXT NOT NULL,
  tags TEXT NOT NULL,
  domains TEXT NOT NULL
);

CREATE VIRTUAL TABLE search_terms USING fts5(
  title, keywords, abstract,
  content=search_documents, content_rowid=rowid, tokenize='unicode61 remove_diacritics 0'
);

CREATE TRIGGER search_documents_insert AFTER INSERT ON search_documents BEGIN
  INSERT INTO search_terms(rowid, title, keywords, abstract)
  VALUES (new.rowid, new.title, new.keywords, new.abstract);
END;
CREATE TRIGGER search_documents_delete AFTER DELETE ON search_documents BEGIN
  INSERT INTO search_terms(search_terms, rowid, title, keywords, abstract)
  VALUES ('delete', old.rowid, old.title, old.keywords, old.abstract);
END;
CREATE TRIGGER search_documents_update AFTER UPDATE OF title, keywords, abstract ON search_documents
WHEN old.title <> new.title OR old.keywords <> new.keywords OR old.abstract <> new.abstract BEGIN
  INSERT INTO search_terms(search_terms, rowid, title, keywords, abstract)
  VALUES ('delete', old.rowid, old.title, old.keywords, old.abstract);
  INSERT INTO search_terms(rowid, title, keywords, abstract)
  VALUES (new.rowid, new.title, new.keywords, new.abstract);
END;

CREATE TABLE search_sync (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  cursor TEXT NOT NULL DEFAULT '',
  ready INTEGER NOT NULL DEFAULT 0,
  last_synced_at INTEGER NOT NULL DEFAULT 0,
  policy_version TEXT NOT NULL DEFAULT '0',
  sweep_after INTEGER NOT NULL DEFAULT 0,
  lease TEXT NOT NULL DEFAULT '',
  lease_until INTEGER NOT NULL DEFAULT 0
);
INSERT INTO search_sync (singleton) VALUES (1);
