import { Client } from "pg";
import type { MemberIdentity } from "./company.ts";

export type TenantTransaction = Pick<Client, "query">;
export type ForTenant = <T>(operation: (db: TenantTransaction) => Promise<T>, mode?: "read" | "write" | "snapshot") => Promise<T>;

export function tenantDatabase(connectionString: string | undefined, identity: MemberIdentity): ForTenant {
  return async (operation, mode = "read") => {
    if (!connectionString) throw new Error("The sales database binding is missing.");
    const db = new Client({ connectionString, connectionTimeoutMillis: 8_000 });
    let transactionOpen = false;
    try {
      await db.connect();
      const transaction = { write: "BEGIN", read: "BEGIN READ ONLY", snapshot: "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" };
      await db.query(transaction[mode]);
      transactionOpen = true;
      // The setting belongs to this transaction, even when Hyperdrive reuses the connection.
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [identity.orgId]);
      const result = await operation(db);
      await db.query("COMMIT");
      transactionOpen = false;
      return result;
    } catch (error) {
      if (transactionOpen) await db.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      await db.end().catch(() => undefined);
    }
  };
}
