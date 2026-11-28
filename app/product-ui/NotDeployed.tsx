import { NOT_DEPLOYED } from "@/lib/deployment";
import { Icon } from "./Icons";

/** The honest state of a view whose contracts are not on the settlement chain yet. */
export function NotDeployedNotice({ what }: { what: string }) {
  return <div className="grb-data-notice" role="status"><Icon name="info" /><span>{what}: {NOT_DEPLOYED}.</span></div>;
}

/** A page whose contracts are not deployed: its title, what it is for, and that state. */
export function NotDeployedScreen({ title, intro, what }: { title: string; intro: string; what: string }) {
  return <><div className="grb-page-heading"><div><h1>{title}</h1><p>{intro}</p></div></div><NotDeployedNotice what={what} /></>;
}
