"use client";
import { useEffect, useState } from "react";
import { useAccount, useConnect, useSignMessage } from "wagmi";
import { login, savedToken } from "../lib/api";

/** Connected wallet + service login token (one account for both tabs). */
export function useFaceprintAccount() {
  const { address, isConnected, chainId } = useAccount();
  const { connect, connectors } = useConnect();
  const { signMessageAsync } = useSignMessage();
  const [token, setToken] = useState<string>();
  const [miniPay, setMiniPay] = useState(false);

  useEffect(() => { setToken(savedToken(address)); }, [address]);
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
    setToken(await login(address, (message) => signMessageAsync({ message })));
  };
  return { address, isConnected, chainId, token, signIn, miniPay };
}
