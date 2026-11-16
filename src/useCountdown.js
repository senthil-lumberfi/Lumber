import { useEffect, useState } from "react";

/* Whole seconds remaining until `targetMs` (epoch ms). 0 when passed or unset. */
export function useCountdown(targetMs) {
  const calc = () => (targetMs ? Math.max(0, Math.ceil((targetMs - Date.now()) / 1000)) : 0);
  const [left, setLeft] = useState(calc);

  useEffect(() => {
    setLeft(calc());
    if (!targetMs) return undefined;
    const id = setInterval(() => {
      const v = calc();
      setLeft(v);
      if (v <= 0) clearInterval(id);
    }, 250);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetMs]);

  return left;
}

export const mmss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
