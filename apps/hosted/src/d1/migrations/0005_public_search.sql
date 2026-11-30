create virtual table public_search using fts5(document_id unindexed, title, body);
create trigger rename_public_search after update of title on documents when new.visibility='public'
begin
  update public_search set title=new.title where document_id=new.id;
end;
