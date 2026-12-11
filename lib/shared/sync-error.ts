import { GitHubError } from "../github/github.ts";
import { githubReason, githubRetryAfter } from "../github/github-reason.ts";
import { redact } from "../phone/phone-mutations.ts";
import { shortMessage } from "./short-message.ts";

export type SyncError = {
  kind: "signin" | "quota" | "busy" | "other";
  message: string;
  retryAfter?: number;
};

/** Turn a failed state refresh into the message and recovery action shown on both pages. */
export function syncError(error: unknown): SyncError {
  if (!(error instanceof GitHubError)) {
    return { kind: "other", message: "Phone state could not be refreshed. Try again shortly." };
  }
  const reason = githubReason(error);
  if (reason === "signed_out") return { kind: "signin", message: "GitHub sign-in expired." };
  if (reason === "billing") return { kind: "quota", message: "Your Codespaces hours or spending limit ran out." };
  if (reason === "account_suspended") return { kind: "other", message: "GitHub suspended this account. Only GitHub Support can lift it." };
  if (reason === "rate_limited") return { kind: "busy", message: "GitHub is busy.", retryAfter: githubRetryAfter(error) };
  return { kind: "other", message: shortMessage(redact(error.message)) };
}
