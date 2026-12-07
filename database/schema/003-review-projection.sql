-- Optional reviewed projection boundary for MCP. Run only after a mapping is approved.
-- This view exposes line-level source fields and no customer identifier.
CREATE VIEW retail_data.mcp_invoice_lines_v1 AS
SELECT
  line.source_row_number AS line_id,
  invoice.invoice_no,
  invoice.invoice_date,
  product.stock_code,
  product.description AS product_description,
  line.quantity,
  line.unit_price,
  country.country_name AS country
FROM retail_data.invoice_lines AS line
JOIN retail_data.invoices AS invoice USING (invoice_id)
JOIN retail_data.products AS product USING (product_id)
JOIN retail_data.countries AS country USING (country_id);

COMMENT ON VIEW retail_data.mcp_invoice_lines_v1 IS
  'Raw permitted projection only; does not define sales, returns, revenue, or order metrics.';

-- Review and grant only after the technical team approves the mapping:
-- GRANT SELECT ON retail_data.mcp_invoice_lines_v1 TO querypilot_mcp_readonly;
