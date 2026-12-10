/** "just now", "6 min ago", "2 h ago", "3 d ago" for a past ISO time. */
export function timeAgo(at: string, now: number) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(at)) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86_400)} d ago`;
}

/** The full UTC time, for a tooltip. */
export function utcLabel(at: string) {
  return `${at.slice(0, 10)} ${at.slice(11, 19)} UTC`;
}
