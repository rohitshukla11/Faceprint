import type { ReactNode } from "react";
import { Poppins, Unbounded } from "next/font/google";
import { Providers } from "./providers";
import "./globals.css";

const display = Unbounded({ subsets: ["latin"], weight: ["700", "800", "900"], variable: "--font-display-face", display: "swap" });
const body = Poppins({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-body-face", display: "swap" });

export const metadata = {
  title: "Faceprint",
  description: "License your face for AI ads on your terms. Paid per render, revocable any time.",
};
export const viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
