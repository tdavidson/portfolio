# Model layout

One workbook per company per quarter, in Excel, Google Sheets or the fund's own template. Inputs in one place, every result a live formula, no hard-coded outputs, no circular references. Inputs in blue text, formulas in black, links to other sheets in green.

| Sheet | Holds |
| --- | --- |
| Summary | The fund's proposed value, per share and in total; the range; last quarter's mark and the change; method weights; the as-of date |
| Inputs | Every input with its source and as-of date in the next two columns: financials, cash and debt, forecast, last round, fund position |
| Comps | One row per comparable: name, ticker, reason chosen, market cap, debt, cash, enterprise value, revenue (trailing and NTM), growth, gross margin, EBITDA, multiples; median and quartiles; data source and pricing date at the top |
| Calibration | The back-solve at the round date: equity value that reproduces the round price, implied enterprise value, implied multiple, comps median at that date, the resulting premium or discount; the same premium or discount applied at the quarter end |
| Market | Selected multiple and why, times the company's metric, gives enterprise value |
| DCF | Year-by-year forecast, free cash flow, discount rate, terminal value both ways, enterprise value; a line showing terminal value as a share of the total |
| Reconciliation | Each method's enterprise value, weights, weighted enterprise value, equity bridge to equity value |
| Cap table | Every class: shares, issue price, preference multiple, seniority, participation and cap, conversion ratio; options, warrants, SAFEs and notes with their terms |
| Waterfall | The allocation of equity value to each class, by the method used (current value or each scenario); the fund's value per share and in total |
| Sensitivity | Two-way tables on the two inputs that matter most, showing the fund's total value |

Before handing it over: change one input on Inputs and check that Summary moves; check that the waterfall's class values add up to the equity value; check that the calibration reproduces the round price.
