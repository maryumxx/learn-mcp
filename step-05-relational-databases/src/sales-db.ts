import { neon } from "@neondatabase/serverless";
import type { SalesQuery } from "./sales-tools";

export function salesQuery(connection: string | undefined): SalesQuery {
  // Build the HTTP client on demand. Each query carries its own tenant parameter.
  return (statement, parameters) => {
    if (!connection) throw new Error("NEON_URL is not configured.");
    return neon(connection).query(statement, parameters);
  };
}
