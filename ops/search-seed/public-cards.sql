-- Run against an isolated restore of the recovery archive.
with recursive pages(rows) as (
  values (sciscape_private.search_index_batch('', true))
  union all
  select sciscape_private.search_index_batch(rows -> -1 ->> 'id', true)
    from pages
   where jsonb_array_length(rows) = 75
)
select entry::text
  from pages cross join lateral jsonb_array_elements(pages.rows) entry
 where entry -> 'document' <> 'null'::jsonb;
