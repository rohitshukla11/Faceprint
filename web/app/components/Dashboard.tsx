"use client";
/**
 * The dashboard (/dashboard): connect a wallet, sign in to the service once (a signed message, no transaction), then
 * the Creator side (licences, photos, earnings) or the Brand side (managed agent, Altana wallet, renders), chosen in
 * the header. One account can be both.
 */
import { Suspense, useEffect, useState } from "react";
import { useSwitchChain } from "wagmi";
import { CHAIN, CHAIN_NAME, short } from "../lib/config";
import { AnonBot, BrandTab } from "./BrandTab";
import { CreatorTab } from "./CreatorTab";
import { AppShell, ConnectButtons, useRole } from "./Shell";
import { useFaceprintAccount } from "./useAccount";

function DashboardBody() {
  const { address, isConnected, chainId, token, signIn, miniPay } = useFaceprintAccount();
  const { switchChain } = useSwitchChain();
  const role = useRole();
  const [mounted, setMounted] = useState(false);
  const [signErr, setSignErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return <div className="surface" style={{ height: 160 }} />;

  if (!isConnected || !address)
    return (
      <>
        <section className="limepanel" data-testid="connect-card">
          <h2>Connect your wallet</h2>
          <p className="lead" style={{ fontSize: 15, color: "var(--ink)" }}>
            {CHAIN_NAME === "celo" ? "Celo mainnet: licences, payments and receipts are real (USDT)." : "Testnet only (Celo Sepolia)."} Your wallet signs every licence, consent and session grant; Faceprint never holds your keys. One account can be
            a creator (license your face) and a brand (run an agent that buys renders).
          </p>
          {miniPay ? <p>Connecting MiniPay…</p> : <ConnectButtons kind="k-ink" shape="btn" />}
        </section>
        <AnonBot />
      </>
    );

  const wrongNet = chainId !== CHAIN.id && (
    <div className="warnbar" role="status">
      <span>Your wallet is on another network. Transactions would go to the wrong chain.</span>
      <button type="button" className="btn k-ink sm" onClick={() => switchChain({ chainId: CHAIN.id })}>Switch to {CHAIN.name}</button>
    </div>
  );

  if (!token)
    return (
      <>
        {wrongNet}
        <section className="limepanel">
          <h2>Sign in to Faceprint</h2>
          <p className="lead" style={{ fontSize: 15, color: "var(--ink)" }}>
            Your wallet signs a one-time message (no transaction, no fee) so the service knows {short(address)} is yours. You stay signed in for this tab.
          </p>
          <span className="row">
            <button type="button" className="btn k-ink" data-testid="sign-in" disabled={busy} onClick={async () => {
              setBusy(true); setSignErr(undefined);
              try { await signIn(); } catch (e) { setSignErr((e as Error).message.split("\n")[0]); }
              setBusy(false);
            }}>{busy ? "Check your wallet…" : `Sign in with ${short(address)}`}</button>
          </span>
          {signErr && <div className="errbox">{signErr}</div>}
        </section>
      </>
    );

  return (
    <div className="stack" data-testid="signed-in">
      {wrongNet}
      {role === "brand" ? <BrandTab address={address} token={token} /> : <CreatorTab address={address} token={token} />}
    </div>
  );
}

export function Dashboard() {
  return (
    <AppShell>
      <Suspense fallback={<div className="surface" style={{ height: 160 }} />}>
        <DashboardBody />
      </Suspense>
    </AppShell>
  );
}
