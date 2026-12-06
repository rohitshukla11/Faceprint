"use client";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useConnect } from "wagmi";
import { CHAIN_NAME, short } from "../lib/config";
import { profileOf } from "../lib/creators";
import { useFaceprintAccount } from "./useAccount";

export const NET_LABEL = CHAIN_NAME === "celo" ? "Celo mainnet" : "Celo Sepolia testnet";
export type Role = "creator" | "brand";

/** Which side of the account the dashboard shows: `?role=brand`, else Creator. */
export function useRole(): Role {
  const q = useSearchParams();
  return q.get("role") === "brand" ? "brand" : "creator";
}

// ---------------------------------------------------------------- illustrations (no real faces anywhere)

const TINTS = [
  { bg: "#E3E6EC", fg: "#7D838F" }, { bg: "#F4C9D6", fg: "#C27A92" }, { bg: "#F6D9A8", fg: "#C08A3E" },
  { bg: "#DCE8D2", fg: "#6F8E5A" }, { bg: "#ECE6FD", fg: "#8B5CF6" }, { bg: "#CFE6F5", fg: "#4F8DE0" },
];

/** A neutral head-and-shoulders shape on a tinted disc: a placeholder for a face, never a real one. */
export function Sil({ n = 0, size = 44 }: { n?: number; size?: number }) {
  const t = TINTS[n % TINTS.length]!;
  return (
    <span className="sil" aria-hidden="true" style={{ width: size, height: size, background: t.bg }}>
      <svg viewBox="0 0 100 100" width={size * 0.9} height={size}>
        <ellipse cx="50" cy="42" rx="19" ry="22" fill={t.fg} />
        <path d="M12 100c3-26 18-40 38-40s35 14 38 40z" fill={t.fg} />
      </svg>
    </span>
  );
}

/** A large abstract bust (gradient shapes), standing in for a portrait. */
export function Bust({ from = "#8B5CF6", to = "#121316", glow = "#DCF37B" }: { from?: string; to?: string; glow?: string }) {
  const id = `b${from.slice(1)}${to.slice(1)}`;
  return (
    <svg viewBox="0 0 300 420" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0" stopColor={from} />
          <stop offset="1" stopColor={to} />
        </linearGradient>
        <radialGradient id={`${id}g`} cx="0.35" cy="0.3" r="0.7">
          <stop offset="0" stopColor={glow} stopOpacity="0.9" />
          <stop offset="1" stopColor={glow} stopOpacity="0" />
        </radialGradient>
      </defs>
      <path d="M22 420c6-92 52-142 128-142s122 50 128 142z" fill={`url(#${id})`} />
      <rect x="122" y="214" width="56" height="84" rx="26" fill={`url(#${id})`} />
      <ellipse cx="150" cy="150" rx="70" ry="84" fill={`url(#${id})`} />
      <ellipse cx="128" cy="122" rx="44" ry="48" fill={`url(#${id}g)`} />
    </svg>
  );
}

// ---------------------------------------------------------------- motion

/** True once the element has scrolled into view (and stays true). */
export function useInView<T extends Element>(threshold = 0.2) {
  const ref = useRef<T | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === "undefined") { setSeen(true); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [seen, threshold]);
  return { ref, seen };
}

/** Counts from 0 to `to` once `go` turns true (the real value renders first and under reduced motion). */
export function useCountUp(to: number, go: boolean, ms = 1600) {
  const [v, setV] = useState(to);
  useEffect(() => {
    if (!go || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => { const p = Math.min(1, (t - t0) / ms); setV(Math.round(to * (1 - Math.pow(1 - p, 3)))); if (p < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to, go, ms]);
  return v;
}

// ---------------------------------------------------------------- icons

export const IconPerson = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21c1-4.5 4.2-7 8-7s7 2.5 8 7" /></svg>
);
export const IconChevron = ({ open }: { open?: boolean }) => (
  <svg className={`chev${open ? " open" : ""}`} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
);
export const IconArrow = ({ left }: { left?: boolean }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" style={left ? { transform: "scaleX(-1)" } : undefined}><path d="M5 12h14M13 6l6 6-6 6" /></svg>
);

// ---------------------------------------------------------------- app chrome

const NAV = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/creators", label: "Creators" },
  { href: "/verify", label: "Verify" },
  { href: "/#how", label: "How it works" },
];

export function ConnectButtons({ kind = "k-lime", shape = "pill" }: { kind?: string; shape?: "pill" | "btn" }) {
  const { connect, connectors, isPending, error } = useConnect();
  return (
    <span className="row">
      {connectors.map((c) => (
        <button key={c.uid} type="button" className={`${shape} ${kind}`} data-testid={`connect-${c.type}`} disabled={isPending} onClick={() => connect({ connector: c })}>
          {isPending ? "Connecting…" : c.type === "walletConnect" ? "WalletConnect" : c.name === "Injected" ? "Connect wallet" : `Connect ${c.name}`}
        </button>
      ))}
      {error && <span className="err">{error.message.split("\n")[0]}</span>}
    </span>
  );
}

function AccountMenu() {
  const { address, isConnected, signOut, miniPay } = useFaceprintAccount();
  const role = useRole();
  const path = usePathname();
  const router = useRouter();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  if (!isConnected || !address) return <ConnectButtons kind="k-lime" />;
  const me = profileOf(address);
  const go = (r: Role) => router.push(r === "brand" ? "/dashboard?role=brand" : "/dashboard");
  const onDash = path === "/dashboard";
  return (
    <span className="acct">
      <span className="who">
        {me ? <span className="av img" aria-hidden="true">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={me.face} alt="" /></span> : <span className="av" aria-hidden="true">{address.slice(2, 3).toUpperCase()}</span>}
        <span>
          <div className="name" data-testid="account" title={address}>{me?.name ?? short(address)}</div>
          <div className="role">{role === "brand" && onDash ? "Brand workspace" : "Creator profile"}</div>
        </span>
      </span>
      <span className="seg" role="tablist" aria-label="Which side of this account">
        <button type="button" role="tab" aria-selected={onDash && role === "creator"} className={onDash && role === "creator" ? "on" : ""} data-testid="tab-creator" onClick={() => go("creator")}>Creator</button>
        <button type="button" role="tab" aria-selected={onDash && role === "brand"} className={onDash && role === "brand" ? "on" : ""} data-testid="tab-brand" onClick={() => go("brand")}>Brand</button>
      </span>
      {!miniPay && <button type="button" className="linkbtn" onClick={() => { signOut(); router.push("/"); }}>Sign out</button>}
    </span>
  );
}

export function AppHeader() {
  const path = usePathname();
  return (
    <header className="apphead on-dark">
      <div className="in">
        <a href="/" className="home" aria-label="Faceprint home"><IconPerson /></a>
        <nav aria-label="App">
          {NAV.map((n) => <a key={n.href} href={n.href} aria-current={path === n.href ? "page" : undefined}>{n.label}</a>)}
          <span className="netchip" data-testid="network" style={{ alignSelf: "center" }}>{NET_LABEL}</span>
        </nav>
        <Suspense fallback={null}><AccountMenu /></Suspense>
      </div>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="foot on-dark">
      <div className="in">
        <div className="top">
          <h2>THE FUTURE OF YOUR<br />FACE IS YOURS</h2>
          <div className="links">
            <span className="w">License your face to AI. Paid per render, revocable any time.</span>
            <span>Licences, consent and receipts on {NET_LABEL}</span>
            <a href="/#how">How it works</a>
          </div>
        </div>
        <div className="bot">
          <span><a href="/#how">How it works</a><a href="/creators">Creators</a><a href="/dashboard">Dashboard</a><a href="/verify">Verify</a></span>
          <span>Faceprint · {CHAIN_NAME === "celo" ? "Celo mainnet" : "Celo Sepolia demo"} · synthetic creators are labelled</span>
        </div>
      </div>
    </footer>
  );
}

/** Every app page: dark header, then the off-white ground. */
export function AppShell({ children, narrow }: { children: ReactNode; narrow?: boolean }) {
  return (
    <>
      <AppHeader />
      <main id="main" className="app">
        <div className={`page${narrow ? " narrow" : ""}`}>{children}</div>
      </main>
      <Footer />
    </>
  );
}
