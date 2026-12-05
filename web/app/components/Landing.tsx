"use client";
/**
 * The landing page, the same for everyone (connected or not): lime hero with the headline, an abstract bust and two
 * endless ribbons; the "Built on" strip; the dark benefits block; the four-step accordion; the tilted example cards;
 * the CTA band. No photographs: every figure is an abstract shape.
 */
import { useState } from "react";
import { Footer, IconArrow, IconChevron, useCountUp, useInView } from "./Shell";

const IMG = "/landing";
/** A round avatar from the landing images (AI-generated example faces, no real person). */
function Av({ n, size, ring }: { n: number; size: number; ring?: boolean }) {
  return (
    <span className="av-img" aria-hidden="true" style={{ width: size, height: size, ...(ring ? { borderWidth: 4 } : {}) }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`${IMG}/avatar-${n}.png`} alt="" />
    </span>
  );
}

const RIBBON_A = ["Advertising", "Social", "Editorial", "Product", "Campaigns"];
const RIBBON_B = ["Agents prove a human with Self", "You set the terms", "Paid per render on Celo", "Verify any render"];
const BUILT_ON = ["Celo", "Self Agent ID", "Altana", "x402", "ERC-8004"];

export function Landing() {
  return (
    <>
      <main id="main" className="land">
        <Hero />
        <Benefits />
        <HowItWorks />
        <Examples />
        <Cta />
      </main>
      <Footer />
    </>
  );
}

function Ribbon({ words, dir, cls }: { words: string[]; dir: "l" | "r"; cls: string }) {
  const all = [...words, ...words, ...words, ...words];
  return (
    <div className={`ribbon ${cls}`} aria-hidden="true">
      <div className={`track track-${dir}`}>
        {all.map((w, i) => <span key={i}>{w}<span className="sep">✳</span></span>)}
      </div>
    </div>
  );
}

function Hero() {
  return (
    <section className="hero" data-testid="landing">
      <svg className="waves" aria-hidden="true" viewBox="0 0 1440 900" preserveAspectRatio="none">
        <g fill="none" stroke="#fff" strokeOpacity=".55" strokeWidth="34" strokeLinecap="round">
          <path d="M760 -40 C 940 120, 1180 160, 1500 120" />
          <path d="M820 120 C 1000 260, 1240 300, 1520 260" strokeOpacity=".35" />
          <path d="M-60 560 C 200 470, 420 520, 600 640" strokeOpacity=".3" />
        </g>
      </svg>
      <header className="bar m-drop">
        <a href="/" className="logo">FACEPRINT</a>
        <nav aria-label="Main">
          <a href="#how">How it works</a>
          <a href="/creators">Creators</a>
          <a href="/dashboard?role=brand">For brands</a>
          <a href="/verify">Verify</a>
        </nav>
        <a href="/dashboard" className="pill k-ink" data-testid="open-app">Open the app</a>
      </header>
      <div className="stage">
        <h1 className="headline m-drop"><span className="texture">YOUR FACE</span><br />YOUR TERMS</h1>
        <div className="figure m-rise" aria-hidden="true">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={`${IMG}/hero-cutout.webp`} alt="" /></div>
        <Ribbon words={RIBBON_A} dir="l" cls="a" />
        <Ribbon words={RIBBON_B} dir="r" cls="b" />
      </div>
      <div className="builton">
        <small>Built on</small>
        {BUILT_ON.map((b) => <span key={b}>{b}</span>)}
      </div>
    </section>
  );
}

function Benefits() {
  const { ref, seen } = useInView<HTMLDivElement>();
  const pct = useCountUp(100, seen);
  const c = (k: string) => `${k}${seen ? " in" : ""}`;
  return (
    <section className="benefits on-dark">
      <div ref={ref} className="wrap">
        <h2 className={`d-title ${c("rv")}`}>
          LICENSE FACES,<br />WITH <span className={c("pop")}><span className="toggle grad"><i /><i /></span></span> CONSENT ATTACHED
        </h2>
        <div className="bcards">
          <article className={`bfeature ${c("rv")}`} style={{ transitionDelay: ".1s" }}>
            <span className="toggle outline" aria-hidden="true"><i /><i /></span>
            <div className="deco" aria-hidden="true">
              <span className="a1"><Av n={1} size={86} ring /></span>
              <span className="line" />
              <span className="a2"><Av n={2} size={96} ring /></span>
            </div>
            <span className="tag">For brands</span>
            <h3>AGENTS PROVE A HUMAN. CREATORS SET THE TERMS.</h3>
            <p>
              A brand&apos;s agent signs every request with its Self Agent ID and pays from the brand&apos;s Altana wallet, only inside the session the
              brand granted: two allowed calls, a daily cap and an expiry, revocable in one tap.
            </p>
          </article>
          <div className="bside">
            <article className={`bnum dk ${c("rv")}`} style={{ transitionDelay: ".25s" }}>
              <b>{pct}%</b>
              <span className="l">OF RENDERS CARRY AN ON-CHAIN RECEIPT</span>
              <span className="s">renderHash and promptHash, settled in the FaceprintRegistry. Anyone can verify.</span>
            </article>
            <article className={`bnum lm ${c("rv")}`} style={{ transitionDelay: ".4s" }}>
              <b>0</b>
              <span className="l">RENDERS FOR ANONYMOUS BOTS</span>
              <span className="s">No Self Agent ID, no 402: refused before any price is quoted.</span>
            </article>
          </div>
        </div>
      </div>
    </section>
  );
}

const STEPS = [
  ["SET YOUR TERMS", "A creator sets a price per render, a render cap, the formats, an expiry and what their face is never used for (alcohol, gambling, politics…). One transaction on Celo."],
  ["CONSENT TO YOUR PHOTOS", "Reference photos are signed together with the licence terms in plain English, and stored encrypted. Revoking the licence deletes them."],
  ["AGENTS PROVE A HUMAN AND PAY", "A brand's agent signs with its Self Agent ID (a verified adult behind it), gets a 402 and pays per render from the brand's Altana wallet, inside the session the brand granted."],
  ["EVERY RENDER HAS A RECEIPT", "Each render settles on the FaceprintRegistry with its renderHash. Anyone can verify an ad, and you can revoke any time: renders are refused at once."],
];

function HowItWorks() {
  const [open, setOpen] = useState(0);
  const { ref, seen } = useInView<HTMLDivElement>();
  const c = (k: string) => `${k}${seen ? " in" : ""}`;
  const rows = [
    { n: 3, label: "Advertising licence", dot: "ok", state: "licensed" },
    { n: 4, label: "Social render", dot: "wait", state: "paying" },
    { n: 5, label: "Product licence", dot: "bad", state: "revoked" },
  ];
  return (
    <section id="how" className="how">
      <div ref={ref} className="wrap">
        <h2 className="d-title">
          <span className={c("from-l")} style={{ display: "inline-block" }}>FROM TERMS</span>{" "}
          <span className={c("pop")}><span className="toggle inkt"><i /><i /></span></span>{" "}
          <span className={c("from-r")} style={{ display: "inline-block" }}>TO PAID RENDER</span>
          <br />
          <span className={c("rv")} style={{ display: "inline-block" }}>IN FOUR STEPS</span>
        </h2>
        <div className="cols">
          <ol className="acc">
            {STEPS.map(([t, b], i) => {
              const isOpen = open === i;
              return (
                <li key={t} className={c("rv")} style={{ transitionDelay: `${0.15 + i * 0.12}s` }}>
                  <h3>
                    <button type="button" aria-expanded={isOpen} aria-controls={`step-${i}`} onClick={() => setOpen(isOpen ? -1 : i)}>
                      <span className="no">{i + 1}</span>
                      <span className="ttl">{t}</span>
                      <IconChevron open={isOpen} />
                    </button>
                  </h3>
                  <div id={`step-${i}`} className={`acc-body${isOpen ? " open" : ""}`}><div><p>{b}</p></div></div>
                </li>
              );
            })}
          </ol>
          <div className={`side ${c("rv")}`} style={{ transitionDelay: ".3s" }}>
            <p>Anything outside your terms is refused before a render starts. You choose everything else, and you can revoke a licence in one transaction.</p>
            <div className="cyan">
              {/* eslint-disable-next-line @next/next/no-img-element */}<img className="cover" src={`${IMG}/portrait-cyan.png`} alt="" />
              <div className={`floatlist ${c("from-l")}`} style={{ transitionDelay: ".7s" }}>
                {rows.map((r) => (
                  <span key={r.label}>
                    <Av n={r.n} size={28} />
                    <b>{r.label}</b>
                    <span className="st"><span className={`dot ${r.dot}`} />{r.state}</span>
                  </span>
                ))}
              </div>
            </div>
            <a href="/dashboard" className="pill k-ink" style={{ minHeight: 54 }}>Set your terms</a>
          </div>
        </div>
      </div>
    </section>
  );
}

const EXAMPLES = [
  { photo: "portrait-pink.png", frame: "card-violet.png" },
  { photo: "portrait-glasses.png", frame: "card-ribbons.png" },
  { photo: "portrait-curly.png", frame: "card-sky.png" },
];
const TILTS = ["-7deg", "-3deg", "6deg"];

function Examples() {
  const [shift, setShift] = useState(0);
  const { ref, seen } = useInView<HTMLDivElement>();
  const shown = [0, 1, 2].map((i) => EXAMPLES[(i + shift) % EXAMPLES.length]!);
  return (
    <section className="examples">
      <svg aria-hidden="true" viewBox="0 0 1440 800" preserveAspectRatio="none">
        <g fill="#E2F0F9"><path d="M-100 700 L 500 -100 L 620 -100 L 20 700 Z" /><path d="M600 900 L 1300 -100 L 1380 -100 L 680 900 Z" /></g>
      </svg>
      <div ref={ref} className="exgrid">
        <div className={`exhead rv${seen ? " in" : ""}`}>
          <h2>LICENSE YOUR <Av n={7} size={40} /><br />FACE</h2>
          <span className="arrows">
            <button type="button" aria-label="Previous card" onClick={() => setShift((s) => (s + EXAMPLES.length - 1) % EXAMPLES.length)}><IconArrow left /></button>
            <button type="button" aria-label="Next card" onClick={() => setShift((s) => (s + 1) % EXAMPLES.length)}><IconArrow /></button>
          </span>
        </div>
        {shown.map((ex, i) => (
          <a key={ex.photo} href="/dashboard" className={`excard p${i} card-in${seen ? " in" : ""}`}
            style={{ backgroundImage: `url(${IMG}/${ex.frame})`, backgroundSize: "cover", transform: seen ? `rotate(${TILTS[i]})` : "translateX(160px) rotate(8deg)", transitionDelay: `${0.1 + i * 0.18}s` }}>
            <span className="lbl">EXAMPLE · AI-GENERATED</span>
            <div className="pic">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={`${IMG}/${ex.photo}`} alt="An AI-generated example face, not a real person" /></div>
            <div className="bar">
              <span><b>YOUR FACE HERE</b><small>Licence once, paid per render</small></span>
              <span className="pill k-ink sm" style={{ fontSize: 12 }}>Continue as Creator</span>
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}

function Cta() {
  const { ref, seen } = useInView<HTMLDivElement>();
  return (
    <section className="ctasec">
      <div ref={ref} className="wrapc">
        <div className={`band rv${seen ? " in" : ""}`}>
          <h2>LICENSE YOUR FACE TO AI.<br />YOUR TERMS, PAID PER RENDER.</h2>
          <span className="acts">
            <span className="avstack" aria-hidden="true"><Av n={6} size={44} /><Av n={8} size={44} /><Av n={5} size={44} /></span>
            <a href="/dashboard" className="pill k-outline-dark">License your face</a>
            <a href="/verify" className="pill k-ink">Verify a render</a>
          </span>
        </div>
      </div>
    </section>
  );
}
