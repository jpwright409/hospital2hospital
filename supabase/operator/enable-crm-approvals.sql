-- Run after the historical import and status synchronization are verified.
-- Both reviewers must have active confirmed H2H administrator accounts.
update private.crm_credentials set approvals_enabled=true where id and enabled;
