create table workspace_invitations (
  id text primary key, workspace_id text not null, email text not null collate nocase,
  role text not null, invited_by text not null, token_hash text not null unique,
  expires_at text not null, status text not null, accepted_by text
);
create unique index pending_workspace_email on workspace_invitations(workspace_id,lower(email)) where status='pending';
create unique index pending_document_email on document_invitations(document_id,lower(email)) where status='pending';
create index workspace_invite_expiry on workspace_invitations(workspace_id,expires_at) where status='pending';
create index document_invite_expiry on document_invitations(document_id,expires_at) where status='pending';
create trigger reserve_invitation_seat after insert on workspace_invitations when new.status='pending' begin
  update usage set members=members+1 where workspace_id=new.workspace_id;
end;
create trigger release_invitation_seat after update of status on workspace_invitations when old.status='pending' and new.status in('revoked','expired') begin
  update usage set members=max(0,members-1) where workspace_id=new.workspace_id;
end;

create view hosted_invitations as
 select i.id,i.workspace_id as workspaceId,i.email,i.invited_by as invitedBy,i.expires_at as expiresAt,i.status,i.token_hash as tokenHash,
  'workspace' as kind,i.role,null as documentId,null as access from workspace_invitations i
 union all
 select i.id,i.workspace_id,i.email,i.invited_by,i.expires_at,i.status,i.token_hash,'document',null,i.document_id,i.access from document_invitations i;

create trigger refresh_role after update of role on member when old.role!=new.role begin
  update documents set access_epoch=access_epoch+1 where workspace_id=(select id from workspaces where organization_id=new.organizationId);
  insert into pending_revocations(id,document_ids,principals,epoch,created_at)
    select lower(hex(randomblob(16))),json_array(id),json_object('kind','access','document',id),access_epoch,strftime('%Y-%m-%dT%H:%M:%fZ','now') from documents where workspace_id=(select id from workspaces where organization_id=new.organizationId);
end;

create trigger refresh_member_access after update of member_access on documents when old.member_access!=new.member_access begin
  update documents set access_epoch=access_epoch+1 where id=new.id;
  insert into pending_revocations(id,document_ids,principals,epoch,created_at)
    select lower(hex(randomblob(16))),json_array(id),json_object('kind','access','document',id),access_epoch,strftime('%Y-%m-%dT%H:%M:%fZ','now') from documents where id=new.id;
end;

create trigger refresh_changed_grant after update of access on document_grants when old.access!=new.access begin
  update documents set access_epoch=access_epoch+1 where id=new.document_id;
  insert into pending_revocations(id,document_ids,principals,epoch,created_at)
    select lower(hex(randomblob(16))),json_array(id),json_object('kind','access','document',id),access_epoch,strftime('%Y-%m-%dT%H:%M:%fZ','now') from documents where id=new.document_id;
end;

create trigger refresh_first_grant after insert on document_grants begin
  update documents set access_epoch=access_epoch+1 where id=new.document_id;
  insert into pending_revocations(id,document_ids,principals,epoch,created_at)
    select lower(hex(randomblob(16))),json_array(id),json_object('kind','access','document',id),access_epoch,strftime('%Y-%m-%dT%H:%M:%fZ','now') from documents where id=new.document_id;
end;
