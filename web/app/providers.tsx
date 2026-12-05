"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { createConfig, http, WagmiProvider } from "wagmi";
// per-connector imports: the wagmi/connectors barrel pulls in SDKs we do not use
import { injected } from "@wagmi/connectors/injected";
import { walletConnect } from "@wagmi/connectors/walletConnect";
import { CHAIN, WC_PROJECT_ID } from "./lib/config";

/** One login: an injected wallet (MetaMask, the MiniPay browser) or WalletConnect. */
const config = createConfig({
  chains: [CHAIN],
  connectors: [
    injected({ shimDisconnect: true }),
    ...(WC_PROJECT_ID ? [walletConnect({ projectId: WC_PROJECT_ID, showQrModal: true, metadata: { name: "Faceprint", description: "License your face for AI ads", url: "http://localhost:3000", icons: [] } })] : []),
  ],
  transports: { [CHAIN.id]: http() } as never,
  ssr: true,
});

export function Providers({ children }: { children: ReactNode }) {
  const [qc] = useState(() => new QueryClient());
  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}
export { config as wagmiConfig };
