-- Disable operational product writes and restore the original mapping label view.
-- This intentionally retains catalog rows, audit history, the writer role, and schema objects.
BEGIN;

DROP VIEW IF EXISTS retail_data.product_labels_v1_2_1_dev;
ALTER VIEW retail_data.product_labels_v1_2_1_mapping_dev
  RENAME TO product_labels_v1_2_1_dev;

REVOKE INSERT (stock_code, display_name), UPDATE (stock_code, display_name, revision),
       SELECT ON retail_data.operational_products FROM querypilot_retail_writer;
REVOKE EXECUTE ON FUNCTION retail_data.guard_operational_products()
  FROM querypilot_retail_writer;
REVOKE INSERT (dataset_id, mapping_version, actor_id, actor_username, action,
               target_type, target_id, old_values, new_values), SELECT
  ON retail_audit.form_events FROM querypilot_retail_writer;

COMMIT;
