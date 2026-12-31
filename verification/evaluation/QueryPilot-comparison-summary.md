# QueryPilot three-mode comparison

Ten Synthetic Retail cases, one recorded attempt per mode and case (30 total). The same Gemini model and question wording were used across three modes. Schema only provided names and columns from approved views and used direct read-only execution with the same SQL validator. MCP without Semantic Mapping provided names and columns from MCP discovery. MCP with Semantic Mapping also supplied business metric definitions and planner guidance. The previous pilot runs and retries were excluded.

| Mode | Fully correct | Partial | Mismatch | Execution/response error |
| --- | ---: | ---: | ---: | ---: |
| Schema only | 4/10 | 1 | 4 | 1 |
| MCP without Semantic Mapping | 3/10 | 0 | 4 | 3 |
| MCP with Semantic Mapping and planner guidance | 8/10 | 0 | 1 | 1 |

Scoring uses the supplied reference values or required behavior, ignoring output aliases. Average order value is compared at two decimal places. The schema-only quantity ranking named Ceramic Mug but omitted the required product code and quantity, so it received partial credit in the notes and was excluded from the fully correct count.

With semantic guidance, total gross sales included shipping (521.00), shipping revenue was 16.00, and the posted credit transaction count was 1. The same mode returned 12 eligible paid order lines instead of 11, and the merchandise quantity ranking returned SERVICE_UNAVAILABLE. Both had succeeded in earlier individual tests. The cause of the latter error was not captured in this run.

These observations cover a selected Synthetic Retail subset and one run per configuration. They do not estimate performance on all 50 cases or isolate the contribution of mapping definitions from the accompanying planner guidance. The experiment did not change application code or deployment settings.

## Expansion to 30 distinct cases

The second batch completed 60 attempts over 20 new cases (10 Online Retail and 10 Synthetic Retail). Case IDs and prompt text were checked for overlap with the first batch. Product names containing the expected code and verified equivalent SKU/name identifiers were accepted when the requested amount matched.

| Mode | Passes in first 10 | Passes in additional 20 | Errors in additional 20 | Combined passes out of 30 attempts per mode |
| --- | ---: | ---: | ---: | ---: |
| Schema only | 4 | 7 | 6 | 11 |
| MCP without Semantic Mapping | 3 | 7 | 7 | 10 |
| MCP with Semantic Mapping and planner guidance | 8 | 12 | 7 | 20 |

The second batch included 14 Gemini HTTP 429 responses across modes. Those requests did not produce evaluable model answers. The combined counts are first-attempt outcomes including execution and provider errors, not estimates of model accuracy in isolation. Other failures included PostgreSQL cancellation (57014), HTTP 503, and service-unavailable responses. In the mapped mode, the financial credit total returned 1 instead of the expected 40.00 in this batch, although it had passed an earlier test. A clean repeat for the affected cases is needed before attributing all score differences to semantic guidance.

See QueryPilot-comparison-scored.csv for the first batch and QueryPilot-comparison-20-scored.csv for the additional batch.

### Targeted retry of the 14 HTTP 429 attempts

The original 429 outcomes remain in the scored CSV. Retrying only these attempts with the same model produced seven additional passes: two schema-only, two MCP without mapping, and three MCP with mapping. Across 30 cases per mode, observed passes were 13, 12, and 23, respectively, when substituting the retry outcome only for initial HTTP 429. These counts are reported separately from the first-attempt results. No retry returned HTTP 429. Three retries still produced other errors (one undefined column and two JSON parsing errors). In mapped mode, two retries produced unsupported numeric claims: 40.00 physical items returned and 481.00 profit. The dataset tracks financial credits but not physical restocking, and lacks cost data for profit.

### Targeted retest after the final Synthetic Retail guidance change

All three previously identified cases matched their expected outcomes in a separate rerun of the mapped assistant: financial credit total 40.00, physical restocking unavailable, and profit unavailable. These were targeted checks after a code change, so the earlier comparison totals are retained.
