-- Run as a database administrator after 001-retail-schema.sql.
-- This NOLOGIN group role has access only to the approved browse projection.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'querypilot_mcp_readonly') THEN
    CREATE ROLE querypilot_mcp_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
$role$;

REVOKE ALL ON SCHEMA retail_data FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA retail_data FROM PUBLIC;
GRANT USAGE ON SCHEMA retail_data TO querypilot_mcp_readonly;
GRANT SELECT ON retail_data.browse_v1 TO querypilot_mcp_readonly;
GRANT SELECT ON retail_data.mcp_invoice_lines_v1 TO querypilot_mcp_readonly;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON ALL TABLES IN SCHEMA retail_data FROM querypilot_mcp_readonly;

-- Provision a LOGIN role and secret out of band, then grant membership:
--   CREATE ROLE querypilot_mcp_login LOGIN IN ROLE querypilot_mcp_readonly;
-- Supply its password through a secret manager / local MCP_DATABASE_URL, never this file.
