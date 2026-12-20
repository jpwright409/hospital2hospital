-- Run once after migration 032. This is a credential HASH, not the secret.
-- Enables synchronization only; review buttons remain disabled for initial verification.
insert into private.crm_credentials(id,token_hash,enabled,approvals_enabled)
values(true,decode('0a854436ff6ed7b985e2d9937aa7f6118c17c66c6e67f921d2d6fc5c6ff7343e','hex'),true,false)
on conflict(id) do update set token_hash=excluded.token_hash,enabled=true,approvals_enabled=false;
