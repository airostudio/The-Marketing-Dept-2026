-- Profile access rules.
-- Run this in: Supabase Dashboard → SQL Editor → New query → Run
-- Requires: supabase-install-all.sql up to supabase-workspaces.sql. Safe to re-run.
--
-- Fixes three things:
--   1. The admin policies on profiles queried profiles, so every browser read
--      failed with 42P17 "infinite recursion detected in policy".
--   2. promote_to_admin / demote_to_user had no permission check and could be
--      called by anyone holding the public API key.
--   3. A user could write their own role, plan, limits, client workspace or
--      email, by updating their row or by deleting and re-inserting it.

-- SECURITY DEFINER runs as the owner, so this lookup does not re-enter the
-- policies that call it.
CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = auth.uid() AND role IN ('admin', 'super_admin')
  );
$$;
GRANT EXECUTE ON FUNCTION public.is_platform_admin() TO anon, authenticated, service_role;

DROP POLICY IF EXISTS "Admins can view all profiles" ON profiles;
CREATE POLICY "Admins can view all profiles" ON profiles
  FOR SELECT USING (public.is_platform_admin());

DROP POLICY IF EXISTS "Admins can update any profile" ON profiles;
CREATE POLICY "Admins can update any profile" ON profiles
  FOR UPDATE USING (public.is_platform_admin());

DROP POLICY IF EXISTS "Admins can delete non-admin profiles" ON profiles;
CREATE POLICY "Admins can delete non-admin profiles" ON profiles
  FOR DELETE USING (public.is_platform_admin() AND role = 'user');

-- Role changes from SQL are for the SQL Editor and the server only.
REVOKE EXECUTE ON FUNCTION public.promote_to_admin(text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.demote_to_user(text)         FROM PUBLIC, anon, authenticated;

-- A signed-in user may edit their own details, not what they are entitled to.
-- The server (service_role) and the SQL Editor are not restricted.
CREATE OR REPLACE FUNCTION public.protect_profile_columns()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  own_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  blocked   boolean;
BEGIN
  IF coalesce(current_setting('role', true), '') NOT IN ('anon', 'authenticated')
     AND coalesce(auth.role(), '') NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;
  IF public.is_platform_admin() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Column defaults are fine: an upsert proposes them before it updates.
    blocked := coalesce(NEW.role, 'user') <> 'user'
      OR coalesce(NEW.plan, 'free') <> 'free'
      OR coalesce(NEW.workspace_role, 'member') <> 'member'
      OR NEW.workspace_id           IS NOT NULL
      OR NEW.stripe_customer_id     IS NOT NULL
      OR NEW.stripe_subscription_id IS NOT NULL
      OR NEW.stripe_price_id        IS NOT NULL
      OR NEW.subscription_status    IS NOT NULL
      OR NEW.current_period_end     IS NOT NULL
      OR NEW.intel_profile_limit    IS NOT NULL
      OR NEW.mission_limit          IS NOT NULL
      OR NEW.daily_send_limit       IS NOT NULL
      OR (NEW.email IS NOT NULL AND lower(NEW.email) <> own_email);
  ELSE
    blocked := NEW.role            IS DISTINCT FROM OLD.role
      OR NEW.plan                   IS DISTINCT FROM OLD.plan
      OR NEW.workspace_role         IS DISTINCT FROM OLD.workspace_role
      OR NEW.workspace_id           IS DISTINCT FROM OLD.workspace_id
      OR NEW.stripe_customer_id     IS DISTINCT FROM OLD.stripe_customer_id
      OR NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id
      OR NEW.stripe_price_id        IS DISTINCT FROM OLD.stripe_price_id
      OR NEW.subscription_status    IS DISTINCT FROM OLD.subscription_status
      OR NEW.current_period_end     IS DISTINCT FROM OLD.current_period_end
      OR NEW.intel_profile_limit    IS DISTINCT FROM OLD.intel_profile_limit
      OR NEW.mission_limit          IS DISTINCT FROM OLD.mission_limit
      OR NEW.daily_send_limit       IS DISTINCT FROM OLD.daily_send_limit
      -- Invitations look users up by this column, so it must stay their own.
      OR (NEW.email IS DISTINCT FROM OLD.email AND lower(coalesce(NEW.email, '')) <> own_email);
  END IF;

  IF blocked THEN
    RAISE EXCEPTION 'Role, plan, limit, client and email fields can only be changed by the billing system or an admin.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_columns ON profiles;
CREATE TRIGGER trg_protect_profile_columns
  BEFORE INSERT OR UPDATE ON profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_columns();
