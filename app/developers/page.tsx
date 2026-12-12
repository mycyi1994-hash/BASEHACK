import { headers } from "next/headers";
import { DevelopersPage } from "../product-ui/Ecosystem";
import { siteOrigin } from "@/lib/site";
export const metadata = { title: "Developers & API · Basegate", description: "Read the verified MAG7 NAV from the public API or from Base Sepolia, and embed a badge that verifies it in the browser.", alternates: { canonical: "/developers" } };
export default async function Page() { return <DevelopersPage site={siteOrigin(await headers())} />; }
