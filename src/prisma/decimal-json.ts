/**
 * Marks with up to two decimals (owner 2026-11-29) are numeric(7,2) columns, read by Prisma as Decimal objects. A Decimal
 * serialises to a STRING by default ("7.25"); every API response, export and audit entry carries marks as JSON NUMBERS,
 * as before. Imported once by PrismaService, so it holds wherever the database is used.
 */
import { Prisma } from '../generated/prisma/client.js';

const proto = Prisma.Decimal.prototype as unknown as { toJSON: () => unknown; toString(): string };
proto.toJSON = function toJSON(this: { toString(): string }) {
  return Number(this.toString());
};

export {};
