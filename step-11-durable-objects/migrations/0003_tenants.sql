CREATE TABLE tenants (
  org_id TEXT PRIMARY KEY REFERENCES organization(id) ON DELETE CASCADE,
  tier TEXT NOT NULL DEFAULT 'shared',
  database_binding TEXT NOT NULL DEFAULT 'HYPERDRIVE',
  CHECK ((tier = 'shared' AND database_binding = 'HYPERDRIVE')
      OR (tier = 'enterprise' AND database_binding = 'ENTERPRISE_HYPERDRIVE'))
);

CREATE UNIQUE INDEX tenants_dedicated_binding ON tenants(database_binding) WHERE tier = 'enterprise';

INSERT INTO tenants (org_id) SELECT id FROM organization;

CREATE TRIGGER organization_register_tenant
AFTER INSERT ON organization
BEGIN
  INSERT INTO tenants (org_id) VALUES (NEW.id);
END;
