# Integration

Start with a real caller and trace the changed behavior end to end. Name the
entry point, intermediate handlers and observable result for each affected path.

- Follow dashboard actions or CLI flags through request construction, API
  validation, authorization, feature checks and the runner where applicable.
- Check whether an earlier guard, cache or fallback bypasses the new code.
  Search for production callers of each new helper.
- When a change adds a value, option, message or file format, list every reader
  of it. Include fallback routes, the recorder, the CLI and installed runners.
  What does each one do with the new case?
- Trace both success and failure back to the user. Check what the UI displays,
  what the CLI prints and whether following the exact recovery instructions
  from the failed state would resolve the problem.
- For each failure, where does the real reason go? Point to the error code or
  the safe log line. A caller's mistake must not look like a server failure, and
  an unknown reply must not become a specific cause such as "old runner".
- Give one concrete request or interaction that would expose a disconnected path.
  Identify any layer you could not verify.

Review the original issue and final diff independently. Work read-only.
Report supported findings in severity order with a file and line, impact and
a reproducer where possible. If none, say what you checked. List any limits.
