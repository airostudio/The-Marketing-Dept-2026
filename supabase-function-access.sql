-- Server-only database functions.
-- Run this in: Supabase Dashboard → SQL Editor → New query → Run
-- Requires: supabase-install-all.sql up to supabase-profile-access.sql. Safe to re-run.
--
-- These run with the owner's rights and do not check who is calling, and
-- Supabase lets the public API key execute new functions by default. Only the
-- server (service_role) calls them. A new function of this kind must be added
-- here, or check the caller itself.
--
-- Not listed: is_platform_admin, is_intel_profile_member,
-- is_intel_profile_owner and can_edit_intel_profile. Row-level security
-- policies run them as the signed-in user.

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname IN (
         'ab_test_results', 'campaign_email_stats', 'campaign_revenue',
         'claim_send_quota', 'consume_credits', 'consume_mission_usage',
         'get_intel_profile_limit', 'get_project_stats', 'increment_mission_usage',
         'mark_failure_notified', 'prune_failure_events', 'record_system_failure',
         'refund_credits', 'suppressed_emails')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
