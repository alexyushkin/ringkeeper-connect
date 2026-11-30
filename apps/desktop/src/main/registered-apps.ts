// The sign-in apps Ringkeeper Connect uses with Google, Microsoft, Meta, HubSpot and Asana.
// Every one is the user's own, made in their own developer account and added under "Your own
// apps" (own-apps.ts). Ringkeeper Connect never ships a Google or Microsoft app of its own
// (docs/SPEC.md, "Google and Microsoft OAuth").
import type { RegisteredApp } from "@ringkeeper/gateway";
import { META_RETURN_PAGE } from "../shared/api.js";

export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

/** A Google "Desktop app" client in the user's own Google Cloud project (or a client's). */
export function googleApp(id: string, clientId: string, clientSecret?: string): RegisteredApp {
  return {
    id,
    clientId,
    ...(clientSecret ? { clientSecret } : {}),
    // Without these, Google gives no lasting sign-in (it would expire within the hour);
    // select_account lets each client use a different Google account.
    authParams: { access_type: "offline", prompt: "consent select_account" },
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: GOOGLE_TOKEN_ENDPOINT,
  };
}

export const MICROSOFT_LOGIN = "https://login.microsoftonline.com";

/**
 * A Microsoft "public client" app (no secret: it runs on people's computers) in the user's own
 * Entra directory (or a client's). "common" takes work, school and personal Microsoft accounts.
 */
export function microsoftApp(id: string, clientId: string, tenant = "common", login = MICROSOFT_LOGIN): RegisteredApp {
  return {
    id,
    clientId,
    authorizationEndpoint: `${login}/${tenant}/oauth2/v2.0/authorize`,
    tokenEndpoint: `${login}/${tenant}/oauth2/v2.0/token`,
    authParams: { prompt: "select_account" },
    scopeOnRefresh: true,
  };
}

export const META_GRAPH = "https://graph.facebook.com/v27.0";

/**
 * A Meta app (Facebook Login for Business, with the "Create & manage ads with ads MCP server"
 * use case) the agency made on Meta for Developers. There's no Ringkeeper Connect Meta app:
 * its App secret would have to ship inside every copy, and Meta's secret controls the app.
 * Meta wants the App secret
 * for the token; it gives no way to renew a sign-in, so the first token is swapped for one
 * lasting about 60 days.
 */
export function metaApp(id: string, appId: string, appSecret: string, graph = META_GRAPH, dialog = "https://www.facebook.com/v27.0/dialog/oauth"): RegisteredApp {
  return {
    id,
    clientId: appId,
    clientSecret: appSecret,
    authorizationEndpoint: dialog,
    tokenEndpoint: `${graph}/oauth/access_token`,
    returnPage: META_RETURN_PAGE,
    scopeSeparator: ",",
    tokenByGet: true,
    longLivedExchange: true,
  };
}

/**
 * An app the agency made with a vendor whose own MCP server only lets registered apps in
 * (HubSpot's "MCP connector", an Asana "MCP app"). The server's sign-in addresses come from the
 * server itself; the sign-in comes back through the https page, the one return address the app
 * registers. Asana refuses any permissions it's sent, so none are.
 */
export function mcpServerApp(vendor: "hubspot" | "asana", id: string, clientId: string, clientSecret: string): RegisteredApp {
  return { id, clientId, clientSecret, returnPage: META_RETURN_PAGE, ...(vendor === "asana" ? { noScope: true } : {}) };
}
