import { redirect } from "next/navigation";

// The earlier GRBCORE test share ledger is retired from the public site: activity is the market's.
export default function TransactionPage() { redirect("/products/mag7#activity"); }
