/**
 * One form for a SHA-256 that a client computed, because the runner compares hashes as text. The hash of a file is the
 * same on every system, but Windows tools print it in two other ways:
 * - PowerShell's Get-FileHash prints uppercase.
 * - sha256sum (Git Bash) puts a backslash before the hash when the path has one, such as C:\Users\me\app.apk.
 */
export const cleanHash = (value: unknown): unknown => typeof value === "string" ? value.replace(/^\\/, "").toLowerCase() : value;
