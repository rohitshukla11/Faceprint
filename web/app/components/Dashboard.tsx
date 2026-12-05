"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { CHAIN, CHAIN_NAME, short } from "../lib/config";
import { AnonBot, BrandTab } from "./BrandTab";
import { CreatorTab } from "./CreatorTab";
import { useFaceprintAccount } from "./useAccount";

const NET_LABEL = CHAIN_NAME === "celo" ? "Celo mainnet" : "Celo Sepolia · testnet";

export function Footer() {
  return (
    <footer className="foot">
      <div className="in">
        <div className="row1">
          <p className="big">The future of your<br />face is yours</p>
          <div className="links">
            <strong>License your face to AI. Paid per render, revocable any time.</strong>
            <span>Licences, consent and receipts on {NET_LABEL}</span>
            <span>Brand agents prove a real human with Self Agent ID</span>
          </div>
        </div>
        <div className="row2">
          <div><a href="/">Dashboard</a><a href="/verify">Verify a receipt</a></div>
          <span>Faceprint · synthetic faces only in this demo</span>
        </div>
      </div>
    </footer>
  );
}

/** Dark app header: nav, network, and when signed in the account with the Creator / Brand switch. */
export function AppHeader({ right }: { right?: ReactNode }) {
  return (
    <header className="apphead">
      <div className="in">
        <a className="logo" href="/">FACEPRINT</a>
        <nav><a href="/">Dashboard</a><a href="/verify">Verify</a></nav>
        <span className="netchip" data-testid="network">{NET_LABEL}</span>
        <span className="spacer" />
        {right}
      </div>
    </header>
  );
}

function ConnectButtons({ light }: { light?: boolean }) {
  const { connect, connectors, isPending, error } = useConnect();
  return (
    <>
      <div className="row" style={{ justifyContent: "center" }}>
        {connectors.map((c) => (
          <button key={c.uid} className={`btn ${light ? "" : "lime"}`} data-testid={`connect-${c.type}`} disabled={isPending} onClick={() => connect({ connector: c })}>
            {c.type === "walletConnect" ? "WalletConnect" : c.name === "Injected" ? "Connect wallet (MetaMask, MiniPay)" : `Connect ${c.name}`}
          </button>
        ))}
      </div>
      {error && <p className="err" style={{ textAlign: "center" }}>{error.message.split("\n")[0]}</p>}
    </>
  );
}

function Landing({ miniPay }: { miniPay: boolean }) {
  const words = ["Advertising", "Social", "Editorial", "Product", "Paid per render on Celo", "Agents prove a human with Self", "You set the terms", "Revoke any time", "Verify any render"];
  return (
    <>
      <section className="hero" data-testid="connect-card">
        <div className="in">
          <div className="bar">
            <a className="logo" href="/" style={{ color: "var(--ink)" }}>FACEPRINT</a>
            <nav><a href="#how">How it works</a><a href="/verify">Verify</a></nav>
            <span className="spacer" />
            <span className="chip">{NET_LABEL}</span>
          </div>
          <h1 className="headline"><span className="grad">Your face</span><br />your terms</h1>
          <p className="lead">License your face for AI ads. Set the price, the cap and what it is never used for. Brands&apos; agents pay per render, and you can revoke at any time.</p>
          <div className="cta">{miniPay ? <p>Connecting MiniPay…</p> : <ConnectButtons light />}</div>
        </div>
        <div className="ribbons" aria-hidden>
          <div className="ribbon a">{[...words, ...words].map((w, i) => <span key={i}>{w} ✳</span>)}</div>
          <div className="ribbon b">{[...words.slice(4), ...words, ...words].map((w, i) => <span key={i}>{w} ✳</span>)}</div>
        </div>
        <div className="builton"><span>Built on</span><b>Celo</b><b>Self Agent ID</b><b>Altana</b><b>x402</b></div>
      </section>

      <section className="darksec">
        <div className="in">
          <h2 className="sec-title">License faces,<span className="toggle-art" /><br />with consent attached</h2>
          <div className="feature">
            <div className="big">
              <span className="chip" style={{ background: "var(--violet-deep)", color: "#fff", alignSelf: "flex-start" }}>For brands</span>
              <h3>Agents prove a human.<br />Creators set the terms.</h3>
              <p className="muted" style={{ maxWidth: 520 }}>A brand&apos;s agent signs every request with its Self Agent ID and pays from the brand&apos;s Altana wallet, only inside the session the brand granted: one allowlist, a daily cap, an expiry, revocable in one tap.</p>
            </div>
            <div className="side">
              <div className="num dk"><div className="n">100%</div><div className="l">of renders carry an on-chain receipt</div><p>renderHash and promptHash, settled in the FaceprintRegistry. Anyone can verify.</p></div>
              <div className="num lm"><div className="n">0</div><div className="l">renders for anonymous bots</div><p>No Self Agent ID, no 402: refused before any price is quoted.</p></div>
            </div>
          </div>
        </div>
      </section>

      <section className="steps4" id="how">
        <div className="in">
          <h2 className="sec-title">From terms to paid render<br />in four steps</h2>
          <div className="grid4">
            {[
              ["Set your terms", "Price per render, a cap, formats, an expiry and what your face is never used for. One transaction."],
              ["Consent to photos", "Your reference photos are signed together with the terms in plain English, and stored encrypted."],
              ["Agents pay per render", "A Self-verified agent gets a 402, pays inside its owner's Altana session and receives the ad with a receipt."],
              ["Revoke any time", "One tap: renders are refused at once and your reference photos are deleted."],
            ].map(([t, d], i) => (
              <div className="s" key={t}><span className="no">{i + 1}</span><b>{t}</b><p>{d}</p></div>
            ))}
          </div>
        </div>
      </section>

      <section className="ctaband">
        <div className="in">
          <div className="band">
            <b>License your face to AI.<br />Your terms, paid per render.</b>
            <div className="row"><a className="btn secondary" href="/verify">Verify a render</a></div>
          </div>
          <div style={{ marginTop: 16 }}><AnonBot /></div>
        </div>
      </section>
    </>
  );
}

export function Dashboard() {
  const { address, isConnected, chainId, token, signIn, miniPay } = useFaceprintAccount();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();
  const [tab, setTab] = useState<"creator" | "brand">("creator");
  const [mounted, setMounted] = useState(false);
  const [signErr, setSignErr] = useState<string>();
  useEffect(() => setMounted(true), []);
  if (!mounted) return <AppHeader />;

  if (!isConnected) return (<><Landing miniPay={miniPay} /><Footer /></>);

  const right = (
    <div className="row" style={{ gap: 14 }}>
      <div className="who">
        <span className="av">{address!.slice(2, 3).toUpperCase()}</span>
        <span><div className="name mono" data-testid="account" style={{ fontFamily: "var(--body)" }}>{short(address)}</div><div className="role">{tab === "creator" ? "Creator" : "Brand workspace"}</div></span>
      </div>
      <div className="seg">
        <button className={tab === "creator" ? "on" : ""} data-testid="tab-creator" onClick={() => setTab("creator")}>Creator</button>
        <button className={tab === "brand" ? "on" : ""} data-testid="tab-brand" onClick={() => setTab("brand")}>Brand</button>
      </div>
      {token ? <span className="chip lime" data-testid="signed-in">signed in</span> : (
        <button className="btn lime sm" data-testid="sign-in" onClick={() => signIn().then(() => setSignErr(undefined)).catch((e) => setSignErr((e as Error).message.split("\n")[0]))}>Sign in</button>
      )}
      {!miniPay && <button className="linkbtn" onClick={() => disconnect()}>Sign out</button>}
    </div>
  );

  return (
    <>
      <AppHeader right={right} />
      <main className="page">
        <div className="in">
          {chainId !== CHAIN.id && (
            <div className="notice">Your wallet is on another network. <button className="btn sm" onClick={() => switchChain({ chainId: CHAIN.id })}>Switch to {CHAIN.name}</button></div>
          )}
          {signErr && <p className="err">{signErr}</p>}
          {!token && <div className="notice plain">Sign in (one signature, no transaction) to see your private photo previews and your brand agent.</div>}
          {tab === "creator" ? <CreatorTab address={address!} token={token} /> : <BrandTab address={address!} token={token} />}
        </div>
      </main>
      <Footer />
    </>
  );
}
