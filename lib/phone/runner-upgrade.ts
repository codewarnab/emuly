import { InputError } from "../http.ts";
import { savedChoices, type PhoneChoices } from "./runner-compatibility.ts";
import type { SetupResult } from "./phone-setup.ts";

type StoredPhone = { codespace_name: string; device_preset?: unknown; play_store?: unknown; android_version?: unknown };

/**
 * The Apps panel's runner update (POST /v1/phones/{id}/apps/update). It runs the same setup as a phone start, with the
 * phone's saved choices: the next boot applies the device.env that setup writes.
 */
export function createRunnerUpgrade({ phone, setup, lease, changed, ready }: {
  phone: (userId: number, id: string) => Promise<StoredPhone | null | undefined>;
  setup: (userId: number, codespaceName: string, choices: PhoneChoices | null) => Promise<Pick<SetupResult, "state" | "reason">>;
  /** Runs work under the phone's setup lease. */
  lease: (id: string, work: () => Promise<{ status: string }>) => Promise<{ status: string }>;
  /** Setup ran, so the runner may report other features now. */
  changed: (userId: number, id: string) => void;
  /** The new runner answers, so connections to the old one must close. */
  ready: (userId: number, id: string, codespaceName: string) => void;
}) {
  const upgrades = new Map<string, Promise<{ status: string }>>();
  return async (userId: number, id: string) => {
    const key = `${userId}:${id}`;
    const current = upgrades.get(key);
    if (current) return current;
    const work = lease(id, async () => {
      const stored = await phone(userId, id);
      if (!stored) throw new Error("Phone not found");
      const choices = savedChoices(stored);
      // Also after a failure: setup can fail after it replaced the runner.
      const { state, reason } = await setup(userId, stored.codespace_name, choices).finally(() => changed(userId, id));
      // The general advice after a failed update is a stop and a start, and that start would fail too.
      if (reason === "unknown_choices") throw new InputError(409, "This version of Emuly does not know this phone's settings, so it cannot update the phone. The phone still works. Do not stop it for this update.", undefined, "not_available");
      if (state === "failed") throw new Error("Phone setup failed. Try again.");
      if (state === "ready") ready(userId, id, stored.codespace_name);
      return { status: state };
    }).finally(() => upgrades.delete(key));
    upgrades.set(key, work);
    return work;
  };
}
