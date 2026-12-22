// Published copy of supabase/functions/_shared/offContact.ts from Slop Check's private repository.
// The whole file, unchanged.
// Generated, not edited by hand. Comments may mention planning notes that aren't published.

/**
 * The contact address in every Open Food Facts User-Agent
 * (`SlopCheck/<version> (<contact>)`), as OFF asks. ONE constant, used by the
 * app, every Edge Function and the dev scripts (plans/off-rate-limits.md, D1).
 * A project address, never a personal one.
 */
export const OFF_CONTACT = 'slopcheck.support@gmail.com';

/** The app version in the User-Agent. */
export const OFF_UA_VERSION = '1.0';

/** `SlopCheck/<version> (<contact>)`: the one User-Agent format for OFF. */
export function offUserAgent(version: string = OFF_UA_VERSION, contact: string = OFF_CONTACT): string {
  const c = contact.trim();
  return `SlopCheck/${version}${c ? ` (${c})` : ''}`;
}
