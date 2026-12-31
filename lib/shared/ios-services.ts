/** Optional jobs for the pinned x86Sim runtime. Only these identifiers cross the form boundary. */
export const IOS_SERVICES = [
  { id: "audio", name: "Audio", hint: "Stream app sound to your browser. Your microphone stays off.", jobs: [] },
  { id: "maps", name: "Maps", hint: "Plan routes and reduce background activity in Maps.", jobs: ["navd"] },
  { id: "photos", name: "Photos", hint: "Use the photo library. Without it, Photos may close.", jobs: ["assetsd"] },
  { id: "messages", name: "Messages", hint: "Keep Messages responsive. iMessage stays unavailable.", jobs: ["translationd"] },
  { id: "search", name: "Search", hint: "Find apps in Spotlight and see recent files in Files.", jobs: ["searchd", "corespotlightservice"] },
  { id: "contacts", name: "Contacts", hint: "Let apps use the local address book.", jobs: ["contactsd"] },
  { id: "links", name: "App links", hint: "Let supported web links open installed apps.", jobs: ["swcd"] },
  { id: "widgets", name: "Widgets", hint: "Refresh Home Screen widgets in the background.", jobs: ["chronod"] },
  { id: "tests", name: "UI tests", hint: "Start the services used by XCUITest and Appium.", jobs: ["testmanagerd", "dt.automationmode-writer"] },
] as const;

export function validIosServices(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 128) return false;
  const ids = value ? value.split(",") : [];
  return ids.length === new Set(ids).size && ids.every(id => IOS_SERVICES.some(item => item.id === id));
}
