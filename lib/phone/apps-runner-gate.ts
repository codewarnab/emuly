import { runnerUpdateMessage } from "./phone-response.ts";

type Capabilities = { get(userId: number, id: string): Promise<string[]> };

/**
 * The Apps route's runner call. It reads the cached runner capabilities (not a /health call per
 * request or upload chunk) and refuses with runner_update_required when the runner is too old.
 */
export function appsRunnerGate<Path extends string, Options>(capabilities: Capabilities,
  apps: (userId: number, id: string, path: Path, options: Options) => Promise<Response>) {
  return async (userId: number, id: string, path: Path, options: Options): Promise<Response> => {
    const can = await capabilities.get(userId, id);
    if (!can.includes("apkUpload")) return Response.json({ error: runnerUpdateMessage(id, "Apps"), errorCode: "runner_update_required" }, { status: 503 });
    if (path.startsWith("/file-fetches") && !can.includes("fileFetch"))
      return Response.json({ error: runnerUpdateMessage(id, "File fetch"), errorCode: "runner_update_required" }, { status: 503 });
    // Older runners silently ignore unsupported install and launch options.
    const json = (options as { json?: { restart?: boolean; clear_data?: boolean; grantPermissions?: boolean; abi?: string } } | undefined)?.json;
    if (path === "/app-installs" && (json?.grantPermissions || json?.abi) && !can.includes("apkInstallFlags"))
      return Response.json({ error: runnerUpdateMessage(id, "APK not installed. Using -g or --abi"), errorCode: "runner_update_required" }, { status: 503 });
    if (path === "/apps/open" && (json?.restart || json?.clear_data) && !can.includes("appReset"))
      return Response.json({ error: runnerUpdateMessage(id, "restart and clear_data"), errorCode: "runner_update_required" }, { status: 503 });
    return apps(userId, id, path, options);
  };
}
