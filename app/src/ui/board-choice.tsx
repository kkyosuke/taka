"use client";

import Script from "next/script";
import { useRef, type ReactNode } from "react";
import "../../public/live/project-choice.css";

export type BoardChoiceAgentIcon = {
  background: string;
  preset?: string;
  svgInner?: string;
  initial?: string;
  imageUrl?: string;
};

declare global {
  interface Window {
    mountBoardChoices(
      root: HTMLElement,
      projects: readonly unknown[],
      optionIcons?: Record<string, BoardChoiceAgentIcon> | null,
    ): void;
  }
}

// Outside the board shell, enhance the same form source with the same script.
// A server-rendered form remains usable if scripting is unavailable.
export function BoardChoice({
  label,
  name,
  agentIcons,
  children,
}: {
  label: string;
  name: string;
  agentIcons?: Record<string, BoardChoiceAgentIcon>;
  children: ReactNode;
}) {
  const root = useRef<HTMLLabelElement>(null);
  return (
    <label ref={root}>
      {label}
      <select name={name} required defaultValue="">{children}</select>
      <Script src="/live/project-choice.js" onReady={() => {
        if (root.current) window.mountBoardChoices(root.current, [], agentIcons ?? null);
      }} />
    </label>
  );
}
