# Verification

Identify the claim each test or experiment is supposed to establish. Look for
a realistic broken implementation that would still pass.

- Check whether expected values come from the code under test or mocks bypass
  the behavior being claimed. Suggest a concrete failing input or assertion.
- What does the change assume about GitHub, Android, the database client or
  another tool? Find the evidence from the real one. A fake that agrees with the
  assumption proves nothing. If an old test changed, does it now avoid the new
  behavior?
- Check whether a wording-only change would break a behavior test.
- For documented examples, trace the command to the actual request and reply.
- Compare baseline and branch conditions, revisions, sample sizes and failures.
  Name any result that cannot be reproduced from the instructions.
- Does the evidence show which build, runner or transport handled the request?
  Could the original bug still occur with every reported check passing?
- Distinguish what you inspected from what you independently reproduced.

Review the original issue and final diff independently. Work read-only.
Report supported findings in severity order with a file and line, impact and
a reproducer where possible. If none, say what you checked. List any limits.
