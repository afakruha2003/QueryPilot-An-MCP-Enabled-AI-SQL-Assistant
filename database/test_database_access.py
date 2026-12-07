"""Read-only smoke checks for a disposable database after schema, grants, and import."""

import os
import sys

import psycopg


def main() -> int:
    database_url = os.environ.get("MCP_DATABASE_URL")
    browse_url = os.environ.get("RETAIL_READ_DATABASE_URL")
    owner_url = os.environ.get("RETAIL_IMPORT_DATABASE_URL")
    if not database_url or not browse_url or not owner_url:
        print(
            "Set MCP_DATABASE_URL, RETAIL_READ_DATABASE_URL and RETAIL_IMPORT_DATABASE_URL "
            "for the dedicated local test database.",
            file=sys.stderr,
        )
        return 2

    stage = "owner schema checks"
    try:
        expected_tables = {"customers", "countries", "products", "invoices", "invoice_lines"}
        with psycopg.connect(owner_url, connect_timeout=5) as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT table_name FROM information_schema.tables
                    WHERE table_schema = 'retail_data' AND table_type = 'BASE TABLE'
                    """
                )
                tables = {row[0] for row in cursor.fetchall()}
                expected_tables = {"customers", "countries", "products", "invoices", "invoice_lines"}
                if not expected_tables.issubset(tables):
                    raise AssertionError("Retail schema is missing a required table.")

                cursor.execute(
                    """
                    SELECT relation.relname, constraint_row.contype
                    FROM pg_catalog.pg_constraint AS constraint_row
                    JOIN pg_catalog.pg_class AS relation ON relation.oid = constraint_row.conrelid
                    JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
                    WHERE namespace.nspname = 'retail_data'
                    """
                )
                constraint_types = {}
                for table_name, constraint_type in cursor.fetchall():
                    constraint_types.setdefault(table_name, []).append(constraint_type)
                for table_name in expected_tables:
                    if "p" not in constraint_types.get(table_name, []):
                        raise AssertionError(f"Table {table_name} is missing its primary key.")
                if constraint_types.get("invoice_lines", []).count("f") != 2:
                    raise AssertionError("Invoice lines must have enforced invoice and product foreign keys.")
                if constraint_types.get("invoices", []).count("f") != 2:
                    raise AssertionError("Invoices must have enforced optional customer and country foreign keys.")

                cursor.execute("SELECT count(*) FROM retail_data.browse_v1")
                browse_count = cursor.fetchone()[0]
                cursor.execute("SELECT count(*) FROM retail_data.invoice_lines")
                if browse_count != cursor.fetchone()[0]:
                    raise AssertionError("Browse view does not preserve all source line rows.")
                cursor.execute(
                    """
                    SELECT count(*) FROM retail_data.invoice_lines AS line
                    LEFT JOIN retail_data.invoices AS invoice USING (invoice_id)
                    LEFT JOIN retail_data.products AS product USING (product_id)
                    WHERE invoice.invoice_id IS NULL OR product.product_id IS NULL
                    """
                )
                if cursor.fetchone()[0] != 0:
                    raise AssertionError("Retail line contains an orphaned invoice or product reference.")
                cursor.execute("SELECT count(*) FROM retail_data.invoices WHERE invoice_no = 'FIXTURE-INV-001'")
                if cursor.fetchone()[0] != 0:
                    raise AssertionError("Synthetic fixture rows must not be mixed into the actual dataset import.")

        stage = "MCP role and projection checks"
        with psycopg.connect(database_url, connect_timeout=5) as connection:
            with connection.cursor() as cursor:
                stage = "MCP database role attributes"
                cursor.execute(
                    """
                    SELECT role.rolsuper, role.rolcreaterole, role.rolcreatedb, role.rolbypassrls,
                           pg_catalog.has_database_privilege(current_user, current_database(), 'CREATE')
                    FROM pg_catalog.pg_roles AS role WHERE role.rolname = current_user
                    """
                )
                role = cursor.fetchone()
                if role is None or any(role):
                    raise AssertionError("MCP login has elevated database privileges.")
                stage = "MCP view privileges"
                cursor.execute(
                    """
                    SELECT pg_catalog.has_table_privilege(current_user, 'retail_data.mcp_invoice_lines_v1', 'SELECT'),
                           pg_catalog.has_table_privilege(current_user, 'retail_data.mcp_invoice_lines_v1', 'INSERT'),
                           pg_catalog.has_table_privilege(current_user, 'retail_data.mcp_invoice_lines_v1', 'UPDATE'),
                           pg_catalog.has_table_privilege(current_user, 'retail_data.mcp_invoice_lines_v1', 'DELETE'),
                           pg_catalog.has_table_privilege(current_user, 'retail_data.mcp_invoice_lines_v1', 'TRUNCATE'),
                           pg_catalog.has_table_privilege(current_user, 'retail_data.analytics_v1_1_0_dev', 'SELECT'),
                           pg_catalog.has_table_privilege(current_user, 'retail_data.analytics_v1_1_0_dev', 'INSERT,UPDATE,DELETE,TRUNCATE'),
                           pg_catalog.has_table_privilege(current_user, 'retail_data.browse_v1', 'SELECT'),
                           pg_catalog.has_table_privilege(current_user, 'retail_data.invoice_lines', 'SELECT')
                    """
                )
                privileges = cursor.fetchone()
                if privileges != (True, False, False, False, False, True, False, True, False):
                    raise AssertionError(f"MCP login privilege scope is unexpected: {privileges!r}.")

                stage = "MCP projection columns"
                cursor.execute(
                    """
                    SELECT column_name FROM information_schema.columns
                    WHERE table_schema = 'retail_data' AND table_name = 'mcp_invoice_lines_v1'
                    ORDER BY ordinal_position
                    """
                )
                columns = {row[0] for row in cursor.fetchall()}
                if "line_id" not in columns or "invoice_no" not in columns or "stock_code" not in columns:
                    raise AssertionError("MCP projection is missing required columns.")
                if "customer_id" in columns:
                    raise AssertionError("Customer identifiers must not appear in the MCP projection.")

                stage = "MCP audit table presence"
                cursor.execute(
                    """SELECT EXISTS (
                         SELECT 1 FROM pg_catalog.pg_class AS relation
                         JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
                         WHERE namespace.nspname = 'retail_audit' AND relation.relname = 'form_events'
                       )"""
                )
                if cursor.fetchone()[0] is not True:
                    raise AssertionError("Retail form audit table is not installed.")

                stage = "MCP read-only transaction write denial"
                connection.commit()
                cursor.execute("BEGIN READ ONLY")
                cursor.execute("SELECT count(*) FROM retail_data.mcp_invoice_lines_v1")
                try:
                    cursor.execute("INSERT INTO retail_data.customers (customer_id) VALUES (999999999)")
                except psycopg.Error:
                    connection.rollback()
                else:
                    connection.rollback()
                    raise AssertionError("Read-only transaction unexpectedly permitted a write.")

        stage = "Backend browse and analytics role checks"
        with psycopg.connect(browse_url, connect_timeout=5) as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """SELECT current_user,
                              role.rolsuper, role.rolcreaterole, role.rolcreatedb, role.rolbypassrls, role.rolinherit,
                              pg_catalog.pg_has_role(current_user, 'querypilot_browse_readonly', 'MEMBER'),
                              pg_catalog.has_table_privilege(current_user, 'retail_data.browse_v1', 'SELECT'),
                              pg_catalog.has_table_privilege(current_user, 'retail_data.analytics_v1_1_0_dev', 'SELECT'),
                              pg_catalog.has_table_privilege(current_user, 'retail_data.analytics_v1_1_0_dev', 'INSERT,UPDATE,DELETE,TRUNCATE'),
                              pg_catalog.has_table_privilege(current_user, 'retail_data.browse_v1', 'INSERT,UPDATE,DELETE,TRUNCATE'),
                              pg_catalog.has_table_privilege(current_user, 'retail_data.invoice_lines', 'SELECT'),
                              pg_catalog.has_database_privilege(current_user, current_database(), 'CREATE')
                       FROM pg_catalog.pg_roles AS role WHERE role.rolname=current_user"""
                )
                values = cursor.fetchone()
                if values is None:
                    raise AssertionError("Backend browse login does not exist.")
                (role_name, superuser, can_create_role, can_create_database, bypass_rls, inherits, is_member,
                 can_select_view, can_select_analytics, can_write_analytics, can_write_view, can_read_source, can_create) = values
                if (role_name != "querypilot_browse_login" or any((superuser, can_create_role, can_create_database,
                        bypass_rls, can_write_analytics, can_write_view, can_read_source, can_create)) or not inherits or not is_member or not can_select_view or not can_select_analytics):
                    raise AssertionError("Backend browse login must have SELECT-only access to browse and analytics views with no base-table/CREATE privileges.")
                cursor.execute("SELECT count(*) FROM retail_data.browse_v1")
                if cursor.fetchone()[0] == 0:
                    raise AssertionError("Backend browse login cannot read the approved browse view.")
        print("Database access checks passed for MCP and Backend browse roles.")
        return 0
    except Exception as error:
        if isinstance(error, AssertionError):
            print(f"Database check failed: {error}", file=sys.stderr)
        else:
            print(f"Database check failed during {stage}: {type(error).__name__}.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
