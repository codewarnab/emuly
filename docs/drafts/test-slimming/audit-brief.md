# Test audit brief (read-only)
Repo C:\Users\ASUS\code\phonelink (Next.js app, node --test, TS). DO NOT edit any repo file. Analysis only.
For each assigned test file, read it AND the production module it tests. Classify every test():
- KEEP: protects public contract, domain invariant, security/auth, wire format, schema/migration, real regression.
- DELETE: reason one of: duplicate (name the covering test), tests a mock (mock mirror / mock call-shape), private detail (exact source/string grep, internal helper already covered via public API), trivial/tautology (expected derived from same code, flag restatement, assertion-free), name mismatch.
- MERGE: several tests that should be one table-driven test (give target).
- REWRITE: valuable intent but coupled to implementation; say how.
Also list test-only seams: exports / params / flags in production code used only by tests (grep for other callers to prove it).
Prefer high-confidence calls. Do not delete security, auth, crypto, migration tests unless truly duplicate.
Output: write a markdown file to the notes folder path given, with: per file a table (test name | verdict | reason), then a seams list, then totals (tests audited, keep, delete, merge->n, rewrite). Keep it compact. Final reply: just the totals and the top 5 findings.
