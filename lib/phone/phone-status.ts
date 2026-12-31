import type { PillKind } from "@/components/ui/pill";
import { phoneStage, type PhoneFacts, type PhoneStage } from "./phone-stage.ts";

type PhoneStatus = { kind: PillKind; label: string; title: string; description: string };

/**
 * The same current status appears on cards, lists, and the phone screen. phoneStage decides the stage,
 * as it does for the API. This file holds only the words and the pill for each stage.
 */
export function phoneStatus(phone: PhoneFacts): PhoneStatus {
  const stage = phoneStage(phone);
  const status = STATUS[stage](phone);
  if (phone.device_preset !== "iphone") return status;
  switch (stage) {
    case "android_setup": return { ...status, title: "Setting up iOS",
      description: "Installing and booting the simulator. First setup takes about 25 minutes." };
    case "emulator_booting": return { ...status, title: "Starting iOS", label: "starting iOS", description: "Waiting for the iPhone screen." };
    case "ready": return { ...status, description: "iOS is ready." };
    case "stopping": return { ...status, title: "Stopping iPhone", description: "Stopping the simulator and its Codespace." };
    case "failed": return phone.state === "running"
      ? { ...status, label: "iOS failed", title: "iOS boot failed", description: "The Codespace is running, but iOS failed to start." }
      : status;
    default: return status;
  }
}

const STATUS: Record<PhoneStage, (phone: PhoneFacts) => PhoneStatus> = {
  codespace_creating: () => ({ kind: "booting", label: "creating", title: "Creating the codespace",
    description: "Waiting for GitHub to create this phone." }),
  codespace_starting: () => ({ kind: "booting", label: "starting", title: "Starting the codespace",
    description: "Waiting for GitHub to start this phone." }),
  android_setup: phone => ({ kind: "booting", label: "setting up", title: "Setting up Android",
    description: phone.state_detail ?? "Installing Android and starting the runner." }),
  emulator_booting: () => ({ kind: "booting", label: "starting Android", title: "Starting Android",
    description: "The codespace is running. Waiting for Android to finish starting." }),
  ready: () => ({ kind: "running", label: "running", title: "Live screen", description: "Android is ready." }),
  keeping: () => ({ kind: "booting", label: "keeping", title: "Keeping this phone",
    description: "Renewing storage retention. The phone will stop again when this finishes." }),
  stopping: stoppingStatus,
  stop_failed: () => ({ kind: "needsyou", label: "stop failed", title: "Stop not confirmed",
    description: "The phone can still be running and using your hours. Choose Stop again." }),
  stopped: () => ({ kind: "stopped", label: "stopped", title: "Phone stopped",
    description: "Wake it to resume the same device." }),
  failed: failedStatus,
};

/** A stop has two parts: Android saves its state, then GitHub stops the codespace. */
function stoppingStatus(phone: PhoneFacts): PhoneStatus {
  switch (phone.state) {
    case "running": return { kind: "stopping", label: "stopping", title: "Stopping Android",
      description: "Saving Android. Then GitHub stops the codespace." };
    // A stop during a start waits until GitHub has started the codespace, and then until Android saves.
    case "booting": return { kind: "stopping", label: "stopping", title: "Stopping this phone",
      description: "The phone was still starting, so this can take a few minutes." };
    default: return { kind: "stopping", label: "stopping", title: "Stopping the codespace",
      description: "Waiting for GitHub to finish stopping this phone." };
  }
}

/** The part that failed: the setup, Android, or the phone itself. */
function failedStatus(phone: PhoneFacts): PhoneStatus {
  switch (phone.state) {
    case "booting": return { kind: "needsyou", label: "setup failed", title: "Setup failed",
      description: phone.state_detail ?? "Phone setup failed. Setup will retry automatically." };
    case "running": return { kind: "needsyou", label: "Android failed", title: "Android boot failed",
      description: "The codespace is running, but Android failed to start." };
    default: return { kind: "needsyou", label: "failed", title: "Phone unavailable",
      description: phone.state_detail ?? "The phone status is unavailable." };
  }
}

/** What the Wake or Stop button of a phone gets. A stop or a keep turns it off, also while the stored state still says booting or running. */
export function controlState(phone: PhoneFacts): string {
  const stage = phoneStage(phone);
  return stage === "keeping" || stage === "stopping" ? stage : phone.state;
}

/** Clarify historical messages without rewriting the stored activity log. */
export function phoneEventMessage(message: string): string {
  if (message === "Phone ready") return "Phone runner ready";
  const codespaceMessages: Record<string, string> = {
    "Codespace Provisioning": "Codespace creation started",
    "Codespace Creating": "Codespace creation started",
    "Codespace Starting": "Codespace start reported by GitHub",
    "Codespace Available": "Codespace available. Checking the phone.",
    "Codespace ShuttingDown": "Codespace stop reported by GitHub",
    "Codespace Shutdown": "Codespace stopped",
  };
  return codespaceMessages[message] ?? message;
}
