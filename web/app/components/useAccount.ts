"use client";
import { useEffect, useState } from "react";
import { useAccount, useConnect, useDisconnect, useSignMessage } from "wagmi";
import { TOKEN_EVENT, forgetToken, login, savedToken } from "../lib/api";

/** Connected wallet + service login token (one account for both sides; header and page stay in step). */
export function useFaceprintAccount() {
  const { address, isConnected, chainId } = useAccount();
  const { connect, connectors } = useConnect();
  const { disconnect } = useDisconnect();
  const { signMessageAsync } = useSignMessage();
  const [token, setToken] = useState<string>();
  const [miniPay, setMiniPay] = useState(false);

  useEffect(() => {
    const read = () => setToken(savedToken(address));
    read();
    window.addEventListener(TOKEN_EVENT, read);
    return () => window.removeEventListener(TOKEN_EVENT, read);
  }, [address]);
  // MiniPay's browser injects its wallet: connect at once, no button
  useEffect(() => {
    const eth = (window as unknown as { ethereum?: { isMiniPay?: boolean } }).ethereum;
    if (eth?.isMiniPay) {
      setMiniPay(true);
      const inj = connectors.find((c) => c.type === "injected");
      if (inj && !isConnected) connect({ connector: inj });
    }
  }, [connectors, isConnected, connect]);

  const signIn = async () => {
    if (!address) return;
    await login(address, (message) => signMessageAsync({ message }));
  };
  const signOut = () => { forgetToken(address); disconnect(); };
  return { address, isConnected, chainId, token, signIn, signOut, miniPay };
}
