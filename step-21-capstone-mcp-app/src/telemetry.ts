import { tracing } from "cloudflare:workers";
import type { ForTenant } from "./tenant-db";

export function traceDatabase(forTenant: ForTenant): ForTenant {
  return (operation, mode = "read") => tracing.enterSpan("stockroom.database", span => {
    span.setAttribute("stockroom.db.mode", mode);
    return forTenant(operation, mode);
  });
}
