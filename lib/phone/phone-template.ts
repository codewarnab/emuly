import "server-only";
import { PhoneInputError } from "./phone-mutations.ts";
import { DEFAULT_ANDROID_VERSION, phoneImage } from "../shared/phone-images.ts";

const PHONE_TEMPLATE = {
  repository: "codewarnab/emuly", repositoryId: 1448948156,
};

/** Keep the existing character and length limits, plus Git branch component rules. */
function validBranch(ref: string) {
  return /^[\w./-]{1,100}$/.test(ref) && ref !== "HEAD" && !ref.startsWith("-") &&
    !ref.endsWith(".") && !ref.includes("..") &&
    ref.split("/").every(part => part && !part.startsWith(".") && !part.endsWith(".lock"));
}

// To test with another template repo (for example a fork with its own prebuild), set all of:
//   EMULY_TEMPLATE_REPO=owner/name  EMULY_TEMPLATE_REPOSITORY_ID=<id>  EMULY_TEMPLATE_REF=<branch>
//   EMULY_DEVCONTAINER_PATH=.devcontainer/phone/devcontainer.json
//   (Google Play phones: EMULY_PLAYSTORE_DEVCONTAINER_PATH=.devcontainer/phone-playstore/devcontainer.json)
// For the other versions append _11 through _15, or _17, to either variable (docs/SELF-HOST.md).
// A prebuild matches only one branch and one devcontainer path. Without the path the create call
// sends none, GitHub skips the prebuild (the codespace shows prebuild=false) and every phone
// installs Android from the start. Found on 8 Dec 2026 while testing a fork.
/** The repository and devcontainer for a new phone. Google Play phones and the other Android versions use their own devcontainer and prebuild. */
export function templateRepository(playStore = false, version = DEFAULT_ANDROID_VERSION) {
  const custom = Boolean(process.env.EMULY_TEMPLATE_REPO);
  const repository = custom ? process.env.EMULY_TEMPLATE_REPO! : PHONE_TEMPLATE.repository;
  const repositoryId = custom ? Number(process.env.EMULY_TEMPLATE_REPOSITORY_ID) : PHONE_TEMPLATE.repositoryId;
  const key = playStore ? "EMULY_PLAYSTORE_DEVCONTAINER_PATH" : "EMULY_DEVCONTAINER_PATH";
  const standardPath = phoneImage(playStore, version).devcontainerPath;
  // Existing Android 16 forks may rely on GitHub picking their default devcontainer.
  const devcontainerPath = !custom ? standardPath : version === DEFAULT_ANDROID_VERSION
    ? process.env[key] || undefined
    : process.env[`${key}_${version}`] || standardPath;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !Number.isSafeInteger(repositoryId) || repositoryId <= 0) {
    throw new PhoneInputError("EMULY_TEMPLATE_REPO needs a matching EMULY_TEMPLATE_REPOSITORY_ID. Unset both to use codewarnab/emuly.");
  }
  // EMULY_TEMPLATE_REF: make phones from another branch, to test devcontainer changes before
  // they reach main. A codespace made from a branch with no prebuild runs onCreateCommand at create.
  const ref = process.env.EMULY_TEMPLATE_REF || undefined;
  if (ref !== undefined && !validBranch(ref)) throw new PhoneInputError("EMULY_TEMPLATE_REF must be a branch name.");
  return { repository, repositoryId, devcontainerPath, ref };
}
