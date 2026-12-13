# Rollback script

Reviewed by the migration owner. The package builder extracts this fence verbatim.

```sql
-- Pilot rollback. Disables the boundary, withdraws runtime access and removes
-- the pilot release and binding. Authorization audit rows are preserved.
--
-- Run as the migration owner (`postgres`). The application deployment must be
-- reverted (or the switch cleared) at the same time; see the migration package.

BEGIN;
SET LOCAL search_path = public, pg_catalog;

UPDATE com_profile_releases
   SET state = 'DISABLED', activated_at = NULL, activated_by_id = NULL
 WHERE route = '/api/v1/administration/organization-profile';

UPDATE hsf_auth_private.com_roster_control SET enabled = false WHERE singleton;

DELETE FROM com_profile_releases
 WHERE environment IN ('STAGING', 'PRODUCTION')
   AND route = '/api/v1/administration/organization-profile';

DELETE FROM com_environment_bindings WHERE environment = 'pilot';

COMMIT;

-- Withdraw the runtime logins. DROP OWNED removes any residual grants.
DO $roles$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hsf_com_pilot_api') THEN
    EXECUTE 'DROP OWNED BY hsf_com_pilot_api';
    EXECUTE 'DROP ROLE hsf_com_pilot_api';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hsf_com_pilot_web') THEN
    EXECUTE 'DROP OWNED BY hsf_com_pilot_web';
    EXECUTE 'DROP ROLE hsf_com_pilot_web';
  END IF;
END
$roles$;
```
