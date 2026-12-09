-- Owner 2026-12-09: custom e-mail groups (Administrators' own groups for predefined e-mails). New tables only.
-- CreateTable
CREATE TABLE "EmailGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "description" TEXT,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailGroupMember" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "memberKey" TEXT NOT NULL,
    "name" TEXT,
    "userId" TEXT,
    "addedById" TEXT,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailGroupMember_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EmailGroup_nameKey_key" ON "EmailGroup"("nameKey");

-- CreateIndex
CREATE INDEX "EmailGroupMember_userId_idx" ON "EmailGroupMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "EmailGroupMember_groupId_memberKey_key" ON "EmailGroupMember"("groupId", "memberKey");

-- AddForeignKey
ALTER TABLE "EmailGroupMember" ADD CONSTRAINT "EmailGroupMember_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "EmailGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailGroupMember" ADD CONSTRAINT "EmailGroupMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

