create table document_links (
  source_id text not null,
  target_id text not null,
  target_section text not null,
  source_section text not null,
  primary key(source_id,target_id,target_section,source_section)
);
create index document_link_targets on document_links(target_id);

create table document_link_backfill(document_id text primary key,attempts integer not null default 0);
insert into document_link_backfill(document_id) select id from documents;
