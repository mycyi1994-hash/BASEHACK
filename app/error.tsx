"use client";

/* A fresh document navigation also clears an errored client tree. */
/* eslint-disable @next/next/no-html-link-for-pages */

import { ProductShell } from "./product-ui/ProductShell";

export default function PageError({ reset }: { error: Error; reset: () => void }) {
  return <ProductShell><section className="grb-unavailable-page"><span className="grb-badge">Page unavailable</span><h1>Let’s try that again.</h1><p>This page couldn’t be loaded. Retry the page or return to markets.</p><div><button className="grb-button" onClick={reset}>Try again</button><a className="grb-button is-secondary" href="/">Back to markets</a></div></section></ProductShell>;
}
