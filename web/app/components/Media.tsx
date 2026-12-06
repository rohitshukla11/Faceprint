"use client";
/**
 * A rendered video with its label always on top of the player. The clip itself is never re-encoded (its C2PA and
 * SynthID metadata stay intact), so the label lives here and in the receipt.
 */
export const VIDEO_LABEL = "AI-generated · licensed likeness";
export const PREVIEW_LABEL = "Motion preview, not AI video";

export function LabelledVideo({ src, label = VIDEO_LABEL, testId }: { src: string; label?: string; testId?: string }) {
  return (
    <div className="lvideo" data-testid={testId}>
      <video src={src} controls muted playsInline loop autoPlay preload="metadata" aria-label={label} />
      <span className={`vlabel${label === PREVIEW_LABEL ? " preview" : ""}`}>{label}</span>
    </div>
  );
}
