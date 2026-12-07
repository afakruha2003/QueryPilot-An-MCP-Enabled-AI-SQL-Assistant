INSERT INTO shop_demo.market (market_code, country_name) VALUES
  ('ca-on', 'Canada'), ('us-wa', 'United States')
ON CONFLICT (market_code) DO UPDATE SET country_name = EXCLUDED.country_name;

INSERT INTO shop_demo.product_catalog (product_id, sku_code, display_name, product_type) VALUES
  ('p-lamp', 'SKU-LAMP', 'Desk Lamp', 'merchandise'),
  ('p-mug', 'SKU-MUG', 'Ceramic Mug', 'merchandise'),
  ('p-chair', 'SKU-CHAIR', 'Reading Chair', 'merchandise'),
  ('p-ship', 'SKU-SHIP', 'Shipping Fee', 'service')
ON CONFLICT (product_id) DO UPDATE SET sku_code = EXCLUDED.sku_code,
  display_name = EXCLUDED.display_name, product_type = EXCLUDED.product_type;

INSERT INTO shop_demo.sales_order (order_key, placed_at, market_code, payment_state, currency_code) VALUES
  ('ord-100', '2026-01-03 10:00:00+00', 'ca-on', 'paid', 'CAD'),
  ('ord-101', '2026-01-03 11:00:00+00', 'ca-on', 'paid', 'CAD'),
  ('ord-102', '2026-01-04 12:00:00+00', 'ca-on', 'paid', 'CAD'),
  ('ord-103', '2026-02-01 13:00:00+00', 'ca-on', 'paid', 'CAD'),
  ('ord-104', '2026-02-05 14:00:00+00', 'ca-on', 'paid', 'CAD'),
  ('ord-105', '2026-02-06 15:00:00+00', 'ca-on', 'voided', 'CAD'),
  ('ord-106', '2026-02-09 16:00:00+00', 'us-wa', 'paid', 'CAD'),
  ('ord-107', '2026-02-11 17:00:00+00', 'ca-on', 'open', 'CAD')
ON CONFLICT (order_key) DO UPDATE SET placed_at = EXCLUDED.placed_at,
  market_code = EXCLUDED.market_code, payment_state = EXCLUDED.payment_state,
  currency_code = EXCLUDED.currency_code;

INSERT INTO shop_demo.sales_line (line_key, order_key, product_id, units, unit_amount) VALUES
  ('ln-100a', 'ord-100', 'p-lamp', 2, 40), ('ln-100b', 'ord-100', 'p-mug', 1, 15),
  ('ln-101a', 'ord-101', 'p-lamp', 1, 40), ('ln-101b', 'ord-101', 'p-ship', 1, 8),
  ('ln-102a', 'ord-102', 'p-chair', 1, 120), ('ln-102b', 'ord-102', 'p-mug', 2, 15),
  ('ln-103a', 'ord-103', 'p-lamp', 1, 40), ('ln-103b', 'ord-103', 'p-chair', 1, 120),
  ('ln-104a', 'ord-104', 'p-mug', 1, 15), ('ln-104b', 'ord-104', 'p-ship', 1, 8),
  ('ln-105a', 'ord-105', 'p-chair', 2, 120), ('ln-106a', 'ord-106', 'p-mug', 3, 15),
  ('ln-107a', 'ord-107', 'p-lamp', 1, 40)
ON CONFLICT (line_key) DO UPDATE SET order_key = EXCLUDED.order_key,
  product_id = EXCLUDED.product_id, units = EXCLUDED.units, unit_amount = EXCLUDED.unit_amount;

INSERT INTO shop_demo.credit_note (credit_key, original_order_key, issued_at, posting_state, currency_code) VALUES
  ('cn-posted-01', 'ord-100', '2026-02-08 10:00:00+00', 'posted', 'CAD'),
  ('cn-draft-02', 'ord-102', '2026-02-08 11:00:00+00', 'draft', 'CAD')
ON CONFLICT (credit_key) DO UPDATE SET original_order_key = EXCLUDED.original_order_key,
  issued_at = EXCLUDED.issued_at, posting_state = EXCLUDED.posting_state,
  currency_code = EXCLUDED.currency_code;

INSERT INTO shop_demo.credit_note_line (credit_line_key, credit_key, product_id, units_credited, unit_amount) VALUES
  ('cl-001', 'cn-posted-01', 'p-lamp', 1, 40),
  ('cl-002', 'cn-draft-02', 'p-chair', 1, 120)
ON CONFLICT (credit_line_key) DO UPDATE SET credit_key = EXCLUDED.credit_key,
  product_id = EXCLUDED.product_id, units_credited = EXCLUDED.units_credited,
  unit_amount = EXCLUDED.unit_amount;
