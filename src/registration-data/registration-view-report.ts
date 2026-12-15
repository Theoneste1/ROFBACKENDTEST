/**
 * A Registration data saved view shared through Reports (owner 2026-12-15: "when I create the report, I should be able
 * to share it with the people"). It is a CustomReport of this source whose `filters` hold { savedFilterId }: it has the
 * Reports' sharing (people, a role, a school's teachers — never students; view / download; expiry; revoke; access log)
 * and it follows the saved view live (its filter, columns and sort). Only its creator and the holders of
 * registrationData.manage manage it; recipients read it, never change it.
 */
export const REGISTRATION_VIEW_SOURCE = 'REGISTRATION_VIEW';

export function linkedViewId(filters: unknown): string | null {
  if (!filters || typeof filters !== 'object' || Array.isArray(filters)) return null;
  const id = (filters as { savedFilterId?: unknown }).savedFilterId;
  return typeof id === 'string' ? id : null;
}
