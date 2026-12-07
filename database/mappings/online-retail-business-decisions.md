# Online Retail business rules and approval status

**Mapping:** `online-retail-v1.2.1-rule-candidate`  
**Use:** local development and testing only  
**Formal stakeholder approval:** pending  
**SRS baseline:** Version 0.1, first review draft

The development rules below are recorded in the active local mapping. They are not formal stakeholder or release-baseline approval. The SRS Sections 1.4 and 12.3 require technical preparation, business review, and named approval planning before release.

## Source data observations

These facts were measured from the preserved Online Retail source import and do not, by themselves, determine business meaning.

| Observation | Value |
|---|---:|
| Invoice-line rows | 541,909 |
| Negative Quantity rows | 10,624 |
| Rows with InvoiceNo starting with `C` | 9,288; all have negative Quantity |
| Negative Quantity without `C` prefix | 1,336 |
| Negative UnitPrice rows | 2 |
| Zero UnitPrice rows | 2,515 |
| Distinct InvoiceNo values | 25,900 |
| Invoice numbers with multiple timestamps | 43 |
| Missing CustomerID rows | 135,080 |
| Missing product Description rows | 1,454 |
| Distinct countries | 38 |
| Invoice date range | 2010-12-01 08:26 through 2011-12-09 12:50 |
| Product source rows / distinct StockCodes | 5,749 / 4,070 |
| StockCodes with multiple product rows | 1,321 |
| Product rows with NULL Description | 960 |
| Product rows without invoice-line references | 0 |

The source workbook has no explicit currency, discount, or tax columns. `InvoiceDate` is stored without a timezone offset. The importer preserves source values and does not infer or normalize these missing concepts.

## Local development metric rules

The local mapping implements the following rules for this dataset:

- **Eligible paid sale line:** `Quantity > 0`, `UnitPrice > 0`, and `InvoiceNo` does not start with `C`, case-insensitively. Gross line amount is `Quantity × UnitPrice`.
- **Financial reversal assumption:** `InvoiceNo` starts with `C`, `Quantity < 0`, and `UnitPrice > 0`. `Returns` is the positive magnitude `ABS(Quantity × UnitPrice)`. This is a financial reversal proxy, not proof of physical merchandise return or completed cash refund; the source describes `C` as cancellation.
- **Other negative and zero-price rows:** excluded from eligible paid sales and the reversal proxy, while remaining in preserved source data.
- **Net Sales:** `Gross Sales - Returns`. If required source information is unavailable, the metric must remain unavailable rather than defaulting missing information to zero.
- **Orders and returns:** count distinct relational `invoice_id` values, whose source identity is `(InvoiceNo, InvoiceDate)`. Return Transactions are separate from sale orders.
- **Average Order Value:** `Gross Sales / Total Orders`; unavailable when the denominator is zero.
- **Currency and time:** local development displays GBP and applies source `InvoiceDate` without a timezone conversion. The workbook itself does not encode a currency or timezone, so these remain explicit business assumptions awaiting formal review.
- **Product identity and ranking:** `StockCode` is the stable identity. Revenue and paid-unit rankings group by StockCode. `DOT`, `POST`, `M`, and `B` are excluded from merchandise rankings only, not from overall financial metrics.
- **Filters:** inclusive date boundaries use the mapped business date; country uses the source country label; product filtering uses StockCode. These definitions are dataset-specific.

Reference values from the active PostgreSQL analytics projection: 530,104 eligible paid rows; 5,588,376 units; GBP 10,666,684.5440 gross sales; GBP 896,812.4900 reversals; GBP 9,769,872.0540 net sales; 20,002 sale invoices; 3,837 reversal invoices; GBP 533.28 average order value. These are test references, not application constants.

Regression filter example: inclusive date `2010-12-01` through `2010-12-31`, country `United Kingdom`, and StockCode `22423` returned 174 rows and GBP 26,104.7600 gross sales in the recorded MCP check. A nonmatching country returned zero rows. The repository's v1.2.1 PostgreSQL tests hold the revenue ranking reference values; the leading paid-quantity ranking is StockCode `23843` with 80,995 units.

The recorded top ten paid-unit ranking is retained as a reference for local verification:

| Rank | StockCode | Paid units |
|---:|---|---:|
| 1 | 23843 | 80,995 |
| 2 | 23166 | 78,033 |
| 3 | 22197 | 56,921 |
| 4 | 84077 | 55,047 |
| 5 | 85099B | 48,474 |
| 6 | 85123A | 37,660 |
| 7 | 84879 | 36,461 |
| 8 | 21212 | 36,419 |
| 9 | 23084 | 30,788 |
| 10 | 22492 | 26,633 |

## Product labels and operational forms

The mapping contains one label per 4,070 StockCodes; seven labels were reviewed and the remaining labels are candidates. Mapping labels fall back to StockCode when no reliable source description exists. Historical product descriptions are never rewritten.

The local development database now has a separate sparse `retail_data.operational_products` table. It stores `stock_code` and a current `display_name`; its generated form key equals StockCode and its revision is system-managed. The label view gives explicit operational names precedence over mapping labels. New catalog-only products are unclassified and excluded from sales rankings. Creating one does not create an invoice or financial activity. The separate writer role can write only the operational catalog and form audit; historical tables remain protected. See [database setup](../README.md) for configuration and rollback instructions.

## Open release decisions

The named business approver and release-baseline approval remain pending. Formal review must confirm the financial-reversal interpretation, currency, timestamp semantics, operational product-name behavior, ranking classifications, and the supported retail form fields. No source transaction, customer, country, invoice, or historical product-description field is editable through Admin Forms.
