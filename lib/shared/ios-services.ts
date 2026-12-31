/**
 * Optional jobs for the pinned x86Sim runtime. Only these identifiers cross the form boundary.
 * Each job must be in the runtime's System/Library/LaunchDaemons: mksimdevice.py stops the boot for any other job.
 */
export const IOS_SERVICES = [
  { id: "audio", name: "Audio", gives: "hear app sound in your browser", without: "the iPhone is silent.", note: "Experimental: some apps may stay silent.", jobs: [] },
  { id: "maps", name: "Maps", gives: "get routes and directions", without: "Maps opens without routes and keeps the phone busy.", jobs: ["navd"] },
  { id: "photos", name: "Photos", gives: "open Photos and use the photo library", without: "Photos closes when you open it.", jobs: ["assetsd"] },
  { id: "messages", name: "Messages", gives: "use Messages without slowing the phone", without: "Messages opens, but slows the phone.", note: "iMessage does not work.", jobs: ["translationd"] },
  { id: "search", name: "Search", gives: "find apps in Search and recent files in Files", without: "Search misses apps, and Recents shows an error.", jobs: ["searchd", "corespotlightservice"] },
  { id: "contacts", name: "Contacts", gives: "use this iPhone's contacts in apps", without: "Contacts looks empty.", jobs: ["contactsd"] },
  { id: "links", name: "App links", gives: "open web links in their own app", without: "links open in Safari.", jobs: ["swcd"] },
  { id: "widgets", name: "Widgets", gives: "see live widgets on the Home Screen", without: "widgets are blank.", jobs: ["chronod"] },
] as const;

export function validIosServices(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 128) return false;
  const ids = value ? value.split(",") : [];
  return ids.length === new Set(ids).size && ids.every(id => IOS_SERVICES.some(item => item.id === id));
}
