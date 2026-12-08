"use client";

import Lenis from "lenis";
import { useEffect, useRef, useState } from "react";
import { loaderPaths, UNIT, VIEW } from "./cup";
import { HighlightPart, SECTION_COUNT, Stage, Variant } from "./Stage";

const NAME = "Zeezty";
const MIN_LOAD = 1.15; // seconds: long enough to read the cup filling
const LOADER_PX = 220; // size of the loader drawing
const TILT = 14; // degrees the drawing tips when loading is done; the model takes over at this angle
const TILT_MS = 520;
const FADE_MS = 420;
const PATHS = loaderPaths();

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const DETAILS: { key: Exclude<HighlightPart, null>; label: string; value: string }[] = [
  { key: "drinks", label: "Drinks", value: "Chiffon Cake Frost, Cream Frost" },
  { key: "topping", label: "Topping", value: "Chiffon cake crumbs" },
  { key: "served", label: "Served", value: "Cold, blended with ice" },
];

const MENU: { id: Variant; name: string; note: string; token: string }[] = [
  { id: "chiffon", name: "Chiffon Cake Frost", note: "Cream frost under a heap of chiffon cake crumbs.", token: "--pink" },
  { id: "cream", name: "Cream Frost", note: "Cream blended with ice.", token: "--cyan" },
];

const SECTIONS = [
  { href: "#top", label: "Top" },
  { href: "#drink", label: "The drink" },
  { href: "#frosts", label: "Two frosts" },
  { href: "#cold", label: "Finish" },
];

type Phase = "load" | "tilt" | "out";

function Loader({ fillRef, pctRef, phase }: { fillRef: React.Ref<SVGGElement>; pctRef: React.Ref<HTMLSpanElement>; phase: Phase }) {
  // the cup drawn from the same shape as the model, so one turns into the other
  const w = PATHS.strawWidth;
  return (
    <div aria-hidden data-phase={phase} className="loader fixed left-0 top-0 z-50 grid h-lvh w-screen place-items-center bg-cyan">
      <svg
        className="loader-cup"
        width={LOADER_PX}
        height={LOADER_PX}
        viewBox={PATHS.viewBox}
        fill="none"
        style={{ ["--tilt" as string]: `${TILT}deg` }}
      >
        <defs>
          <clipPath id="cup-clip">
            <path d={PATHS.body} />
          </clipPath>
        </defs>
        <path d={PATHS.straw} stroke="var(--white)" strokeWidth={w} strokeLinecap="round" />
        <g clipPath="url(#cup-clip)">
          <g ref={fillRef} style={{ transform: `translateY(${PATHS.fillBottom}px)` }}>
            <path
              className="[animation:wave_1.6s_linear_infinite] [transform-box:fill-box]"
              d="M-40 4 Q-30 0 -20 4 T0 4 T20 4 T40 4 T60 4 T80 4 T100 4 T120 4 V90 H-40 Z"
              fill="var(--white)"
            />
            {[-6, 4, 10, -1].map((x, i) => (
              <circle
                key={i}
                cx={x}
                cy={60}
                r={1.1 + (i % 2) * 0.6}
                fill="var(--cyan)"
                style={{ animation: `bubble ${1.6 + i * 0.35}s ${i * 0.4}s ease-in infinite` }}
              />
            ))}
          </g>
        </g>
        <path d={PATHS.body} stroke="var(--white)" strokeWidth="2.4" strokeLinejoin="round" />
        <path d={PATHS.mound} stroke="var(--white)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div
        className="loader-pct pointer-events-none absolute left-1/2 top-1/2 flex -translate-x-1/2 flex-col items-center gap-1"
        style={{ marginTop: LOADER_PX * 0.42 }}
      >
        <span ref={pctRef} className="num font-mono text-sm text-white">
          0
        </span>
        <span className="font-display text-xs tracking-tight text-white/65">{NAME.toLowerCase()}</span>
      </div>
    </div>
  );
}

export default function Experience() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const fillRef = useRef<SVGGElement>(null);
  const pctRef = useRef<HTMLSpanElement>(null);
  const heroRef = useRef<HTMLElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const coldRef = useRef<HTMLElement>(null);
  const [phase, setPhase] = useState<Phase>("load");
  const [variant, setVariant] = useState<Variant>("chiffon");

  useEffect(() => {
    const canvas = canvasRef.current!;
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    history.scrollRestoration = "manual";
    window.scrollTo(0, 0);

    const lenis = new Lenis({ autoRaf: true, lerp: reducedMotion ? 1 : 0.08, anchors: true });
    lenis.stop(); // no scrolling until the cup has landed

    let stage: Stage | null = null;
    let disposed = false;
    let hasLanded = false;
    const timers: number[] = [];

    const land = () => {
      hasLanded = true;
      heroRef.current?.setAttribute("data-in", "");
      headerRef.current?.setAttribute("data-in", "");
      railRef.current?.setAttribute("data-in", "");
      lenis.start();
    };

    // ---- loading: the cup fills up as the real work finishes ----
    let target = 0.08;
    let shown = 0;
    const t0 = performance.now();
    let lastTick = t0;
    let loadRaf = 0;
    let finishing = false;
    // done: the drawing tips over, fades off the model sitting under it, then the model hops into the ice
    const finish = () => {
      if (finishing) return;
      finishing = true;
      setPhase("tilt");
      const tilt = reducedMotion ? 0 : TILT_MS;
      const fade = reducedMotion ? 0 : FADE_MS;
      timers.push(window.setTimeout(() => setPhase("out"), tilt));
      timers.push(window.setTimeout(() => (stage ? stage.drop() : land()), tilt + fade));
    };
    const tick = () => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - lastTick) / 1000);
      lastTick = now;
      const cap = reducedMotion ? 1 : Math.min(1, (now - t0) / 1000 / MIN_LOAD);
      // steady fill toward what has really loaded, by the clock
      const goal = Math.min(target, cap);
      shown = Math.min(goal, shown + dt * (goal >= 1 ? 1.8 : 1.1));
      const y = PATHS.fillBottom - shown * (PATHS.fillBottom - PATHS.fillTop + 4);
      if (fillRef.current) fillRef.current.style.transform = `translateY(${y}px)`;
      if (pctRef.current) pctRef.current.textContent = String(Math.round(shown * 100));
      if (shown >= 1) finish();
      else loadRaf = requestAnimationFrame(tick);
    };
    loadRaf = requestAnimationFrame(tick);

    const display = css("--font-bricolage");
    const mono = css("--font-plex-mono");
    Promise.all([document.fonts.load(`800 100px ${display}`), document.fonts.load(`500 30px ${mono}`)])
      .catch(() => undefined)
      .then(async () => {
        if (disposed) return;
        target = 0.4;
        try {
          stage = new Stage(canvas, {
            reducedMotion,
            name: NAME.toLowerCase(),
            fonts: { display, mono },
            colors: { white: css("--white"), frost: css("--frost"), pink: css("--pink"), cyan: css("--cyan"), deep: css("--deep") },
            onImpact: land,
          });
          stageRef.current = stage;
          stage.setHandoff((LOADER_PX / VIEW) * UNIT, (TILT * Math.PI) / 180);
          target = 0.7;
          await stage.prepare();
          if (disposed) return;
          stage.start();
          update();
        } catch {
          canvas.style.display = "none"; // no WebGL: the page still reads fine
          stage = null;
          stageRef.current = null;
        }
        target = 1;
      });

    // ---- scroll & footer clearance ----
    const update = () => {
      const h = Math.max(1, window.innerHeight);
      const s = lenis.scroll / h;
      stage?.setScroll(s);
      stage?.setRunning(s < SECTION_COUNT + 0.6);

      if (headerRef.current) {
        // the white closing text only shows once the colour is behind it
        if (coldRef.current) {
          const c = Math.min(1, Math.max(0, (s - (SECTION_COUNT - 1.45)) / 0.3));
          coldRef.current.style.opacity = String(c);
        }
        // over the footer colour the header and the rail turn white
        const onColor = s > SECTION_COUNT - 1.3;
        for (const el of [headerRef.current, railRef.current]) {
          if (!el) continue;
          if (onColor) el.setAttribute("data-on-color", "");
          else el.removeAttribute("data-on-color");
        }
      }

      if (footerRef.current) {
        const footerH = footerRef.current.offsetHeight;
        const extraOverlap = Math.max(0, h - footerRef.current.getBoundingClientRect().top - footerH);
        stage?.setFooterLift(extraOverlap);
      }

      if (railRef.current) {
        const active = Math.min(SECTION_COUNT - 1, Math.max(0, Math.round(s)));
        railRef.current.querySelectorAll<HTMLElement>("[data-dot]").forEach((dot, idx) => {
          dot.setAttribute("data-active", String(idx === active));
        });
      }
    };
    lenis.on("scroll", update);
    window.addEventListener("resize", update);

    // ---- tactile cup pointer interaction ----
    type DragState = { id: number; startX: number; startY: number; lastX: number; moved: boolean; lockedScroll: boolean };
    let drag: DragState | null = null;
    const isInteractiveUI = (targetEl: EventTarget | null) =>
      targetEl instanceof Element && Boolean(targetEl.closest("a, button, header, footer, .frost-card, .frost-pill"));

    const toNdc = (e: PointerEvent): [number, number] => [
      (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1,
      -((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1),
    ];

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (isInteractiveUI(e.target)) return;
      const [nx, ny] = toNdc(e);
      if (!stage?.hitTestCup(nx, ny)) return;
      drag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, lastX: e.clientX, moved: false, lockedScroll: false };
    };

    const onPointerMove = (e: PointerEvent) => {
      const [nx, ny] = toNdc(e);
      stage?.setPointer(nx, ny);

      if (drag && e.pointerId === drag.id) {
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (e.pointerType !== "mouse" && !drag.moved && Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
          drag = null;
          return;
        }
        if (!drag.moved && Math.hypot(dx, dy) > 6 && (e.pointerType === "mouse" || Math.abs(dx) >= Math.abs(dy))) {
          drag.moved = true;
          if (hasLanded) {
            drag.lockedScroll = true;
            lenis.stop();
          }
          stage?.beginDrag();
          document.body.style.cursor = "grabbing";
        }
        if (drag.moved) {
          stage?.dragSpin((e.clientX - drag.lastX) / Math.max(1, window.innerWidth));
        }
        drag.lastX = e.clientX;
      } else if (e.pointerType === "mouse") {
        const overCup = !isInteractiveUI(e.target) && Boolean(stage?.hitTestCup(nx, ny));
        document.body.style.cursor = overCup ? "grab" : "";
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.moved) {
        stage?.endDrag();
        if (drag.lockedScroll && hasLanded) lenis.start();
      } else if (e.type === "pointerup") {
        stage?.pokeCup();
      }
      drag = null;
      document.body.style.cursor = "";
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);

    // sections reveal as they come in
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) e.target.setAttribute("data-in", "");
      },
      { threshold: 0.25 },
    );
    document.querySelectorAll("[data-reveal]").forEach((el) => io.observe(el));

    return () => {
      disposed = true;
      cancelAnimationFrame(loadRaf);
      timers.forEach(clearTimeout);
      io.disconnect();
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("resize", update);
      document.body.style.cursor = "";
      lenis.destroy();
      stage?.dispose();
      stageRef.current = null;
    };
  }, []);

  const chooseVariant = (v: Variant) => {
    setVariant(v);
    stageRef.current?.setVariant(v);
  };

  const h2 = "mt-3 overflow-hidden font-display text-5xl font-extrabold leading-[0.95] tracking-[-0.04em] sm:text-7xl";

  return (
    <>
      {/* stays in the page once faded: removing it mid-fall forces a heavy redraw */}
      <Loader fillRef={fillRef} pctRef={pctRef} phase={phase} />

      <canvas ref={canvasRef} aria-hidden className="fixed inset-0 h-lvh w-screen" />

      <header
        ref={headerRef}
        className="group/hdr fixed inset-x-0 top-0 z-30 bg-transparent transition-colors duration-300 data-[on-color]:text-white"
      >
        <div className="fade mx-auto flex w-full max-w-7xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <a href="#top" className="flex items-center gap-2 font-display text-lg font-extrabold tracking-tight">
            <span aria-hidden className="size-5 rounded-full bg-[radial-gradient(circle,var(--deep)_0_35%,var(--cyan)_36%_62%,var(--pink)_63%)]" />
            {NAME}
          </a>
          <nav
            aria-label="Sections"
            className="hidden items-center gap-6 text-sm text-ink-2 transition-colors group-data-[on-color]/hdr:text-white/85 sm:flex"
          >
            <a href="#drink" className="transition-colors hover:text-ink group-data-[on-color]/hdr:hover:text-white">
              The drink
            </a>
            <a href="#frosts" className="transition-colors hover:text-ink group-data-[on-color]/hdr:hover:text-white">
              Two frosts
            </a>
          </nav>
          <span className="frost-pill rounded-full px-3 py-1 font-mono text-xs text-ink-2 transition-colors">
            Cream frost drinks
          </span>
        </div>
      </header>

      <nav
        ref={railRef}
        aria-label="Scroll progress"
        className="group/rail fixed right-5 top-1/2 z-20 -translate-y-1/2 max-md:hidden"
      >
        <ul className="fade flex flex-col items-center gap-2.5">
          {SECTIONS.map((sec, i) => (
            <li key={sec.href}>
              <a
                href={sec.href}
                aria-label={sec.label}
                className="group flex size-5 items-center justify-center rounded-full"
              >
                <span
                  data-dot=""
                  data-active={i === 0 ? "true" : "false"}
                  className="block w-1.5 rounded-full transition-[height,background-color] duration-300 data-[active=false]:h-1.5 data-[active=true]:h-5 data-[active=false]:bg-ink/25 data-[active=true]:bg-cyan group-hover:bg-ink/60 group-data-[on-color]/rail:data-[active=false]:bg-white/45 group-data-[on-color]/rail:data-[active=true]:bg-white"
                />
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <main className="relative z-10">
        {/* hero: the cup sits in the ice crater below the name */}
        <section id="top" ref={heroRef} className="flex h-svh flex-col px-5 pt-20 sm:px-8 sm:pt-16">
          <div className="mx-auto w-full max-w-7xl">
            <h1
              aria-label={NAME}
              className="flex overflow-hidden font-display text-[clamp(5rem,17vw,15rem)] font-extrabold leading-[0.86] tracking-[-0.055em] text-ink"
            >
              {NAME.split("").map((ch, i) => (
                <span key={i} aria-hidden className="rise" style={{ ["--d" as string]: `${120 + i * 55}ms` }}>
                  {ch}
                </span>
              ))}
            </h1>
            <div className="mt-5 flex flex-col items-start gap-4 sm:mt-8">
              <p
                className="fade max-w-[26ch] text-lg leading-snug sm:text-xl max-sm:rounded-2xl max-sm:border max-sm:border-line/80 max-sm:bg-white/80 max-sm:px-3.5 max-sm:py-2 max-sm:backdrop-blur-md"
                style={{ ["--d" as string]: "520ms" }}
              >
                Chiffon Cake Frost and Cream Frost, served cold.
              </p>
              <a
                href="#drink"
                className="fade frost-pill inline-flex items-center gap-2.5 rounded-full px-3.5 py-1.5 font-mono text-xs text-ink-2 transition-colors hover:text-ink"
                style={{ ["--d" as string]: "680ms" }}
              >
                <span aria-hidden className="scroll-cue-line block h-3 w-px bg-cyan" />
                Scroll
              </a>
            </div>
          </div>
        </section>

        {/* the cup floats to the right with exploded anatomy */}
        <section id="drink" data-reveal className="flex h-svh items-center px-5 sm:px-8 max-md:items-start max-md:pt-20">
          <div className="mx-auto w-full max-w-7xl">
            <div className="frost-card max-w-md rounded-3xl p-6 sm:p-8">
              <p className="fade font-mono text-xs text-ink-2">The drink</p>
              <h2 className={h2}>
                <span className="rise" style={{ ["--d" as string]: "80ms" }}>
                  Served cold.
                </span>
              </h2>
              <dl className="mt-8 border-t border-ink/15">
                {DETAILS.map((row, i) => (
                  <div
                    key={row.key}
                    tabIndex={0}
                    onMouseEnter={() => stageRef.current?.setHighlight(row.key)}
                    onMouseLeave={() => stageRef.current?.setHighlight(null)}
                    onFocus={() => stageRef.current?.setHighlight(row.key)}
                    onBlur={() => stageRef.current?.setHighlight(null)}
                    className="fade -mx-2 flex justify-between gap-6 rounded-lg border-b border-ink/15 px-2 py-3 transition-colors hover:bg-frost/75 focus-visible:bg-frost/75"
                    style={{ ["--d" as string]: `${200 + i * 90}ms` }}
                  >
                    <dt className="text-ink-2">{row.label}</dt>
                    <dd className="text-right">{row.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </section>

        {/* the cup crosses to the left; live chiffon/cream toggle sits right */}
        <section id="frosts" data-reveal className="flex h-svh items-center px-5 sm:px-8 max-md:items-start max-md:pt-20">
          <div className="mx-auto flex w-full max-w-7xl justify-end">
            <div className="frost-card w-full max-w-md rounded-3xl p-6 sm:p-8">
              <div className="fade flex items-center justify-between gap-4 font-mono text-xs text-ink-2">
                <span>The menu</span>
                <span>Select to switch</span>
              </div>
              <h2 className={h2}>
                <span className="rise" style={{ ["--d" as string]: "80ms" }}>
                  Two frosts.
                </span>
              </h2>
              <div className="mt-8 space-y-3">
                {MENU.map((m, i) => {
                  const active = variant === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => chooseVariant(m.id)}
                      className="fade frost-option flex w-full cursor-pointer items-start gap-4 rounded-2xl p-4 text-left"
                      style={{ ["--d" as string]: `${200 + i * 110}ms` }}
                    >
                      <span
                        aria-hidden
                        className="mt-1 size-4 shrink-0 rounded-full transition-transform duration-300"
                        style={{ background: `var(${m.token})`, transform: active ? "scale(1.15)" : "scale(1)" }}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium text-ink">{m.name}</span>
                        <span className="mt-0.5 block text-sm text-ink-2">{m.note}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* the cup comes back to the middle, still turning, as the colour blooms out into the footer */}
        <div className="flex min-h-svh flex-col justify-between text-white">
          <section id="cold" ref={coldRef} data-reveal className="flex flex-1 flex-col items-center px-5 pt-22 text-center sm:px-8 sm:pt-22">
            <p className="fade font-mono text-xs text-white/80">Served cold</p>
            <h2 className="mt-3 overflow-hidden font-display text-5xl font-extrabold leading-[1.05] tracking-[-0.04em] text-white [text-shadow:0_2px_24px_rgb(11_61_145/0.35)] sm:text-7xl">
              <span className="rise" style={{ ["--d" as string]: "60ms" }}>
                Order one cold.
              </span>
            </h2>
          </section>

          <footer ref={footerRef} className="relative border-t border-white/25 px-5 py-6 text-sm text-white/85 sm:px-8">
            <div className="mx-auto flex w-full max-w-7xl justify-between gap-4">
              <span>© 2026 {NAME}</span>
              <a href="#top" className="hover:text-white">
                Back to top
              </a>
            </div>
          </footer>
        </div>
      </main>
    </>
  );
}
