# Step 07 notes

## Test results

I ran `npm.cmd test` and `npm.cmd run db:test-tenancy`. Both passed. Each tier returned its own 48 orders and blocked a write under the other company's ID. The ChatGPT reconnect test is pending.

## Reflection

I learned how the databases keep company data separate, each company could see its own 48 orders, and the database blocked a write to the other company
Nothing was hard for me in this test, both checks passed when i ran them.
I want to try reconnecting in chatgpt as a different company and see how that changes which orders I can access!!
