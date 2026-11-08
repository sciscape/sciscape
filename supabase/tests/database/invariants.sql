begin;
-- Anonymous callers cannot query original signed evidence or mutate a catalog view.
set local role anon;
select * from sciscape_catalog_v1.publications;
do $$ begin
 begin perform * from sciscape_private.publications; raise exception 'private access unexpectedly allowed'; exception when insufficient_privilege then null; end;
 begin insert into sciscape_catalog_v1.publications(id) values(repeat('0',64)); raise exception 'write unexpectedly allowed'; exception when insufficient_privilege then null; end;
end $$;
reset role;
insert into sciscape_private.publications(id,public_key) values(repeat('1',64),jsonb_build_object('kty','OKP','crv','Ed25519','x',repeat('A',43)));
do $$ begin
 if exists(select 1 from sciscape_catalog_v1.publications) then raise exception 'lookup-only metadata leaked'; end if;
end $$;
insert into sciscape_private.block_events(target_type,target_value,blocked,reason,operator) values('publication',repeat('1',64),true,'test','test');
do $$ begin
 if exists(select 1 from sciscape_private.visible) then raise exception 'blocked publication visible'; end if;
end $$;
insert into sciscape_private.block_events(target_type,target_value,blocked,reason,operator) values('publication',repeat('1',64),false,'test','test');
do $$ begin
 if not exists(select 1 from sciscape_private.visible) then raise exception 'clear did not restore visibility'; end if;
end $$;
rollback;
