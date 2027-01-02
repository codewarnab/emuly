# Simplicity and design

Find the smallest diff that preserves the issue's requirements and safeguards.
Then check that the next person can read and change the result safely.

- Identify unrelated edits, duplicated rules, unused exports and abstractions
  with no clear caller. Look for an existing helper that already fits.
- Check for unnecessary network trips, repeated work or extra dependencies.
- For each proposed removal, explain what still covers the behavior and which
  tests should stay. Preserve compatibility, security checks and useful evidence.
- Read `docs/design-principles.md` and any design guidance in the issue. Check
  the principles that affect this diff. Name the principle in each finding and
  give the concrete problem it causes, such as a rule that now has two owners,
  a hidden failure or logic that an installed CLI or runner will keep.
- Guidance is not a requirement. Accept another design when the PR explains it.
  Do not ask for abstractions, versions or patterns that have no current need.
- Skip style preferences that have no practical impact.

Review the original issue and final diff independently. Work read-only.
Report supported findings in severity order with a file and line, impact and
a reproducer where possible. If none, say what you checked. List any limits.
