-- Public, version-specific AlphaXiv links verified against the full SCI digest.
create table sciscape_private.alphaxiv_publications (
  publication_id text collate "C" primary key references sciscape_private.publications (id),
  paper_id text collate "C" not null unique,
  constraint alphaxiv_paper_id_format check (paper_id ~ '^[0-9]{4}[.][A-Za-z0-9][A-Za-z0-9._-]{0,149}v[1-9][0-9]{0,5}$')
);

create or replace function sciscape_private.publication_page_state(p_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v sciscape_private.publication_visibility%rowtype;
  v_alphaxiv_id text;
begin
  if p_id is null or p_id !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid publication id';
  end if;
  if sciscape_private.publication_id_blocked(p_id) then
    return jsonb_build_object('id', p_id, 'state', 'blocked');
  end if;
  select * into v from sciscape_private.publication_visibility pv where pv.id = p_id;
  if not found then
    return jsonb_build_object('id', p_id, 'state', 'unknown');
  elsif v.blocked_by is not null then
    return jsonb_build_object('id', p_id, 'state', 'blocked');
  elsif v.accepted_at is not null then
    select a.paper_id into v_alphaxiv_id
      from sciscape_private.alphaxiv_publications a where a.publication_id = p_id;
    return jsonb_build_object('id', p_id, 'state', 'catalog', 'accepted_at', v.accepted_at)
      || case when v_alphaxiv_id is null then '{}'::jsonb
              else jsonb_build_object('alphaxiv_id', v_alphaxiv_id) end;
  end if;
  return jsonb_build_object('id', p_id, 'state', 'lookup_only');
end
$$;

revoke all privileges on sciscape_private.alphaxiv_publications from public, anon, authenticated, service_role;

grant select, insert, update, delete on sciscape_private.alphaxiv_publications to sciscape_operator;
alter table sciscape_private.alphaxiv_publications enable row level security;
create policy operator_manage on sciscape_private.alphaxiv_publications to sciscape_operator using (true) with check (true);

-- Existing TESS paper. The public v1 PDF embeds a manifest with this SHA-256.
insert into sciscape_private.alphaxiv_publications (publication_id, paper_id)
select id, '2611.sci-a5131355b961v1' from sciscape_private.publications
where id = 'a5131355b9615ad61701e5d9153c945a9c7131afa9f7fc74727e0c5924dba0c6' and accepted_at is not null;
