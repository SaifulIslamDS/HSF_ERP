# Pilot master data script

Reviewed by the migration owner. The package builder extracts this fence verbatim.

Every value is supplied by the owner at run time. The script never invents an
identifier, a name, a code or a status. It runs after scripts 01-06 (which create
`operational_units` and `operational_unit_locations`) and before script 07.

```sql
-- Hosted pilot master data: the minimum approved organization, COM operational
-- unit, Head Office location and their active mapping.
--
-- Required psql variables (all owner-approved):
--   hsf_org              organization UUID
--   hsf_org_legal_name   organization legal name
--   hsf_org_short_name   organization short name
--   hsf_unit             COM operational-unit UUID
--   hsf_unit_code        COM unit code
--   hsf_location         Head Office location UUID
--   hsf_location_code    Head Office code
--   hsf_location_name    Head Office name
--   hsf_location_type    Head Office type
--
-- Idempotent: inserts only absent rows and never overwrites owner data. An
-- existing row that contradicts the approved values aborts the transaction.

BEGIN;
SET LOCAL search_path = public, pg_catalog;

CREATE TEMP TABLE hsf_master_input ON COMMIT DROP AS
SELECT
  :'hsf_org'::uuid             AS org,
  btrim(:'hsf_org_legal_name') AS org_legal_name,
  btrim(:'hsf_org_short_name') AS org_short_name,
  :'hsf_unit'::uuid            AS unit,
  btrim(:'hsf_unit_code')      AS unit_code,
  :'hsf_location'::uuid        AS location,
  btrim(:'hsf_location_code')  AS loc_code,
  btrim(:'hsf_location_name')  AS loc_name,
  btrim(:'hsf_location_type')  AS loc_type;

DO $seed$
DECLARE
  v hsf_master_input%ROWTYPE;
  problem text;
BEGIN
  SELECT * INTO STRICT v FROM hsf_master_input;

  SELECT string_agg(name, ', ') INTO problem FROM (
    SELECT 'organization legal name' AS name WHERE v.org_legal_name = ''
    UNION ALL SELECT 'organization short name' WHERE v.org_short_name = ''
    UNION ALL SELECT 'COM unit code' WHERE v.unit_code = ''
    UNION ALL SELECT 'Head Office code' WHERE v.loc_code = ''
    UNION ALL SELECT 'Head Office name' WHERE v.loc_name = ''
    UNION ALL SELECT 'Head Office type' WHERE v.loc_type = ''
  ) blank;
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: approved master data is blank (%)', problem;
  END IF;

  INSERT INTO organizations (id, legal_name, short_name, updated_at)
  VALUES (v.org, v.org_legal_name, v.org_short_name, CURRENT_TIMESTAMP)
  ON CONFLICT (id) DO NOTHING;
  IF NOT EXISTS (
    SELECT 1 FROM organizations
     WHERE id = v.org AND legal_name = v.org_legal_name AND short_name = v.org_short_name
  ) THEN
    RAISE EXCEPTION 'STOP: existing organization % contradicts approved values', v.org;
  END IF;

  INSERT INTO operational_units (id, organization_id, code, status)
  VALUES (v.unit, v.org, v.unit_code, 'ACTIVE')
  ON CONFLICT (id) DO NOTHING;
  IF NOT EXISTS (
    SELECT 1 FROM operational_units
     WHERE id = v.unit AND organization_id = v.org AND code = v.unit_code
       AND status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'STOP: existing operational unit % contradicts approved values', v.unit;
  END IF;

  INSERT INTO locations (id, organization_id, code, name, type, status, updated_at)
  VALUES (v.location, v.org, v.loc_code, v.loc_name, v.loc_type, 'ACTIVE', CURRENT_TIMESTAMP)
  ON CONFLICT (id) DO NOTHING;
  IF NOT EXISTS (
    SELECT 1 FROM locations
     WHERE id = v.location AND organization_id = v.org AND code = v.loc_code
       AND name = v.loc_name AND type = v.loc_type AND status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'STOP: existing location % contradicts approved values', v.location;
  END IF;

  INSERT INTO operational_unit_locations (organization_id, unit_id, location_id, status)
  VALUES (v.org, v.unit, v.location, 'ACTIVE')
  ON CONFLICT (organization_id, unit_id, location_id) DO NOTHING;
  IF NOT EXISTS (
    SELECT 1 FROM operational_unit_locations
     WHERE organization_id = v.org AND unit_id = v.unit AND location_id = v.location
       AND status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'STOP: existing unit/location mapping contradicts approved values';
  END IF;
END
$seed$;

COMMIT;
```
