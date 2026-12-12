"use client";

import { useEffect, useRef } from "react";

/**
 * A long document reads as its headings: after the first, each section of the article shows its h2 and
 * opens on a click or Enter. The server sends every word, so without script the document is whole; a link
 * to a heading inside a section opens it.
 */
export function DocFolds() {
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const article = marker.current?.closest("article");
    if (!article) return;
    const sections = [...article.querySelectorAll<HTMLElement>(":scope > section")].filter(section => section.querySelector(":scope > h2"));
    const cleanups: (() => void)[] = [];
    sections.slice(1).forEach(section => {
      const heading = section.querySelector<HTMLElement>(":scope > h2")!;
      const set = (open: boolean) => { section.classList.toggle("is-closed", !open); heading.setAttribute("aria-expanded", String(open)); };
      section.classList.add("bg-doc-fold");
      heading.setAttribute("role", "button");
      heading.tabIndex = 0;
      const target = location.hash.length > 1 ? location.hash.slice(1) : null;
      set(Boolean(target && (section.id === target || section.querySelector(`[id="${CSS.escape(target)}"]`))));
      const toggle = () => set(section.classList.contains("is-closed"));
      const key = (event: KeyboardEvent) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); } };
      heading.addEventListener("click", toggle);
      heading.addEventListener("keydown", key);
      cleanups.push(() => { heading.removeEventListener("click", toggle); heading.removeEventListener("keydown", key); section.classList.remove("bg-doc-fold", "is-closed"); });
    });
    return () => cleanups.forEach(cleanup => cleanup());
  }, []);
  return <span ref={marker} hidden />;
}
