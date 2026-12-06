"use client";
/**
 * A rendered video with its label always on top of the player. The clip itself is never re-encoded (its C2PA and
 * SynthID metadata stay intact), so the label lives here and in the receipt.
 */
export const VIDEO_LABEL = "AI-generated · licensed likeness";
export const PREVIEW_LABEL = "Motion preview, not AI video";

export function LabelledVideo({ src, label = VIDEO_LABEL, testId, poster }: { src: string; label?: string; testId?: string; poster?: string }) {
  return (
    <div className="lvideo" data-testid={testId}>
      <video src={src} poster={poster} controls muted playsInline loop autoPlay preload="metadata" aria-label={label} />
      <span className={`vlabel${label === PREVIEW_LABEL ? " preview" : ""}`}>{label}</span>
    </div>
  );
}

/** A rendered image with the same label on top (the file itself is untouched). */
export function LabelledImage({ src, label = VIDEO_LABEL, testId, alt }: { src: string; label?: string; testId?: string; alt: string }) {
  return (
    <div className="limage" data-testid={testId}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={alt} />
      <span className="vlabel">{label}</span>
    </div>
  );
}
