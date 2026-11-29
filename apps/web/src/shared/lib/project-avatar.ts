import type { CSSProperties } from "react";

/** Two projects whose codes start alike ("DEMO", "DEMOTR") must not look alike: letters from the code, colour from the whole code. */
export function projectAvatar(code: string): { text: string; style: CSSProperties } {
  let h = 0;
  for (let i = 0; i < code.length; i++) h = (h * 31 + code.charCodeAt(i)) % 360;
  return {
    text: code.slice(0, 2),
    style: { background: `hsl(${h} 70% 90%)`, color: `hsl(${h} 55% 28%)` },
  };
}
