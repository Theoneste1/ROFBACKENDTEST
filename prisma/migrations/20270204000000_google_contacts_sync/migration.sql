-- Google Contacts sync (owner 2026-12-14): the connection to the owner's Google Workspace account (encrypted refresh
-- token), synchronisation runs and their proposals (dry run). Additive only: 4 enums, 3 new tables; no existing table changes.
-- CreateEnum
CREATE TYPE "GoogleContactsConnectionStatus" AS ENUM ('NOT_CONNECTED', 'CONNECTED', 'NEEDS_RECONNECT');

-- CreateEnum
CREATE TYPE "GoogleContactsRunKind" AS ENUM ('DRY_RUN', 'APPLY');

-- CreateEnum
CREATE TYPE "GoogleContactsRunStatus" AS ENUM ('RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "GoogleContactsAction" AS ENUM ('CREATE', 'RENAME', 'NONE', 'REVIEW', 'SKIP');

-- CreateTable
CREATE TABLE "GoogleContactsConnection" (
    "id" TEXT NOT NULL,
    "status" "GoogleContactsConnectionStatus" NOT NULL DEFAULT 'NOT_CONNECTED',
    "googleAccountEmail" TEXT,
    "googleAccountId" TEXT,
    "scopes" TEXT,
    "refreshTokenEncrypted" TEXT,
    "connectedById" TEXT,
    "connectedAt" TIMESTAMP(3),
    "pendingStateHash" TEXT,
    "pendingVerifierEncrypted" TEXT,
    "pendingById" TEXT,
    "pendingExpiresAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleContactsConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleContactsRun" (
    "id" TEXT NOT NULL,
    "kind" "GoogleContactsRunKind" NOT NULL,
    "status" "GoogleContactsRunStatus" NOT NULL DEFAULT 'RUNNING',
    "googleAccountEmail" TEXT NOT NULL,
    "startedById" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "counts" JSONB,
    "error" TEXT,

    CONSTRAINT "GoogleContactsRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleContactsProposal" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "schoolKey" TEXT NOT NULL,
    "schoolName" TEXT NOT NULL,
    "registrationId" TEXT,
    "label" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "sources" TEXT[],
    "targetName" TEXT NOT NULL,
    "action" "GoogleContactsAction" NOT NULL,
    "reason" TEXT NOT NULL,
    "detail" TEXT,
    "googleResourceName" TEXT,
    "googleCurrentName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleContactsProposal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GoogleContactsConnection_pendingStateHash_key" ON "GoogleContactsConnection"("pendingStateHash");

-- CreateIndex
CREATE INDEX "GoogleContactsRun_kind_startedAt_idx" ON "GoogleContactsRun"("kind", "startedAt");

-- CreateIndex
CREATE INDEX "GoogleContactsProposal_runId_action_idx" ON "GoogleContactsProposal"("runId", "action");

-- CreateIndex
CREATE INDEX "GoogleContactsProposal_runId_schoolKey_idx" ON "GoogleContactsProposal"("runId", "schoolKey");

-- AddForeignKey
ALTER TABLE "GoogleContactsConnection" ADD CONSTRAINT "GoogleContactsConnection_connectedById_fkey" FOREIGN KEY ("connectedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleContactsRun" ADD CONSTRAINT "GoogleContactsRun_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleContactsProposal" ADD CONSTRAINT "GoogleContactsProposal_runId_fkey" FOREIGN KEY ("runId") REFERENCES "GoogleContactsRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

