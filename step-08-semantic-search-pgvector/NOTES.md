# Step 08 policy and product search

The Worker stores policy passages and product-description embeddings in tenant-scoped pgvector tables. A policy search returns up to three document and line citations. Results below similarity `0.55` are omitted, and the tool abstains when no result qualifies. The same `bge-m3` model embeds documents and search questions. The local fixture embedder is deterministic and stays on loopback. [Workers AI model reference](https://developers.cloudflare.com/workers-ai/models/bge-m3/)

`npm run embed -- shared` or `npm run embed -- enterprise` indexes fictional policy and product descriptions for the company named in the supplied OAuth token. The selected fixture file never sets the company. The catalog loader expects that company’s demo products, including the new cold-storage carrier, to be seeded first.

`npm run eval:retrieval` passed with the deterministic embedder at `0.55`, with 10 of 10 expected citations in the top three and two correct abstentions out of two. The evaluation ran the actual pgvector queries, verified that a shared-company query could not read the enterprise-company passages, and is wired into GitHub Actions. Type checking and all 10 Worker tests passed. Real-model calibration, deployment, and manual client testing are pending.

## Reflection

I learned that semantic search can find the right policy even when the question uses different words and It also knew when the policies didn’t have an answer
