// Services that Ringkeeper Connect signs in to through an app of the user's own, set up once
// under "Your own apps": a client ID for one of their addresses goes there, not on a connection.
// Pure, so the window can use it too.

const OWN_APP_HOSTS: Record<string, string[]> = {
  Google: ["google.com", "googleapis.com"],
  Microsoft: ["microsoft.com", "microsoftonline.com", "office.com", "office365.com", "live.com"],
  Meta: ["facebook.com", "instagram.com", "threads.com", "threads.net", "meta.com", "whatsapp.com"],
  HubSpot: ["hubspot.com", "hubapi.com"],
  Asana: ["asana.com"],
};

/** "Google", "HubSpot"…, when this address belongs to a service that signs in through "Your own apps". */
export function ownAppsService(address: string): string | undefined {
  let host: string;
  try {
    host = new URL(address.trim()).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return undefined;
  }
  return Object.entries(OWN_APP_HOSTS).find(([, hosts]) => hosts.some((h) => host === h || host.endsWith(`.${h}`)))?.[0];
}

/** What to do instead of filling in a client ID for one of those addresses. */
export function useOwnAppsInstead(service: string): string {
  return `${service} signs in through an app of your own. Set it up under "Your own apps" in the sidebar, then add ${service} from "Add a tool".`;
}
