"""Unit tests for workbook normalization; these tests do not connect to PostgreSQL."""

import unittest
from decimal import Decimal

from import_online_retail import customer_id, required_text, unit_price


class ImportNormalizationTests(unittest.TestCase):
    def test_customer_ids_are_optional_positive_integers(self):
        self.assertIsNone(customer_id(None, 2))
        self.assertEqual(customer_id(17850.0, 3), 17850)
        with self.assertRaises(ValueError):
            customer_id("not-a-number", 4)
        with self.assertRaises(ValueError):
            customer_id(0, 5)
        with self.assertRaises(ValueError):
            customer_id(1.5, 6)

    def test_required_text_is_trimmed_and_never_silently_empty(self):
        self.assertEqual(required_text("  invoice-1  ", "InvoiceNo", 2), "invoice-1")
        with self.assertRaises(ValueError):
            required_text("  ", "InvoiceNo", 2)

    def test_prices_preserve_negative_source_values_and_four_decimal_places(self):
        self.assertEqual(unit_price(-2.5, 2), Decimal("-2.5"))
        self.assertEqual(unit_price("1.2345", 3), Decimal("1.2345"))
        with self.assertRaises(ValueError):
            unit_price("1.23456", 4)
        with self.assertRaises(ValueError):
            unit_price("NaN", 5)


if __name__ == "__main__":
    unittest.main()
