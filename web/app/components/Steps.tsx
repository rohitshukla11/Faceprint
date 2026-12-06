"use client";
export type Step = { step: string; state: "running" | "ok" | "fail" | "idle"; detail: string };
const ORDER: [string, string][] = [["self", "Self check"], ["quote", "402"], ["pay", "Pay"], ["render", "Render"], ["video", "Video"], ["receipt", "Receipt"]];

/** The live pipeline: Self check → 402 → pay → render → (video) → receipt. The video step shows only for video briefs. */
export function Steps({ steps, only }: { steps: Step[]; only?: string[] }) {
  const last = new Map(steps.map((s) => [s.step, s]));
  return (
    <ol className="steps" data-testid="steps">
      {ORDER.filter(([k]) => (!only || only.includes(k)) && (k !== "video" || last.has("video"))).map(([k, label]) => {
        const s = last.get(k);
        const mark = !s ? "" : s.state === "ok" ? " ✓" : s.state === "fail" ? " ✗" : " …";
        return (
          <li key={k} data-step={k} data-state={s?.state ?? "idle"}>
            <span className="pill">{label}{mark}</span>
            <span className="detail">{s?.detail ?? "waiting"}</span>
          </li>
        );
      })}
    </ol>
  );
}
