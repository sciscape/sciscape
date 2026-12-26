-- NULL marks pre-migration rows. A synchronized unrated paper has -1.
-- Keep the existing vote column usable during a rolling Worker deployment.
ALTER TABLE search_documents ADD COLUMN discovery_score INTEGER;
CREATE INDEX search_documents_discovery ON search_documents (discovery_score DESC, accepted_at DESC, id DESC);
UPDATE search_sync SET cursor = '', sweep_after = 0 WHERE singleton = 1;
