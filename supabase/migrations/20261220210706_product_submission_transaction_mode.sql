begin;

-- PostgREST runs POST calls to STABLE functions in READ ONLY transactions.
-- This preflight calls require_inventory_manager(), which deliberately takes
-- FOR SHARE locks. VOLATILE selects READ WRITE for the existing RPC POST.
-- Preserve its body, SECURITY DEFINER boundary, caller guards and grants.
alter function public.product_submission_duplicates(uuid,text,text) volatile;

notify pgrst, 'reload schema';
commit;
