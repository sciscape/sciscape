-- A paper can match one field through multiple subjects. Deduplicate before
-- inserting because the outer document upsert can override OR IGNORE.
DROP TRIGGER search_matches_insert;
DROP TRIGGER search_matches_update;

CREATE TRIGGER search_matches_insert AFTER INSERT ON search_documents WHEN new.card IS NOT NULL BEGIN
  INSERT INTO search_matches
  SELECT DISTINCT publication_id, kind, value FROM search_document_matches WHERE publication_id = new.id;
END;

CREATE TRIGGER search_matches_update AFTER UPDATE OF card, categories, tags, targets, subjects ON search_documents
WHEN old.card IS NOT new.card OR old.categories IS NOT new.categories OR old.tags IS NOT new.tags
  OR old.targets IS NOT new.targets OR old.subjects IS NOT new.subjects BEGIN
  DELETE FROM search_matches WHERE publication_id = new.id;
  INSERT INTO search_matches
  SELECT DISTINCT publication_id, kind, value FROM search_document_matches WHERE publication_id = new.id;
END;
