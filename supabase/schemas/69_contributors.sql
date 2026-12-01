-- Accounts can establish shared control by verifying the same signing key.
-- Only current claims on public catalog keys form links. Matching display
-- names, expired/invalidated claims, and revoked/blocked keys never form links.
create function sciscape_private.contributor_account_groups()
returns table (account_type text, account_id text, contributor_id text)
language sql stable security definer set search_path = ''
as $$
  with recursive associations as materialized (
    select distinct c.account_type, c.account_id, c.key_x
      from sciscape_private.current_account_claims c
     where c.account_type in ('domain', 'github', 'huggingface')
       and exists (select 1 from sciscape_private.visible_catalog p where p.key_x = c.key_x)
  ), connected (root, account_type, account_id) as (
    select a.account_type || ':' || a.account_id, a.account_type, a.account_id from associations a
    union
    select r.root, b.account_type, b.account_id
      from connected r
      join associations a on a.account_type = r.account_type and a.account_id = r.account_id
      join associations b on b.key_x = a.key_x
  )
  select c.account_type, c.account_id, min(c.root collate "C") from connected c
   group by c.account_type, c.account_id
$$;

create function sciscape_private.contributor_search_accounts(p_id text)
returns table (account_type text, account_id text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  -- Ordinary searches should not build the account graph.
  if p_id is null then return; end if;
  return query
    with groups as materialized (
      select * from sciscape_private.contributor_account_groups()
    )
    select g.account_type, g.account_id from groups g
     where g.contributor_id = (
       select anchor.contributor_id from groups anchor
        where anchor.account_type = split_part(p_id, ':', 1)
          and anchor.account_id = substr(p_id, strpos(p_id, ':') + 1)
     );
  -- Admission-only accounts remain searchable when a claim expires or a link disappears.
  if not found and strpos(p_id, ':') > 1 then
    return query select split_part(p_id, ':', 1), substr(p_id, strpos(p_id, ':') + 1);
  end if;
end
$$;
