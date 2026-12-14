import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { activeCompany, findMembership } from "./company.ts";

export const inventoryScope = "inventory:read";
export const inventoryWriteScope = "inventory:write";
export const stockroomName = "Stockroom Inventory";
export const authBasePath = "/api/auth";

export type AuthSettings = { origin: string; secret: string; db: D1Database };

export function issuerFor(origin: string) {
  return `${origin}${authBasePath}`;
}

export function resourceFor(origin: string) {
  return `${origin}/mcp`;
}

export function isLoopback(origin: string) {
  return /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(origin);
}

export function isAllowedCallback(uri: string, origin: string) {
  return uri === "https://chatgpt.com/connector_platform_oauth_redirect" ||
    uri === "https://claude.ai/api/mcp/auth_callback" ||
    (isLoopback(origin) && uri === `${origin}/oauth-test-callback`);
}

export function authOptions({ db, origin, secret }: AuthSettings) {
  return {
    appName: stockroomName,
    baseURL: origin,
    basePath: authBasePath,
    secret,
    database: db,
    trustedOrigins: [origin],
    emailAndPassword: { enabled: true, minPasswordLength: 12 },
    rateLimit: { enabled: !isLoopback(origin), storage: "database" as const },
    plugins: [
      jwt({ jwt: { issuer: issuerFor(origin) }, disableSettingJwtHeader: true }),
      organization({ allowUserToCreateOrganization: false, disableOrganizationDeletion: true }),
      oauthProvider({
        scopes: [inventoryScope, inventoryWriteScope, "offline_access"],
        grantTypes: ["authorization_code", "refresh_token"],
        accessTokenExpiresIn: 600,
        resources: [{ identifier: resourceFor(origin), name: stockroomName, allowedScopes: [inventoryScope, inventoryWriteScope] }],
        clientRegistrationDefaultResources: [resourceFor(origin)],
        loginPage: "/sign-in",
        consentPage: "/consent",
        // The bootcamp clients can use DCR with exact redirect matching and PKCE.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationRequirePKCE: true,
        validateRedirectUri: (uri, registered) => registered.includes(uri) && isAllowedCallback(uri, origin),
        allowInsecureRedirectUri: url => isLoopback(origin) && url.href === `${origin}/oauth-test-callback`,
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ session, user }) => !(await activeCompany(db, session.id, user.id)),
          consentReferenceId: async ({ session, user }) => {
            const company = await activeCompany(db, session.id, user.id);
            if (!company) throw new APIError("FORBIDDEN", { message: "Select a company you belong to." });
            return company.id;
          },
        },
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId || !(await findMembership(db, user.id, referenceId))) {
            throw new APIError("FORBIDDEN", { message: "No current membership for this authorization." });
          }
          return { org_id: referenceId };
        },
      }),
    ],
  };
}

export function createAuth(settings: AuthSettings) {
  return betterAuth(authOptions(settings));
}
