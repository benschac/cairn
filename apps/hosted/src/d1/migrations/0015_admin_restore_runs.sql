-- Each restore and each upload of archive parts, so a run killed before its clean-up is swept later.
create table admin_restore_runs (run text primary key, started integer not null);
