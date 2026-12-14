CREATE UNIQUE INDEX "member_organization_user_unique" ON "member" ("organizationId", "userId");

-- Provision once when the account is created, even if someone later removes its membership.
CREATE TRIGGER "user_create_personal_company"
AFTER INSERT ON "user"
BEGIN
  INSERT INTO "organization" ("id", "name", "slug", "createdAt")
  VALUES ('personal-' || NEW."id", 'Personal company', 'personal-' || NEW."id", NEW."createdAt");

  INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
  VALUES ('personal-' || NEW."id", 'personal-' || NEW."id", NEW."id", 'admin', NEW."createdAt");
END;
