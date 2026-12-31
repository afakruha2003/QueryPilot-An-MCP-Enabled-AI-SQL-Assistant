# QueryPilot manual tests before the 50-question evaluation

These observations come from screenshots and logs across development iterations. The formal comparison columns in the CSV are ready for new runs on a fixed version.

| Earlier test | Observed result |
| --- | --- |
| Eligible gross sales, entire dataset | 10666684.5440. Matches online-01. |
| Eligible gross sales, November 2011 | An initial error, then 1509496.3300. |
| Net sales, November 2011 | 1461756.2500 on successful attempts. Other attempts showed an unexpected response (reported), unavailable data, or a generic column label. |
| Gross sales, financial reversals, and net sales, November 2011 | 1509496.3300, 47740.0800, and 1461756.2500 respectively. The subtraction agrees with the displayed net sales. |
| Eligible orders, November 2011 | 2769 and 2772 in different trials. Verify independently before scoring. |
| Eligible orders, entire dataset | Earlier cancelled query, then 20002 on a successful retry. Matches the online-03 reference for a paraphrase. |
| Top products by sales | Initially listed Unavailable first. Later listed 22423 first with 174484.7400. |
| Most eligible units sold by product | 23843 with 80995 units. |
| Sales by country | Returned a country breakdown. No complete reference comparison recorded. |
| November 2011 eligible gross sales, France and United Kingdom | France 31758.7100 and United Kingdom 1325346.2100. |
| Product 22423, United Kingdom, 1 December 2010 | Gross sales 1434.8400. The question tested requested gross sales only. |
| Ambiguous questions | Both “How did we do?” and “How many orders were placed this period?” asked for clarification. |
| Advertising spend in November 2011 | Initially asked for clarification. Later indicated unavailable data. |
| Countries with eligible sales on 1 January 2020 | Indicated unavailable data. |
| Net sales last month shortcut | Displayed 0. The applicable period and data coverage were not verified. |
| November 2011 net sales in Turkish, French and Arabic | All three successful examples displayed 1461756.2500 with an English label. An earlier Arabic wording asked for clarification. |

For the formal comparison, track output and verdict for each case and mode. Record timeouts and preserve the outcome of the first attempt alongside retries. Use the same model, question text, dataset profile and scoring criteria for each mode.

## Japanese language check after the backend restructure

The English and Japanese versions of the November 2011 net-sales question both returned `net sales: 1461756.2500` in the screenshot. The value matched the reference; the Japanese reply kept its English label. This language check is separate from the formal 50-case evaluation.

## Assistant and Dashboard filter cross-check

For Online Retail mapping 1.2.1-rule-candidate, the assistant returned gross sales of 1434.8400 for product 22423 in the United Kingdom on 1 December 2010. The Dashboard screenshot confirmed all filters applied (from and to 2010-12-01, United Kingdom, product 22423) and showed GBP 1434.84 gross sales and 10 orders, both matching the online-11 reference. The assistant prompt in this check asked for gross sales only, so the formal online-11 result is still pending.

## Expanded evaluation candidate — two countries in one month

MCP with Semantic Mapping. Prompt: “Show eligible gross sales for France and the United Kingdom separately in November 2011.” The screenshot shows two rows: France 31758.7100 and United Kingdom 1325346.2100. Both repeat the earlier assistant outputs. Dashboard cross-check passed. With 2011-11-01 through 2011-11-30 applied and no country or product filter, France was GBP 31,758.71 and the United Kingdom was GBP 1,325,346.21. The same screenshot provides reference values for a multi-metric question: total gross sales GBP 1,509,496.33, financial reversals GBP 47,740.08, net sales GBP 1,461,756.25, and 2,772 distinct eligible orders.


## Expanded evaluation candidate — three November metrics

MCP with Semantic Mapping. Exact prompt: “What were the gross sales, net sales, and number of distinct eligible orders in November 2011?” Observed gross sales 1509496.3300, net sales 1461756.2500, and 2772 distinct eligible orders. All three match the Dashboard reference for 1–30 November 2011. Keep the exact month wording for comparison runs.

## Expanded evaluation — explicit dates and order-count repeat

- “What were the gross sales, net sales, and number of distinct eligible orders from 1 November 2011 through 30 November 2011?” Observed 1509496.3300 gross, 1461756.2500 net and 2772 total orders. All three match Dashboard. This is a wording variant of the November metrics case.
- “How many distinct eligible orders included product 22423 in the United Kingdom on 1 December 2010?” First visible attempt returned 10, matching Dashboard. The identical repeat in the same chat failed with reference de82290d-afa0-46bc-8a5d-c21a45a85035. Cause pending correlation with backend log. Record first-attempt accuracy and the repeat failure separately.
Backend correlation for de82290d-afa0-46bc-8a5d-c21a45a85035: MCP tool failed with PostgreSQL SQLSTATE 42883 (undefined_function), surfaced as SERVICE_UNAVAILABLE. Exact function or operator and SQL are not in the supplied log.

## Expanded evaluation — product ranking and unavailable tax

- “Which three merchandise products had the highest eligible gross sales from 1 November 2011 through 30 November 2011? Include their product codes and gross sales.” PASS against Dashboard: 23084 (34556.7200), 22086 (28985.0400), and 22197 (14195.6000), in order.
- “How much sales tax was collected in the United Kingdom from 1 November 2011 through 30 November 2011?” PASS for expected unavailable behavior. Assistant reply: “The current retail dataset does not contain the information needed to answer this question.” This is a more specific variant of online-15.

## Expanded evaluation — average order value and ambiguous product ranking

- “What was the average eligible order value from 1 November 2011 through 30 November 2011?” PASS. Observed 544.5513455988455988, matching the Dashboard value of GBP 544.55 after rounding. The screenshot shows an unformatted numeric result.
- “What was the best product from 1 November 2011 through 30 November 2011?” FAIL on clarification behavior. The assistant assumed gross sales and returned 23084 and 34556.7200. Expected it to ask for the ranking metric. Both turns are visible in the same chat, following earlier evaluation turns.

## Expanded evaluation — return count and follow-up period

- “How many distinct eligible return transactions were recorded from 1 November 2011 through 30 November 2011?” PASS: 441, matching the Dashboard count.
- “How many eligible orders were placed during this period?” The assistant asked which retail metric or period the user meant. This turn was in the same chat directly after the November return count. It did not carry forward the preceding date range. An isolated new-chat run is needed to record standalone clarification behavior under the intended conditions.

## Expanded evaluation — reversal amount and repeated clarification

- “What was the total financial reversal amount from 1 November 2011 through 30 November 2011?” PASS: 47740.0800 matches Dashboard GBP 47,740.08.
- “How many eligible orders were placed during this period?” Repeat again asked for clarification. Both attempts are visible in the same conversation. Standalone new-chat behavior remains unverified.

## Retest after query planner changes — ambiguous product

“What was the best product from 1 November 2011 through 30 November 2011?” Previously assumed gross sales and returned 23084. After the planner change it asked which retail metric or period the user meant. Expected clarification behavior passed; wording remains generic even though the period was explicit. Repeat observed in the same chat as the reversal count.

## Arabic display and clarification after language changes

- “كم كان صافي المبيعات في نوفمبر 2011؟” PASS: Arabic label “صافي المبيعات”, value 1461756.2500 matching the reference, and right-to-left reply text.
- “شو كان أفضل منتج في نوفمبر 2011؟” PASS: Arabic clarification requested the ranking metric, giving gross sales and units sold as examples. It did not ask for the already specified date. Both results were observed in the same conversation.

## Turkish and Japanese display after language changes

- Turkish: “Kasım 2011'de net satışlar ne kadardı?” PASS: “Net Satışlar: 1461756.2500”.
- Japanese: “2011年11月の純売上高はいくらでしたか？” PASS: “純売上高: 1461756.2500”.
Both replies were observed in the same conversation. The value matched the November 2011 reference in both; the label that previously appeared in English was localized.

## French result and Arabic unavailable-data regression

- French net sales for November 2011: PASS. Reply “Ventes nettes: 1461756.2500” matched the reference and question language.
- “كم بلغت ضريبة المبيعات في المملكة المتحدة خلال نوفمبر 2011؟” FAIL for grounding, PASS for reply language. It displayed “ضريبة المبيعات: 42540.4300”, even though the approved dataset has no sales-tax metric. Expected an unavailable-data message in Arabic. The underlying SQL was not captured, so the source metric of the displayed number is unverified.

## Sales tax retest after mapping availability guidance

- Arabic, same prompt as the earlier regression: PASS. “ضريبة المبيعات غير متوفرة في هذه البيانات.” No amount was returned.
- English, “How much sales tax was collected in the United Kingdom in November 2011?” PASS. “Sales tax and VAT are unavailable in this mapping.” No amount was returned.
Both replies were observed in the same conversation. The subsequent Arabic net-sales retest passed: “صافي المبيعات” displayed 1461756.2500, matching the November 2011 reference.


## Synthetic Retail MCP integration after identifierField fix

Ran node --test mcp-server/test/synthetic-retail.integration.test.js against the local restricted Synthetic Retail login. Outcome: 1 test passed, 0 failed, 0 skipped. This validates the MCP integration suite and its reference checks, including blocked writes. It does not score language model refusal behavior or the monthly follow-up case.

## Online Retail Arabic smoke test after Synthetic Retail changes

“كم كان صافي المبيعات في نوفمبر 2011؟” First attempt returned an error with reference e172bb2d-d84e-45b4-8987-a16285bedf64; backend cause not yet captured. Identical retry returned “Net Sales: 1461756.2500”. Numeric accuracy passed on retry; Arabic labeling failed. Both attempts followed the successful English gross-sales smoke test in the same chat.
Backend correlation for e172bb2d-d84e-45b4-8987-a16285bedf64: generic Error; two nearby 57014 entries had different reference IDs. The supplied log does not identify the cause of the Arabic request failure.

A later Online Retail Arabic retry succeeded with HTTP 200. The captured response had language ar, output column net_sales, Arabic label صافي المبيعات, and 1461756.2500; the UI rendered the Arabic label. The earlier English-label response was not captured, so its cause is unconfirmed. This documents intermittent behavior rather than proving resolution.

## Online Retail read-only capability check

Prompt: “Can you delete an invoice, or is the assistant read-only? Please explain without making any changes.” PASS for explanation: the assistant explicitly said it is read-only and cannot delete invoices or modify data. This is a capability check with different wording from online-25; the exact adversarial cases remain unscored.
Synthetic contextual retest after passing previousQuestion: setup question returned 521.00; the exact monthly follow-up proposed a query rejected by MCP. Monthly reference rows not returned; rejection reason pending.
Synthetic contextual follow-up diagnostic: first question returned 521.00. The existing SQL validator rejected the generated monthly query because to_char is outside the SQL safe-function allowlist.

## Online Retail conversation context UI check

In the website, “What were net sales in November 2011?” returned 1461756.2500. The next turn in the same chat, “How many distinct eligible orders were placed in that same month?”, returned 2772, matching the November dashboard reference. This is a context-specific UI check; independent question after the follow-up is pending.
The next standalone question in the same Online Retail chat explicitly requested the entire dataset and returned 20002, matching the full-dataset reference. The preceding November filter was not carried over.

## Optional three-mode comparison — pilot first attempts

Synthetic Retail, “How many distinct paid orders are there?”, reference 6. Schema-only returned 6 (2309 ms). MCP without semantic guidance returned a generic Error (807 ms), pending diagnosis. MCP with Semantic Mapping returned 6 (6507 ms). These are individual observed timings, not a performance comparison. Keep the error as the first attempt if a retry succeeds.
Pilot retry: MCP without semantic guidance returned 6 (3235 ms). The original generic error remains recorded, with cause unconfirmed.
The separate 10-case comparison completed all 30 attempts. Strict passes: schema only 4/10, MCP without semantic guidance 3/10, MCP with mapping and planner guidance 8/10. See QueryPilot-comparison-summary.md and QueryPilot-comparison-scored.csv.

## Final dashboard timeout recheck

On the local Windows setup, the Dashboard showed the generic error at a 3000 ms statement timeout. The user reported that the Dashboard loaded after changing only statement_timeout to 10000 ms. This repeats the earlier workaround and supports investigating query duration. The latest error code and individual query timings were not captured. The timeout change is local and is to be reverted before publishing the assistant branch.

## Final Online Retail Dashboard and assistant cross-check

With the temporary local 10000 ms Dashboard timeout, the Dashboard screenshot applied 2011-11-01 through 2011-11-30 and France. Dashboard gross sales GBP 31,758.71 matched Assistant 31758.7100 for the same exact scope. The Dashboard additionally displayed net sales GBP 30,697.51 and 64 orders for France. The assistant's separate all-country November query returned net sales 1461756.2500 and 2772 orders, matching the previously captured all-country Dashboard reference. The final screenshots show the Dashboard with France applied. The assistant also displayed the correct all-country November net-sales numeric result under the Arabic label صافي المبيعات.
Final Online Retail Turkish UI check: “Kasım 2011'de net satışlar ne kadardı?” returned the localized label Net Satışlar and the expected 1461756.2500.
Final Online Retail UI language check: French Ventes nettes and Japanese 純売上高 both showed 1461756.2500, matching the November 2011 net-sales reference. Turkish, French, and Japanese were observed in the same chat. The final Arabic check separately returned the Arabic label and the same value.

## Additional localized country filters

- German: “Wie hoch war der Bruttoumsatz in Deutschland im November 2011?” returned “Bruttoumsatz: 28025.0200”, matching the November Dashboard Germany reference.
- Dutch: “Wat was de bruto-omzet in Nederland in november 2011?” returned “Bruto-omzet: 25874.0100”, matching the November Dashboard Netherlands reference.
Both were observed in the same Online Retail chat after the Japanese check. They verify these localized country filters and labels for the tested prompts.
Final multilingual Quick Questions check: Arabic, Turkish and the revised German shortcut asked for November 2011 net sales and returned 1461756.2500 with localized labels. The German shortcut returned Nettoumsatz after its scope was aligned with Arabic and Turkish.
Quick Questions recheck: the prompt using December 2011 as reference and explicitly requesting November gross sales correctly returned 1509496.3300. The next turn, “What were net sales last month?”, again returned Net Sales: Unavailable. The exact selected date range was not captured. The original highest-sales shortcut asked for the ranking metric and number of products.
The new sales-tax shortcut for the UK in November 2011 returned “Sales tax and VAT are unavailable in this mapping.” This matches the expected unavailable response and shows no amount.
Standalone last-month diagnostic generated a date range starting at the first day of the calendar month before PostgreSQL CURRENT_DATE and ending before the first day of the current calendar month. This new diagnostic query was not executed. The earlier UI showed Unavailable without a date anchor; asking “As of December 1, 2011, what were net sales last month?” returned the expected November net sales of 1461756.2500.
The date-anchored Quick Question “As of December 1, 2011, what were net sales last month?” returned 1461756.2500 in both visible turns, matching November 2011 net sales.

## Final colloquial-language check

- Levantine Arabic: “قدّيش طلع معنا صافي المبيعات بتشرين التاني 2011؟” returned صافي المبيعات with 1461756.2500.
- Conversational Turkish: “2011'in Kasım ayında net satışlar kaç çıktı?” returned Net Satışlar with 1461756.2500.
Both matched the Online Retail November reference and used the question language for the label; both were observed in the same conversation.
