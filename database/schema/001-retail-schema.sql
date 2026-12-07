-- PostgreSQL 15+ schema for the Online Retail source workbook.
-- Raw source values are preserved; business interpretations belong in approved mappings.
CREATE SCHEMA IF NOT EXISTS retail_data;

CREATE TABLE IF NOT EXISTS retail_data.customers (
  customer_id bigint PRIMARY KEY CHECK (customer_id > 0)
);

CREATE TABLE IF NOT EXISTS retail_data.countries (
  country_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  country_name text NOT NULL UNIQUE CHECK (btrim(country_name) <> '')
);

CREATE TABLE IF NOT EXISTS retail_data.products (
  product_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  stock_code text NOT NULL CHECK (btrim(stock_code) <> ''),
  description text,
  CONSTRAINT products_source_identity_uq UNIQUE NULLS NOT DISTINCT (stock_code, description)
);

CREATE TABLE IF NOT EXISTS retail_data.invoices (
  invoice_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_no text NOT NULL CHECK (btrim(invoice_no) <> ''),
  invoice_date timestamp without time zone NOT NULL,
  customer_id bigint REFERENCES retail_data.customers(customer_id) ON DELETE RESTRICT,
  country_id bigint NOT NULL REFERENCES retail_data.countries(country_id) ON DELETE RESTRICT,
  CONSTRAINT invoices_source_identity_uq UNIQUE (invoice_no, invoice_date)
);

CREATE TABLE IF NOT EXISTS retail_data.invoice_lines (
  source_row_number bigint PRIMARY KEY CHECK (source_row_number > 0),
  invoice_id bigint NOT NULL REFERENCES retail_data.invoices(invoice_id) ON DELETE RESTRICT,
  product_id bigint NOT NULL REFERENCES retail_data.products(product_id) ON DELETE RESTRICT,
  quantity integer NOT NULL,
  unit_price numeric(12, 4) NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS invoices_date_idx ON retail_data.invoices (invoice_date, invoice_id);
CREATE INDEX IF NOT EXISTS invoices_country_idx ON retail_data.invoices (country_id, invoice_id);
CREATE INDEX IF NOT EXISTS invoice_lines_invoice_idx ON retail_data.invoice_lines (invoice_id, source_row_number);
CREATE INDEX IF NOT EXISTS invoice_lines_product_idx ON retail_data.invoice_lines (product_id, invoice_id);

-- A narrow browse projection for Member A's existing adapter. It deliberately omits customer IDs.
CREATE VIEW retail_data.browse_v1 AS
SELECT
  line.source_row_number AS stable_line_id,
  invoice.invoice_no AS invoice_code,
  product.description AS product_name,
  invoice.invoice_date AS invoice_date,
  country.country_name AS market
FROM retail_data.invoice_lines AS line
JOIN retail_data.invoices AS invoice USING (invoice_id)
JOIN retail_data.products AS product USING (product_id)
JOIN retail_data.countries AS country USING (country_id);

COMMENT ON VIEW retail_data.browse_v1 IS
  'Narrow read projection; no customer identifier. Metric semantics are intentionally not encoded.';
