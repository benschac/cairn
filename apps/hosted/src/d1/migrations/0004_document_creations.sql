-- Bind a workspace creation key to the original request and its recoverable room.
create table document_creations (
  workspace_id text not null,
  user_id text not null,
  client_id text not null,
  document_id text not null unique,
  title text not null,
  hash text not null,
  reserved_until integer not null default 0,
  primary key(workspace_id,user_id,client_id)
);
