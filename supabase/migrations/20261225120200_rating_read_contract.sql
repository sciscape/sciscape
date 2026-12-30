create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.ratings
  for each row execute function sciscape_private.catalog_read_only();

create index rating_events_model_feed on sciscape_private.rating_events(rubric, model, accepted_at desc, id desc);
create index rating_events_signer on sciscape_private.rating_events(key_x, publication_id);
