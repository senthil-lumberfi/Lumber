/* Holiday decorations for the sign-in screen (visual only, no behaviour).
   To switch the theme off after the season: in App.jsx drop the "xmas" class
   and the <Snow />, <Drift />, <Lights />, <Holly /> and <SeasonNote /> elements. */
import { useEffect, useRef } from "react";

export function Snow() {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !c.getContext || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = c.getContext("2d");
    let W = 0, H = 0, raf = 0;
    const flakes = [];
    const mk = any => ({ x: Math.random() * W, y: any ? Math.random() * H : -10, r: Math.random() * 2.6 + .8, s: Math.random() * .7 + .35, d: Math.random() * Math.PI * 2, o: Math.random() * .5 + .45 });
    function size() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = c.offsetWidth; H = c.offsetHeight; c.width = W * dpr; c.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.round(Math.min(140, W * H / 9000));
      while (flakes.length < n) flakes.push(mk(true));
      flakes.length = n;
    }
    function frame() {
      raf = requestAnimationFrame(frame);
      if (document.hidden) return;
      ctx.clearRect(0, 0, W, H);
      for (const f of flakes) {
        f.d += .01; f.y += f.s; f.x += Math.sin(f.d) * .45;
        if (f.y > H + 5) Object.assign(f, mk(false));
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fillStyle = `rgba(255,255,255,${f.o})`; ctx.fill();
      }
    }
    window.addEventListener("resize", size);
    size(); frame();
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", size); };
  }, []);
  return <canvas id="snow" ref={ref} aria-hidden="true" />;
}

export const Drift = () => <div className="drift" aria-hidden="true" />;

/* String of lights draped over the top edge of the card. */
const WIRE = "#2F3D3B";
const BULBS = [
  [34.8, 24.2, "r"], [61.6, 29.4, "g"], [88.4, 29.4, "y"], [115.2, 24.2, "w"],
  [169.2, 24.2, "r"], [196.4, 29.4, "g"], [223.6, 29.4, "y"], [250.8, 24.2, "w"],
  [304.8, 24.2, "r"], [331.6, 29.4, "g"], [358.4, 29.4, "y"], [385.2, 24.2, "w"],
];
const HOOKS = [8, 142, 278, 412];

export function Lights() {
  return (
    <div className="lights" aria-hidden="true">
      <svg viewBox="0 0 420 48">
        <path d="M8,14 Q75.0,46 142,14 M142,14 Q210.0,46 278,14 M278,14 Q345.0,46 412,14" fill="none" stroke={WIRE} strokeWidth="1.8" strokeLinecap="round" />
        {BULBS.map(([x, y, c]) => (
          <g key={x} className={`bulb ${c}`} transform={`translate(${x},${y})`}>
            <rect x="-2.6" y="0" width="5.2" height="4.5" rx="1" fill={WIRE} />
            <ellipse cx="0" cy="10" rx="4.4" ry="6.4" fill="currentColor" />
            <ellipse cx="-1.4" cy="8" rx="1.2" ry="2" fill="#fff" opacity=".55" />
          </g>
        ))}
        {HOOKS.map(x => (
          <g key={x}>
            <circle cx={x} cy="14" r="3.2" fill={WIRE} />
            <circle cx={x - .8} cy="13.2" r="1" fill="#fff" opacity=".5" />
          </g>
        ))}
      </svg>
    </div>
  );
}

export function Holly() {
  return (
    <svg className="holly" viewBox="0 0 64 64" aria-hidden="true">
      <path d="M30 34c-6-2-10-8-9-15 3 2 6 1 7-2 2 3 5 3 7 1-1 4 1 7 4 8-3 3-5 6-9 8z" fill="#2D7A55" />
      <path d="M34 34c2-6 8-11 15-11-2 3-1 6 2 7-3 2-3 5-1 7-4-1-7 1-8 4-3-3-5-5-8-7z" fill="#40956B" />
      <circle cx="29" cy="37" r="4.5" fill="#D9402B" />
      <circle cx="36" cy="39" r="4.5" fill="#E85D50" />
      <circle cx="31" cy="44" r="4.5" fill="#B8321F" />
      <circle cx="27.5" cy="35.5" r="1.3" fill="#fff" opacity=".7" />
    </svg>
  );
}

export function SeasonNote() {
  return (
    <div className="season-note">
      Thanks for a great year of building together.<br /><b>Here's to a strong 2027.</b>
    </div>
  );
}
