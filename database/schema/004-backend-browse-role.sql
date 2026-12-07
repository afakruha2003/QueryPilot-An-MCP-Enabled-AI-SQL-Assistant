-- Apply as the retail database owner after 001-retail-schema.sql.
-- Backend browsing gets a separate read-only identity from the MCP login.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'querypilot_browse_readonly') THEN
    CREATE ROLE querypilot_browse_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
$role$;

REVOKE ALL ON SCHEMA retail_data FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA retail_data FROM PUBLIC;
GRANT USAGE ON SCHEMA retail_data TO querypilot_browse_readonly;
GRANT SELECT ON retail_data.browse_v1 TO querypilot_browse_readonly;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON ALL TABLES IN SCHEMA retail_data FROM querypilot_browse_readonly;

-- Create a LOGIN role with membership in querypilot_browse_readonly out of band.
-- Keep its unique password only in local secret configuration; never reuse the MCP login.
