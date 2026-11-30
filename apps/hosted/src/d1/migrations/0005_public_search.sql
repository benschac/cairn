create virtual table public_search using fts5(document_id unindexed, title, body);
create trigger rename_public_search after update of title on documents when new.visibility='public'
begin
  update public_search set title=new.title where document_id=new.id;
end;

-- Existing public titles are discoverable immediately. Each room owns its Markdown body.
create table public_search_backfill (document_id text primary key, attempts integer not null default 0);
insert into public_search(document_id,title,body)
  select id,title,'' from documents where visibility='public';
insert into public_search_backfill(document_id)
  select id from documents where visibility='public';
