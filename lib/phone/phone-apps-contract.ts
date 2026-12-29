export { INSTALL_ABIS, APK_MAX_BYTES, APK_CHUNK_BYTES, isAppInstallStage, installFinished } from "../../phone/runner/apps-protocol.mjs";
export type { AppInstallStage } from "../../phone/runner/apps-protocol.mjs";
import type { AppInstallStage } from "../../phone/runner/apps-protocol.mjs";
export type InstalledApp = { packageId: string; versionCode: string | null; launchable: boolean };
export type AppInstall = {
  id: string; source: "upload" | "url"; filename: string; stage: AppInstallStage;
  bytesReceived: number; totalBytes: number | null; canCancel: boolean;
  createdAt?: string; updatedAt?: string;
  packageId?: string; versionCode?: string; errorCode?: string; message?: string;
  /** Server URLs inside the APK that the phone cannot reach without a link. */
  serverUrls?: { url: string; host: string; port: number }[];
  /** The phone already has this APK (same sha256): complete with no chunks installs it. */
  cached?: boolean; hint?: string;
  grantPermissions?: boolean; abi?: string;
};
