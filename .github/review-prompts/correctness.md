# Correctness

Trace changed branches against the previous behavior. Pick concrete inputs that
could produce a wrong result and explain the expected and actual outcomes.

- Check empty, invalid and boundary values, older clients and saved records.
- What happens when the server and runner are on different versions?
- Trace two overlapping requests. Can a late result overwrite a newer decision
  or cause the same side effect twice?
- Is there an `await` between a limit or state check and the line that takes the
  place? Two requests can then both pass the check. Look for a test that sends
  them at the same time.
- Which fact proves that each step finished? A file that exists, a saved process
  number or a variable set before the start is not proof. If the step fails,
  what still says that it succeeded?
- Where relevant, follow cancellation, retry, timeout and cleanup paths.
- Check ownership and permissions before side effects or fallback suggestions.
  Could a caller access another user's phone or receive unusable advice?
- Separate new regressions from pre-existing issues. For a refactor, flag
  observable changes even when they seem beneficial.

Review the original issue and final diff independently. Work read-only.
Report supported findings in severity order with a file and line, impact and
a reproducer where possible. If none, say what you checked. List any limits.
