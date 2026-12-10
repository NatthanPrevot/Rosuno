// A version's amounts tried against a chosen listed price (DEV-001). Shown
// only for the policy type that has amounts; display only.

import { feeSetupOf } from "../application/fee-preview.ts";
import { FeePreview } from "./fee-preview.tsx";
import { Block } from "./staff-workspace.tsx";

export function TryAmounts({
  typeCode,
  parameters,
}: {
  readonly typeCode: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}) {
  const setup = typeCode === "fee" ? feeSetupOf(parameters) : null;
  if (setup === null) {
    return null;
  }
  return (
    <Block title="Try a price">
      <FeePreview setup={setup} start="100" />
    </Block>
  );
}
