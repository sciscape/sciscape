-- Earth and Planetary Astrophysics uses the Astronomy default. A separate
-- environmental subject tag or an editorial decision can place it in both.
select sciscape_private.set_campaign_field_subject(
  'earth-and-environmental-sciences', 'arxiv', 'astro-ph.EP', false
);
