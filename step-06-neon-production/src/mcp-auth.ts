import { createResourceServerChallenge } from "@better-auth/oauth-provider";
import { type AuthInfo, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/server";
import { APIError } from "better-auth/api";
import { createDpopReplayStore, parseAccessTokenAuthorization, requestToResourceInput, verifyAccessTokenRequest } from "better-auth/oauth2";
import { z } from "zod";
import { type AuthSettings, createAuth, issuerFor, resourceFor, salesScope, salesWriteScope, stockroomName } from "./auth";
import { findMembership, sessionIsActive } from "./company";

const accessClaims = z.object({
  sub: z.string().min(1),
  sid: z.string().min(1),
  org_id: z.string().min(1),
  client_id: z.string().min(1),
  exp: z.number().int(),
  scope: z.string().min(1),
});

export function protectedMetadata(origin: string) {
  return {
    resource: resourceFor(origin),
    authorization_servers: [issuerFor(origin)],
    scopes_supported: [salesScope, salesWriteScope],
    bearer_methods_supported: ["header"],
    resource_name: stockroomName,
  };
}

function challenge(request: Request, resource: string, scopes: string[], error: unknown) {
  const failure = createResourceServerChallenge(error, resource, { request, challengeScopes: scopes });
  if (!failure) return new Response("Authentication unavailable", { status: 503 });
  const headers = new Headers(failure.headers);
  headers.set("Cache-Control", "no-store");
  // Use an HTTP challenge before the MCP protocol handler processes the body.
  return Response.json(failure.body, { status: failure.statusCode, headers });
}

export async function authenticateMcp(request: Request, auth: ReturnType<typeof createAuth>, settings: AuthSettings, requiredScopes: string[]) {
  const resource = resourceFor(settings.origin);
  const input = requestToResourceInput(request);
  const authorization = parseAccessTokenAuthorization(input.authorizationHeader);
  if (!authorization) return challenge(request, resource, requiredScopes, new APIError("UNAUTHORIZED"));

  const context = await auth.$context;
  let claims: z.infer<typeof accessClaims>;
  try {
    const verified = await verifyAccessTokenRequest(input, {
      jwksFetch: () => auth.api.getJwks(),
      verifyOptions: {
        issuer: issuerFor(settings.origin), audience: resource, typ: "at+jwt", requiredClaims: ["sub", "exp"],
      },
      requiredScopes,
      dpop: { replayStore: createDpopReplayStore(context) },
    });
    const parsed = accessClaims.safeParse(verified);
    if (!parsed.success) throw new APIError("UNAUTHORIZED", { error: "invalid_token" });
    claims = parsed.data;
  } catch (error) {
    return challenge(request, resource, requiredScopes, error);
  }

  if (!(await sessionIsActive(settings.db, claims.sid, claims.sub, claims.org_id))) {
    return challenge(request, resource, requiredScopes, new APIError("UNAUTHORIZED", { error: "invalid_token" }));
  }
  const identity = await findMembership(settings.db, claims.sub, claims.org_id);
  if (!identity) return Response.json({ error: "forbidden", message: "Company membership is no longer active." }, {
    status: 403, headers: { "Cache-Control": "no-store" },
  });

  return {
    token: authorization.token,
    clientId: claims.client_id,
    scopes: claims.scope.split(" "),
    expiresAt: claims.exp,
    resource: new URL(resource),
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(new URL(resource)),
    extra: identity,
  } satisfies AuthInfo;
}
