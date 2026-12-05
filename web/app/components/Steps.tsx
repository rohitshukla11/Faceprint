"use client";
export type Step = { step: string; state: "running" | "ok" | "fail" | "idle"; detail: string };
const ORDER: [string, string][] = [["self", "Self check"], ["quote", "402"], ["pay", "Pay"], ["render", "Render"], ["receipt", "Receipt"]];

/** The live pipeline: Self check → 402 → pay → render → receipt. */
export function Steps({ steps, only }: { steps: Step[]; only?: string[] }) {
  const last = new Map(steps.map((s) => [s.step, s]));
  return (
    <ol className="steps" data-testid="steps">
      {ORDER.filter(([k]) => !only || only.includes(k)).map(([k, label]) => {
        const s = last.get(k);
        const icon = !s ? "○" : s.state === "ok" ? "✓" : s.state === "fail" ? "✗" : "…";
        return (
          <li key={k} data-step={k} data-state={s?.state ?? "idle"}>
            <span className="dot" style={{ color: s?.state === "fail" ? "var(--fail)" : s?.state === "ok" ? "var(--ok)" : "var(--muted)" }}>{icon}</span>
            <span className="name">{label}</span>
            <span className="muted mono" style={{ fontFamily: "inherit" }}>{s?.detail ?? ""}</span>
          </li>
        );
      })}
    </ol>
  );
}
