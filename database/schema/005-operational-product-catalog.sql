-- Add a sparse operational product catalog without changing imported history.
-- Run as the retail database owner after the Online Retail schema is installed.
BEGIN;

DO $role$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'querypilot_retail_writer'
  ) THEN
    CREATE ROLE querypilot_retail_writer
      NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  ELSE
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles
      WHERE rolname = 'querypilot_retail_writer'
        AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    ) THEN
      RAISE EXCEPTION 'Existing querypilot_retail_writer role has unsafe attributes';
    END IF;
  END IF;
END
$role$;

CREATE TABLE IF NOT EXISTS retail_data.operational_products (
  catalog_id text GENERATED ALWAYS AS (stock_code) STORED PRIMARY KEY,
  stock_code text NOT NULL,
  display_name text NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  CONSTRAINT operational_products_stock_code_valid CHECK (
    stock_code = btrim(stock_code) AND stock_code <> '' AND char_length(stock_code) <= 120
  ),
  CONSTRAINT operational_products_display_name_valid CHECK (
    display_name = btrim(display_name) AND display_name <> '' AND char_length(display_name) <= 120
  ),
  CONSTRAINT operational_products_revision_valid CHECK (revision > 0)
);

CREATE OR REPLACE FUNCTION retail_data.guard_operational_products()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, retail_data
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.revision := 1;
    RETURN NEW;
  END IF;

  IF NEW.stock_code IS DISTINCT FROM OLD.stock_code THEN
    RAISE EXCEPTION 'StockCode is immutable after product creation'
      USING ERRCODE = '23514', CONSTRAINT = 'operational_products_stock_code_immutable';
  END IF;

  NEW.revision := OLD.revision + 1;
  RETURN NEW;
END
$function$;

DO $trigger$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'retail_data.operational_products'::regclass
      AND tgname = 'operational_products_guard'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER operational_products_guard
      BEFORE INSERT OR UPDATE ON retail_data.operational_products
      FOR EACH ROW EXECUTE FUNCTION retail_data.guard_operational_products();
  END IF;
END
$trigger$;

REVOKE ALL ON TABLE retail_data.operational_products FROM PUBLIC;
REVOKE ALL ON FUNCTION retail_data.guard_operational_products() FROM PUBLIC;
GRANT USAGE ON SCHEMA retail_data, retail_audit TO querypilot_retail_writer;
GRANT SELECT ON retail_data.operational_products TO querypilot_retail_writer;
GRANT INSERT (stock_code, display_name)
  ON retail_data.operational_products TO querypilot_retail_writer;
GRANT UPDATE (stock_code, display_name, revision)
  ON retail_data.operational_products TO querypilot_retail_writer;
GRANT EXECUTE ON FUNCTION retail_data.guard_operational_products()
  TO querypilot_retail_writer;

REVOKE ALL ON TABLE retail_audit.form_events FROM PUBLIC;
GRANT SELECT ON retail_audit.form_events TO querypilot_retail_writer;
GRANT INSERT (dataset_id, mapping_version, actor_id, actor_username, action,
              target_type, target_id, old_values, new_values)
  ON retail_audit.form_events TO querypilot_retail_writer;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON retail_audit.form_events FROM querypilot_retail_writer;

-- Keep the existing mapping labels as the fallback and add sparse operational overrides.
DO $view$
BEGIN
  IF to_regclass('retail_data.product_labels_v1_2_1_mapping_dev') IS NULL
     AND to_regclass('retail_data.product_labels_v1_2_1_dev') IS NOT NULL THEN
    ALTER VIEW retail_data.product_labels_v1_2_1_dev
      RENAME TO product_labels_v1_2_1_mapping_dev;
  END IF;

  IF to_regclass('retail_data.product_labels_v1_2_1_dev') IS NULL THEN
    EXECUTE $sql$
      CREATE VIEW retail_data.product_labels_v1_2_1_dev AS
      SELECT base.product_identifier,
             COALESCE(operational.display_name, base.display_label) AS display_label,
             CASE WHEN operational.stock_code IS NULL THEN base.review_status
                  ELSE 'operational-override' END AS review_status,
             base.classification,
             base.merchandise_ranking_eligible
      FROM retail_data.product_labels_v1_2_1_mapping_dev AS base
      LEFT JOIN retail_data.operational_products AS operational
        ON operational.stock_code = base.product_identifier
      UNION ALL
      SELECT operational.stock_code AS product_identifier,
             operational.display_name,
             'operational'::text AS review_status,
             'unclassified'::text AS classification,
             false AS merchandise_ranking_eligible
      FROM retail_data.operational_products AS operational
      WHERE NOT EXISTS (
        SELECT 1 FROM retail_data.product_labels_v1_2_1_mapping_dev AS base
        WHERE base.product_identifier = operational.stock_code
      )
    $sql$;
  END IF;
END
$view$;

REVOKE ALL ON TABLE retail_data.product_labels_v1_2_1_dev FROM PUBLIC;
GRANT SELECT ON retail_data.product_labels_v1_2_1_dev
  TO querypilot_browse_readonly, querypilot_mcp_readonly;

COMMENT ON TABLE retail_data.operational_products IS
  'Sparse current product names and operational products; separate from imported historical product descriptions.';
COMMENT ON COLUMN retail_data.operational_products.catalog_id IS
  'Generated form/API key equal to immutable StockCode.';
COMMENT ON COLUMN retail_data.operational_products.revision IS
  'System-managed optimistic concurrency revision.';
COMMENT ON VIEW retail_data.product_labels_v1_2_1_dev IS
  'Mapping labels with sparse operational name overrides; catalog-only products are unclassified and excluded from sales rankings.';

COMMIT;
