import { redirect } from "next/navigation";

/** The cash-secured put desk is the options desk's Puts tab. */
export default function PutsPage() {
  redirect("/options/puts");
}
