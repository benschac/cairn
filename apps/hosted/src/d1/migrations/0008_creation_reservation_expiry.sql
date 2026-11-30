-- Existing unfinished creations start unreserved and can be retried.
alter table document_creations add column reserved_until integer not null default 0;
