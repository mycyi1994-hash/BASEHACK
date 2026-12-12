import type { Metadata } from "next";
import { redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Proof of NAV · Basegate Index",
  description: "Inspect the last recorded NAV of MAG7 and compare its published composition with the record on Base Sepolia, in your browser.",
};

export default function ProofPage() {
  redirect("/products/mag7/transparency");
}
