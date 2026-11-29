/**
 * Head Coach marking (owner 2026-11-29): Head Coaches mark the subjects they head, but nobody decides on their own marking.
 * A reviewer who marked a paper (first or second marking) or a question (first or second assessment) can never approve,
 * return, choose or adjust it: another Head Coach of the subject or an Administrator does. 403 OWN_MARKING.
 */
import { HttpStatus } from '@nestjs/common';
import { AppError } from '../common/errors/app-error.js';

export function ownMarking(): AppError {
  return new AppError(HttpStatus.FORBIDDEN, 'OWN_MARKING',
    'You marked this yourself, so you cannot approve, return or change it. Ask another Head Coach of the subject or an Administrator to review it.');
}

/** 403 OWN_MARKING when the reviewer is one of the markers. */
export function assertNotOwnMarking(reviewerId: string, markerIds: ReadonlyArray<string | null | undefined>): void {
  if (markerIds.some((m) => m === reviewerId)) throw ownMarking();
}
