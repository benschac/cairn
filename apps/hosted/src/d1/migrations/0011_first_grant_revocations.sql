create trigger refresh_first_grant after insert on document_grants
when not exists(select 1 from admin_restore_claim where publishing=1) begin
  update documents set access_epoch=access_epoch+1 where id=new.document_id;
  insert into pending_revocations(id,document_ids,principals,epoch,created_at)
    select lower(hex(randomblob(16))),json_array(id),json_object('kind','access','document',id),access_epoch,strftime('%Y-%m-%dT%H:%M:%fZ','now') from documents where id=new.document_id;
end;
