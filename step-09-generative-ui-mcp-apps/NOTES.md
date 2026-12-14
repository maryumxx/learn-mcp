# Step 09 Stockroom widgets

- `list_orders` opens a table with a next-page button. `get_sales_summary` opens a revenue chart. `open_order_form` opens a form that calls `create_order` after the user clicks Save order. The server still validates the inputs and tenant permissions, and returns regular text and structured data.
- The three views share one bundled React and MCP Apps runtime. Each served resource is self-contained. The views receive results and call tools through the standard MCP Apps bridge and use the host theme when available.
- Type checking and all 11 Worker tests passed, including tool metadata and retrieval of the three widget resources. Host rendering, theme changes, and button behavior in ChatGPT and Claude remain to be tested manually. Public deployment is deferred.

## Reflection

I learned how MCP tools can show an order table, a sales chart or an order form in chat
nothing was hard for me in this test. all 11 tests passed when I ran them
I want to try the next page button and submit an order through the form in chatgpt
