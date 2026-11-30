-- Restore rows remain outside application tables until the entire archive has been verified.
create table admin_restore_entries (
  run text not null, seq integer not null, document text, tbl text not null, data text,
  primary key(run,seq)
);
create index admin_restore_documents on admin_restore_entries(run,document,seq);
create table admin_restore_claim (
  singleton integer primary key check(singleton=1), digest text not null, owner text not null, expires integer not null, publishing integer not null default 0, fresh integer not null check(fresh=1)
);

create trigger lock_workspace_creation_during_restore before insert on workspaces
when exists(select 1 from admin_restore_claim where publishing=0 and expires>unixepoch())
begin
  select raise(abort,'A restore is in progress.');
end;
