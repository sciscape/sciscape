-- NULL marks pre-migration rows. A synchronized unrated paper has -1.
-- Keep the existing vote column usable during a rolling Worker deployment.
ALTER TABLE search_documents ADD COLUMN discovery_score INTEGER;
CREATE INDEX search_documents_discovery ON search_documents (discovery_score DESC, accepted_at DESC, id DESC);
-- Only a Worker that writes discovery scores can start the first sweep.
ALTER TABLE search_edge_state ADD COLUMN discovery_started INTEGER NOT NULL DEFAULT 0;
