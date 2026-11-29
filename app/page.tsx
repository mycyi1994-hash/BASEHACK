import { redirect } from "next/navigation";
import { ProductShell } from "./product-ui/ProductShell";
import { HomeScreen } from "./product-ui/Home";

export default async function Home({ searchParams }: {
  searchParams: Promise<{ app?: string | string[] }>;
}) {
  const { app } = await searchParams;
  if (app === "select") redirect("/products/mag7");
  if (app === "portfolio") redirect("/portfolio");
  return <ProductShell><HomeScreen /></ProductShell>;
}
