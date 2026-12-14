# Step 16 build notes

Destructive tools require a signed, single-use confirmation. The Worker separates read and write rate limits, caps request bodies, and records audit outcomes without tool arguments. The test suite exercises both the form and two-call confirmation paths.

The 19-test Worker suite passed. A separate signed-token check accepted the configured OAuth audience and rejected another audience. Deployment and client verification are pending.
