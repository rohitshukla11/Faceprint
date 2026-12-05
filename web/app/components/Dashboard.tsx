"use client";
import { useEffect, useState } from "react";
import { useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { CHAIN, CHAIN_NAME, short } from "../lib/config";
import { AnonBot, BrandTab } from "./BrandTab";
import { CreatorTab } from "./CreatorTab";
import { useFaceprintAccount } from "./useAccount";

export function Header() {
  return (
    <header className="top">
      <h1>Faceprint</h1>
      <span className="badge" data-testid="network">{CHAIN_NAME === "celo" ? "Celo mainnet" : "Celo Sepolia (testnet)"}</span>
      <span className="spacer" />
      <nav className="tabs" style={{ border: "none", margin: 0 }}><a href="/">Dashboard</a><a href="/verify">Verify a receipt</a></nav>
    </header>
  );
}

export function Dashboard() {
  const { address, isConnected, chainId, token, signIn, miniPay } = useFaceprintAccount();
  const { connect, connectors, isPending, error } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();
  const [tab, setTab] = useState<"creator" | "brand">("creator");
  const [mounted, setMounted] = useState(false);
  const [signErr, setSignErr] = useState<string>();
  useEffect(() => setMounted(true), []);
  if (!mounted) return <main><Header /></main>;

  return (
    <main>
      <Header />
      {!isConnected ? (
        <div className="card" data-testid="connect-card">
          <h2>License your face for AI ads, on your terms</h2>
          <p className="sub">
            Creators set the price, the cap and what their face is never used for, and get paid per render. Brands&apos; agents prove a real human is
            behind them with Self, and pay inside a spending session the brand controls. One account does both.
          </p>
          {miniPay ? <p>Connecting MiniPay…</p> : (
            <div className="row">
              {connectors.map((c) => (
                <button key={c.uid} className="btn" data-testid={`connect-${c.type}`} disabled={isPending} onClick={() => connect({ connector: c })}>
                  {c.type === "walletConnect" ? "WalletConnect" : c.name === "Injected" ? "Browser wallet (MetaMask, MiniPay)" : c.name}
                </button>
              ))}
            </div>
          )}
          {error && <p className="err">{error.message.split("\n")[0]}</p>}
        </div>
      ) : null}
      {!isConnected ? <AnonBot /> : (
        <>
          <div className="row" style={{ marginBottom: 12 }}>
            <span className="mono" data-testid="account">{short(address)}</span>
            {chainId !== CHAIN.id && <button className="btn secondary" onClick={() => switchChain({ chainId: CHAIN.id })}>Switch to {CHAIN.name}</button>}
            {token ? <span className="badge ok" data-testid="signed-in">signed in</span> : (
              <button className="btn" data-testid="sign-in" onClick={() => signIn().then(() => setSignErr(undefined)).catch((e) => setSignErr((e as Error).message.split("\n")[0]))}>Sign in</button>
            )}
            {!miniPay && <button className="btn secondary" onClick={() => disconnect()}>Disconnect</button>}
            {signErr && <span className="err">{signErr}</span>}
          </div>
          <nav className="tabs">
            <button className={tab === "creator" ? "active" : ""} data-testid="tab-creator" onClick={() => setTab("creator")}>Creator</button>
            <button className={tab === "brand" ? "active" : ""} data-testid="tab-brand" onClick={() => setTab("brand")}>Brand</button>
          </nav>
          {tab === "creator" ? <CreatorTab address={address!} token={token} /> : <BrandTab address={address!} token={token} />}
        </>
      )}
    </main>
  );
}
