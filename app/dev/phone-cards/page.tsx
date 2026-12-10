import { notFound } from "next/navigation";
import { PhoneCard } from "@/components/phone/phone-card";
import type { PhoneRow } from "@/lib/shared/fixtures";
import s from "@/components/console.module.css";

/** Dev only: the phone card in every state, with sample data, so the design can be judged without real phones. */
const base = (id: string, state: PhoneRow["state"], status: string, extra: Partial<PhoneRow> = {}): PhoneRow => ({
  id, name: `phone-${id}`, state, thumbDim: state !== "running", screen: "Pixel 8",
  meta: [["Status", status], ["Machine", "4-core · 16 GB"], ["Region", "India"]], foot: { ghost: "Stop", primary: "Open phone" }, ...extra,
});
const SAMPLES = [
  { card: base("jolly-ibis", "stopped", "Phone stopped"), state: "stopped", retention: { message: "GitHub deletes this phone in 30 days unless you use it.", warning: false, canKeep: false, expiresAt: "" } },
  { card: base("frosty-robin", "running", "Ready to use"), state: "running", retention: null },
  { card: base("bold-eagle", "booting", "Installing Android…", { statusLabel: "starting" }), state: "booting", retention: null },
  { card: base("quiet-otter", "needsyou", "Too many codespaces running"), state: "error", retention: null, codespace: "x" },
  { card: base("calm-heron", "stopped", "Phone stopped"), state: "stopped", retention: { message: "GitHub deletes this phone in 2 days.", warning: true, canKeep: true, expiresAt: "" } },
  { card: base("wide-tablet", "running", "Ready to use", { wide: true, screen: "Tablet" }), state: "running", retention: null },
];
export default function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <main style={{ maxWidth: 1180, margin: "40px auto", padding: "0 24px" }}>
    <div className={s.grid} style={{ display: "grid" }}>
      {SAMPLES.map(sample => <PhoneCard key={sample.card.id} phone={sample.card} controlState={sample.state} retention={sample.retention} codespace={sample.codespace ?? "codespace"} />)}
    </div>
  </main>;
}
