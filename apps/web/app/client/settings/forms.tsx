"use client";

// The client's time zone chooser (DEV-001 release 6 staging fixes, P4; the
// owner's decision on time zones: the browser's zone is the default and
// stays editable). It posts only the chosen zone to the client's own time
// zone action; the database records and audits it.

import { ZoneChooser } from "../../../src/presentation/preference-forms.tsx";
import { chooseClientZoneAction } from "./actions.ts";

export function ClientZoneForm({
  current,
  zones,
}: {
  readonly current: string | null;
  readonly zones: readonly string[];
}) {
  return (
    <ZoneChooser
      action={chooseClientZoneAction}
      current={current}
      zones={zones}
    />
  );
}
