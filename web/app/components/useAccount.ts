"use client";
import { useEffect, useState } from "react";
import { useAccount, useConnect, useDisconnect, useSignMessage } from "wagmi";
import { TOKEN_EVENT, forgetToken, login, savedToken } from "../lib/api";
import { short } from "../lib/config";

/** EIP-1193 4100 (unauthorised), wherever viem or wagmi put it in the error chain. */
function isUnauthorized(e: unknown): boolean {
  for (let x = e as { code?: number; message?: string; cause?: unknown } | undefined, i = 0; x && i < 6; x = x.cause as typeof x, i++) {
    if (x.code === 4100 || /not been authorized/i.test(x.message ?? "")) return true;
  }
  return false;
}

/** Connected wallet + service login token (one account for both sides; header and page stay in step). */
export function useFaceprintAccount() {
  const { address, isConnected, chainId, connector } = useAccount();
  const { connect, connectors } = useConnect();
  const { disconnect } = useDisconnect();
  const { signMessageAsync } = useSignMessage();
  const [token, setToken] = useState<string>();
  const [miniPay, setMiniPay] = useState(false);

  useEffect(() => {
    const read = () => setToken(savedToken(address));
    read();
    window.addEventListener(TOKEN_EVENT, read);
    // re-check once a minute, so an expired sign-in turns back into "Sign in" without a reload
    const tick = window.setInterval(read, 60_000);
    return () => { window.removeEventListener(TOKEN_EVENT, read); window.clearInterval(tick); };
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
    try {
      await login(address, (message) => signMessageAsync({ message, account: address }));
    } catch (e) {
      if (!isUnauthorized(e) || !connector) throw e;
      // 4100: the wallet hasn't authorised this account for this site (often another account is selected in
      // MetaMask). Ask for permission again, then sign only if the wallet now authorises the same account.
      const provider = (await connector.getProvider()) as { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> };
      await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] }).catch(() => provider.request({ method: "eth_requestAccounts" }));
      const accounts = ((await provider.request({ method: "eth_accounts" })) as string[]).map((a) => a.toLowerCase());
      if (!accounts.includes(address.toLowerCase()))
        throw new Error(`Your wallet authorised ${accounts[0] ? short(accounts[0]) : "no account"}, not ${short(address)}. Select ${short(address)} in your wallet, or sign out and connect again.`);
      await login(address, (message) => signMessageAsync({ message, account: address }));
    }
  };
  const signOut = () => { forgetToken(address); disconnect(); };
  return { address, isConnected, chainId, token, signIn, signOut, miniPay };
}
