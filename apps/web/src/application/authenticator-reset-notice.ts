// Whether the signed-in attorney's authenticator was reset by staff (DEV-001
// release 6, pass 18c; owner decision #40, DEC-20261205-AUTHENTICATOR-RESET).
//
// After a staff-assisted reset the attorney's account keeps its enrolment
// marker, so every page that needs two-step sign-in sends them to set up a
// new authenticator; this read only lets that page say why ("Set up your new
// authenticator"). The database answers for the caller's own session only
// (account_authenticator_reset_notice: the latest reset of the caller's own
// active account while it has no verified authenticator, or null). The
// answer is read strictly: a timestamp, or nothing. Anything else, a failure
// or a timeout is nothing: the page then shows the ordinary set-up, and no
// check depends on this read.

import { isTimestamp } from "./professional-records.ts";

// The port: the database function's raw answer (undefined when it failed).
export type ResetNoticeSource = () => Promise<unknown>;

export async function resetNoticeOf(
  source: ResetNoticeSource,
): Promise<string | null> {
  try {
    const answer = await source();
    return isTimestamp(answer) ? answer : null;
  } catch {
    return null;
  }
}
