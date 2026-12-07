-- Small synthetic fixture for schema checks. Not business data and not a metric example.
INSERT INTO retail_data.customers (customer_id) VALUES (900000001)
ON CONFLICT DO NOTHING;

INSERT INTO retail_data.countries (country_name) VALUES ('Fixture Country')
ON CONFLICT (country_name) DO NOTHING;

INSERT INTO retail_data.products (stock_code, description) VALUES
  ('FIXTURE-001', 'Synthetic fixture product A'),
  ('FIXTURE-002', 'Synthetic fixture product B')
ON CONFLICT DO NOTHING;

INSERT INTO retail_data.invoices (invoice_no, invoice_date, customer_id, country_id)
SELECT 'FIXTURE-INV-001', timestamp '2026-01-01 12:00:00', 900000001, country_id
FROM retail_data.countries WHERE country_name = 'Fixture Country'
ON CONFLICT (invoice_no, invoice_date) DO NOTHING;

INSERT INTO retail_data.invoice_lines (source_row_number, invoice_id, product_id, quantity, unit_price)
SELECT fixture.source_row_number, invoice.invoice_id, product.product_id, fixture.quantity, fixture.unit_price
FROM (VALUES
  (900000001::bigint, 'FIXTURE-001'::text, 'Synthetic fixture product A'::text, 2, 10.00::numeric),
  (900000002::bigint, 'FIXTURE-002'::text, 'Synthetic fixture product B'::text, 1, 5.00::numeric)
) AS fixture(source_row_number, stock_code, description, quantity, unit_price)
JOIN retail_data.invoices AS invoice ON invoice.invoice_no = 'FIXTURE-INV-001'
JOIN retail_data.products AS product
  ON product.stock_code = fixture.stock_code AND product.description = fixture.description
ON CONFLICT (source_row_number) DO NOTHING;
