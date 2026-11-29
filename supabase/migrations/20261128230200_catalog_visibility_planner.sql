-- Change the inner visibility view in its own transaction. Catalog and search
-- can acquire these view locks in different orders, so no transaction should
-- request exclusive locks on both views.
set local lock_timeout = '5s';

-- Exactly the rows of publication_visibility with blocked_by null (all
-- compared columns are NOT NULL, so NOT IN equals NOT EXISTS). Each block set
-- is hashed once per query, and the planner estimates nearly every row
-- visible. The CASE form was estimated at 0.5% of rows, and anti-joins could
-- be planned as a nested loop over every block for every publication.
create or replace view sciscape_private.visible_publications as
select p.id, p.key_x, p.accepted_at
  from sciscape_private.publications p
 where p.id not in (select b.target_value from sciscape_private.active_blocks b where b.target_type = 'publication')
   and p.key_x not in (select k.key_x from sciscape_private.blocked_signing_keys k);
