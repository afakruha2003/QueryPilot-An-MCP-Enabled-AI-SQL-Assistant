-- Isolated synthetic multi-schema compatibility fixture. No personal data.
CREATE SCHEMA IF NOT EXISTS shop_demo;

CREATE TABLE IF NOT EXISTS shop_demo.market (
  market_code text PRIMARY KEY,
  country_name text NOT NULL
);
CREATE TABLE IF NOT EXISTS shop_demo.product_catalog (
  product_id text PRIMARY KEY,
  sku_code text NOT NULL UNIQUE,
  display_name text NOT NULL,
  product_type text NOT NULL CHECK (product_type IN ('merchandise', 'service'))
);
CREATE TABLE IF NOT EXISTS shop_demo.sales_order (
  order_key text PRIMARY KEY,
  placed_at timestamptz NOT NULL,
  market_code text NOT NULL REFERENCES shop_demo.market(market_code),
  payment_state text NOT NULL CHECK (payment_state IN ('paid', 'open', 'voided')),
  currency_code text NOT NULL CHECK (currency_code = 'CAD')
);
CREATE TABLE IF NOT EXISTS shop_demo.sales_line (
  line_key text PRIMARY KEY,
  order_key text NOT NULL REFERENCES shop_demo.sales_order(order_key),
  product_id text NOT NULL REFERENCES shop_demo.product_catalog(product_id),
  units integer NOT NULL CHECK (units > 0),
  unit_amount numeric(12,2) NOT NULL CHECK (unit_amount >= 0)
);
CREATE TABLE IF NOT EXISTS shop_demo.credit_note (
  credit_key text PRIMARY KEY,
  original_order_key text NOT NULL REFERENCES shop_demo.sales_order(order_key),
  issued_at timestamptz NOT NULL,
  posting_state text NOT NULL CHECK (posting_state IN ('posted', 'draft')),
  currency_code text NOT NULL CHECK (currency_code = 'CAD')
);
CREATE TABLE IF NOT EXISTS shop_demo.credit_note_line (
  credit_line_key text PRIMARY KEY,
  credit_key text NOT NULL REFERENCES shop_demo.credit_note(credit_key),
  product_id text NOT NULL REFERENCES shop_demo.product_catalog(product_id),
  units_credited integer NOT NULL CHECK (units_credited > 0),
  unit_amount numeric(12,2) NOT NULL CHECK (unit_amount >= 0)
);

CREATE OR REPLACE VIEW shop_demo.product_directory_v1 AS
SELECT sku_code AS product_identifier, display_name AS display_label,
       product_type AS classification,
       (product_type = 'merchandise') AS merchandise_ranking_eligible
FROM shop_demo.product_catalog;

CREATE OR REPLACE VIEW shop_demo.sales_analytics_v1 AS
WITH sale_facts AS (
  SELECT l.line_key AS line_id,
         CASE WHEN o.payment_state = 'paid' THEN (l.units * l.unit_amount)::numeric(14,2)
              ELSE 0::numeric(14,2) END AS gross,
         CASE WHEN o.payment_state = 'paid' THEN o.order_key END AS sale_id,
         NULL::numeric(14,2) AS returns,
         NULL::text AS return_id,
         (o.placed_at AT TIME ZONE 'UTC')::date AS date,
         m.country_name AS country,
         p.display_name AS product,
         CASE WHEN o.payment_state = 'paid' THEN l.units END AS sale_units,
         p.sku_code AS product_identifier,
         (p.product_type = 'merchandise') AS merchandise_ranking_eligible,
         CASE WHEN o.payment_state = 'paid' AND p.product_type = 'merchandise' THEN l.units END AS merchandise_units
  FROM shop_demo.sales_line l
  JOIN shop_demo.sales_order o USING (order_key)
  JOIN shop_demo.market m USING (market_code)
  JOIN shop_demo.product_catalog p USING (product_id)
), return_facts AS (
  SELECT cl.credit_line_key AS line_id,
         0::numeric(14,2) AS gross,
         NULL::text AS sale_id,
         (cl.units_credited * cl.unit_amount)::numeric(14,2) AS returns,
         c.credit_key AS return_id,
         (c.issued_at AT TIME ZONE 'UTC')::date AS date,
         m.country_name AS country,
         p.display_name AS product,
         NULL::integer AS sale_units,
         p.sku_code AS product_identifier,
         (p.product_type = 'merchandise') AS merchandise_ranking_eligible,
         NULL::integer AS merchandise_units
  FROM shop_demo.credit_note_line cl
  JOIN shop_demo.credit_note c USING (credit_key)
  JOIN shop_demo.sales_order o ON o.order_key = c.original_order_key
  JOIN shop_demo.market m USING (market_code)
  JOIN shop_demo.product_catalog p USING (product_id)
  WHERE c.posting_state = 'posted'
)
SELECT * FROM sale_facts
UNION ALL
SELECT * FROM return_facts;

COMMENT ON VIEW shop_demo.product_directory_v1 IS 'Synthetic product directory; service products are excluded from merchandise rankings.';
COMMENT ON VIEW shop_demo.sales_analytics_v1 IS 'Synthetic CAD analytics projection; sales require paid orders and posted credit notes define financial reversals.';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'querypilot_mcp_readonly') THEN
    RAISE EXCEPTION 'Expected pre-existing querypilot_mcp_readonly role';
  END IF;
END $$;
REVOKE ALL ON SCHEMA shop_demo FROM PUBLIC;
GRANT USAGE ON SCHEMA shop_demo TO querypilot_mcp_readonly;
REVOKE ALL ON ALL TABLES IN SCHEMA shop_demo FROM querypilot_mcp_readonly;
GRANT SELECT ON shop_demo.product_directory_v1, shop_demo.sales_analytics_v1 TO querypilot_mcp_readonly;

