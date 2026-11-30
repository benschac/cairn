-- A user who signs up while a restore holds its claim would collide with a restored account when it publishes.
create trigger lock_user_creation_during_restore before insert on user
when exists(select 1 from admin_restore_claim where publishing=0 and expires>unixepoch())
begin
  select raise(abort,'A restore is in progress.');
end;
