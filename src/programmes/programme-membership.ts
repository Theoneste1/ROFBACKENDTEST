/**
 * Default programme membership for new accounts (plan §7.3; decision K6).
 *
 * Every new STUDENT and every new or approved MENTOR (Coach) gets a MANUAL
 * membership in Mathematics (the programme with code MATHEMATICS), written in
 * the same transaction as the account (no half state). Without a Mathematics
 * programme nothing is added. Other roles get none here.
 *
 * G3 (Test Management plan, owner-approved 2026-11-19): the rule used to require
 * that Mathematics be the ONLY programme. Test Management adds the Physics and
 * Computing subjects (migration 20261220000100_tests_core), so the default is now
 * looked up by code: other programmes never stop it, and nobody is put into
 * Physics or Computing by default (choosing those stays an Administrator's or a
 * Head Coach's decision).
 *
 * Membership grants no access: student access stays division-based and coach
 * access MentorAssignment-based. Idempotent: an existing (user, programme) row
 * is left exactly as it is (an ended membership is not revived).
 */
import type { Prisma } from '../generated/prisma/client.js';

const MEMBER_ROLES = ['STUDENT', 'MENTOR'];
/** The default programme of new students and coaches (looked up by code, whatever other programmes exist). */
export const DEFAULT_PROGRAMME_CODE = 'MATHEMATICS';

export async function ensureDefaultMembership(
  tx: Prisma.TransactionClient,
  user: { id: string; role: string },
  addedById: string | null,
): Promise<{ disciplineId: string } | null> {
  if (user.role === 'ROF_STAFF') { await ensureRofStaffMemberships(tx, user.id, addedById); return null; }
  if (!MEMBER_ROLES.includes(user.role)) return null;
  const mathematics = await tx.discipline.findUnique({ where: { code: DEFAULT_PROGRAMME_CODE }, select: { id: true } });
  if (!mathematics) return null;
  const disciplineId = mathematics.id;
  await tx.programmeMembership.upsert({
    where:  { userId_disciplineId: { userId: user.id, disciplineId } },
    create: { userId: user.id, disciplineId, source: 'MANUAL', addedById },
    update: {},
  });
  return { disciplineId };
}

/**
 * ROF Staff (owner 2026-12-03): a Head Coach of every programme. Gives the account an active membership of every
 * programme (reviving an ended one), so every Head Coach rule applies to them in every Olympiad. Called when the role
 * is given (creation, invitation, role change); AccessService.headedProgrammes also counts every programme for them,
 * so a programme added later is covered at once. Returns the programmes added or revived.
 */
export async function ensureRofStaffMemberships(tx: Prisma.TransactionClient, userId: string, addedById: string | null): Promise<string[]> {
  const [programmes, current] = await Promise.all([
    tx.discipline.findMany({ select: { id: true } }),
    tx.programmeMembership.findMany({ where: { userId, isActive: true }, select: { disciplineId: true } }),
  ]);
  const have = new Set(current.map((m) => m.disciplineId));
  const missing = programmes.map((d) => d.id).filter((id) => !have.has(id));
  for (const disciplineId of missing) {
    await tx.programmeMembership.upsert({
      where:  { userId_disciplineId: { userId, disciplineId } },
      create: { userId, disciplineId, source: 'MANUAL', addedById },
      update: { isActive: true, endedAt: null, endedById: null, addedById },
    });
  }
  return missing;
}
