"""Import the supplied Online Retail workbook into an empty QueryPilot retail schema."""

from __future__ import annotations

import argparse
import os
import sys
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path

import openpyxl
import psycopg


EXPECTED_HEADERS = (
    "InvoiceNo",
    "StockCode",
    "Description",
    "Quantity",
    "InvoiceDate",
    "UnitPrice",
    "CustomerID",
    "Country",
)


def required_text(value: object, column: str, row_number: int) -> str:
    if value is None:
        raise ValueError(f"Source row {row_number} has an empty {column}.")
    result = str(value).strip()
    if not result:
        raise ValueError(f"Source row {row_number} has an empty {column}.")
    return result


def customer_id(value: object, row_number: int) -> int | None:
    if value is None:
        return None
    try:
        numeric = Decimal(str(value))
    except InvalidOperation as exc:
        raise ValueError(f"Source row {row_number} has an invalid CustomerID.") from exc
    if numeric != numeric.to_integral_value() or numeric <= 0:
        raise ValueError(f"Source row {row_number} has a non-positive or non-integer CustomerID.")
    return int(numeric)


def unit_price(value: object, row_number: int) -> Decimal:
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, TypeError) as exc:
        raise ValueError(f"Source row {row_number} has an invalid UnitPrice.") from exc
    if not amount.is_finite() or amount.as_tuple().exponent < -4:
        raise ValueError(f"Source row {row_number} has a UnitPrice outside numeric(12,4).")
    return amount


def import_workbook(workbook_path: Path, database_url: str) -> int:
    if not workbook_path.is_file():
        raise FileNotFoundError(f"Workbook not found: {workbook_path}")

    workbook = openpyxl.load_workbook(workbook_path, read_only=True, data_only=True)
    try:
        sheet = workbook.active
        header = tuple(sheet.iter_rows(min_row=1, max_row=1, values_only=True))[0]
        if header != EXPECTED_HEADERS:
            raise ValueError("Workbook columns do not match the expected Online Retail source format.")

        with psycopg.connect(database_url, connect_timeout=5) as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT (SELECT count(*) FROM retail_data.customers)
                         + (SELECT count(*) FROM retail_data.countries)
                         + (SELECT count(*) FROM retail_data.products)
                         + (SELECT count(*) FROM retail_data.invoices)
                         + (SELECT count(*) FROM retail_data.invoice_lines)
                    """
                )
                if cursor.fetchone()[0]:
                    raise RuntimeError(
                        "Target retail_data tables are not empty. Import into a dedicated empty database; "
                        "this importer never truncates or overwrites rows."
                    )

                cursor.execute(
                    """
                    CREATE TEMP TABLE qp_online_retail_stage (
                      source_row_number bigint NOT NULL,
                      invoice_no text NOT NULL,
                      stock_code text NOT NULL,
                      description text,
                      quantity integer NOT NULL,
                      invoice_date timestamp without time zone NOT NULL,
                      unit_price numeric(12,4) NOT NULL,
                      customer_id bigint,
                      country_name text NOT NULL
                    ) ON COMMIT DROP
                    """
                )
                count = 0
                with cursor.copy(
                    "COPY qp_online_retail_stage "
                    "(source_row_number, invoice_no, stock_code, description, quantity, invoice_date, "
                    "unit_price, customer_id, country_name) FROM STDIN"
                ) as copy:
                    for source_row_number, row in enumerate(
                        sheet.iter_rows(min_row=2, values_only=True), start=2
                    ):
                        if row is None or all(value is None for value in row):
                            continue
                        if len(row) != len(EXPECTED_HEADERS):
                            raise ValueError(f"Source row {source_row_number} has an unexpected column count.")
                        invoice_no, stock_code, description, quantity, invoice_date, price, customer, country = row
                        if not isinstance(invoice_date, datetime):
                            raise ValueError(f"Source row {source_row_number} has an invalid InvoiceDate.")
                        if not isinstance(quantity, int) or isinstance(quantity, bool):
                            raise ValueError(f"Source row {source_row_number} has a non-integer Quantity.")
                        copy.write_row(
                            (
                                source_row_number,
                                required_text(invoice_no, "InvoiceNo", source_row_number),
                                required_text(stock_code, "StockCode", source_row_number),
                                str(description).strip() if description is not None and str(description).strip() else None,
                                quantity,
                                invoice_date,
                                unit_price(price, source_row_number),
                                customer_id(customer, source_row_number),
                                required_text(country, "Country", source_row_number),
                            )
                        )
                        count += 1

                cursor.execute(
                    """
                    SELECT invoice_no, invoice_date
                    FROM qp_online_retail_stage
                    GROUP BY invoice_no, invoice_date
                    HAVING count(DISTINCT country_name) > 1
                       OR count(DISTINCT coalesce(customer_id::text, '<NULL>')) > 1
                    LIMIT 1
                    """
                )
                if cursor.fetchone():
                    raise ValueError("Workbook has conflicting invoice-level customer or country values.")

                cursor.execute(
                    "INSERT INTO retail_data.customers (customer_id) "
                    "SELECT DISTINCT customer_id FROM qp_online_retail_stage WHERE customer_id IS NOT NULL "
                    "ON CONFLICT DO NOTHING"
                )
                cursor.execute(
                    "INSERT INTO retail_data.countries (country_name) "
                    "SELECT DISTINCT country_name FROM qp_online_retail_stage ON CONFLICT DO NOTHING"
                )
                cursor.execute(
                    "INSERT INTO retail_data.products (stock_code, description) "
                    "SELECT DISTINCT stock_code, description FROM qp_online_retail_stage ON CONFLICT DO NOTHING"
                )
                cursor.execute(
                    """
                    INSERT INTO retail_data.invoices (invoice_no, invoice_date, customer_id, country_id)
                    SELECT DISTINCT stage.invoice_no, stage.invoice_date, stage.customer_id, country.country_id
                    FROM qp_online_retail_stage AS stage
                    JOIN retail_data.countries AS country USING (country_name)
                    ON CONFLICT (invoice_no, invoice_date) DO NOTHING
                    """
                )
                cursor.execute(
                    """
                    INSERT INTO retail_data.invoice_lines
                      (source_row_number, invoice_id, product_id, quantity, unit_price)
                    SELECT stage.source_row_number, invoice.invoice_id, product.product_id,
                           stage.quantity, stage.unit_price
                    FROM qp_online_retail_stage AS stage
                    JOIN retail_data.invoices AS invoice
                      ON invoice.invoice_no = stage.invoice_no AND invoice.invoice_date = stage.invoice_date
                    JOIN retail_data.products AS product
                      ON product.stock_code = stage.stock_code
                     AND product.description IS NOT DISTINCT FROM stage.description
                    """
                )
                cursor.execute("SELECT count(*) FROM retail_data.invoice_lines")
                imported = cursor.fetchone()[0]
                if imported != count:
                    raise RuntimeError("Imported row count did not match the staged workbook row count.")
        return count
    finally:
        workbook.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path, help="Path to the approved Online Retail workbook")
    args = parser.parse_args()
    database_url = os.environ.get("RETAIL_IMPORT_DATABASE_URL")
    if not database_url:
        print("Set RETAIL_IMPORT_DATABASE_URL in the process environment.", file=sys.stderr)
        return 2
    try:
        imported = import_workbook(args.workbook, database_url)
    except (ValueError, FileNotFoundError, RuntimeError) as error:
        print(f"Import failed: {error}", file=sys.stderr)
        return 1
    except Exception as error:
        print(f"Import failed: database operation {type(error).__name__}.", file=sys.stderr)
        return 1
    print(f"Imported {imported} source rows.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
