import type { ReactNode } from "react";

export const metadata = {
  title: "Faceprint",
  description: "License your face for AI ads on your terms. Paid per render, revocable any time.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
