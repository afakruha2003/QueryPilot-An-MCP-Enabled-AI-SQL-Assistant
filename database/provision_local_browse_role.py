"""Provision the local Backend's separate browse-only PostgreSQL login."""

import os

import psycopg
from psycopg import sql


def main():
    owner_url = os.environ.get("RETAIL_IMPORT_DATABASE_URL")
    password = os.environ.get("BROWSE_LOGIN_PASSWORD")
    if not owner_url or not password or len(password) < 24:
        raise SystemExit("Set the local owner URL and a unique browse-login password (24+ characters).")
    with psycopg.connect(owner_url) as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'querypilot_browse_login'")
            exists = cursor.fetchone() is not None
            if exists:
                cursor.execute(
                    "SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls "
                    "FROM pg_catalog.pg_roles WHERE rolname = 'querypilot_browse_login'"
                )
                if any(cursor.fetchone()):
                    raise SystemExit("Existing browse login has unsafe role attributes; inspect it manually.")
                cursor.execute("ALTER ROLE querypilot_browse_login INHERIT")
                cursor.execute(
                    sql.SQL("ALTER ROLE {} PASSWORD {}").format(
                        sql.Identifier("querypilot_browse_login"), sql.Literal(password)
                    )
                )
            else:
                cursor.execute(
                    sql.SQL("CREATE ROLE {} LOGIN IN ROLE querypilot_browse_readonly "
                            "NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD {}").format(
                        sql.Identifier("querypilot_browse_login"), sql.Literal(password)
                    )
                )
            cursor.execute("GRANT querypilot_browse_readonly TO querypilot_browse_login")
            cursor.execute(
                "SELECT pg_catalog.has_table_privilege('querypilot_browse_login', "
                "'retail_data.browse_v1', 'SELECT') AS can_select, "
                "pg_catalog.has_table_privilege('querypilot_browse_login', "
                "'retail_data.browse_v1', 'INSERT,UPDATE,DELETE,TRUNCATE') AS can_write, "
                "pg_catalog.has_table_privilege('querypilot_browse_login', "
                "'retail_data.invoice_lines', 'SELECT') AS can_read_base"
            )
            readable, writable, base_readable = cursor.fetchone()
            if not readable or writable or base_readable:
                raise SystemExit("Browse login does not have the required view-only grants.")
    print("Separate backend browse login provisioned and verified.")


if __name__ == "__main__":
    main()
