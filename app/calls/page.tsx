import { redirect } from "next/navigation";

/** The covered call desk moved to the options desk's Calls tab; old links keep working. */
export default function CoveredCallsPage() {
  redirect("/options");
}
