// Development and Staging test configuration, told apart from real wording
// (DEV-001 release 6, pass 18a; the owner's directive of 2026-12-01: remove
// development terminology from ordinary applicant interfaces while keeping
// clear environment identification and the Staging safeguards, and never
// present an unresolved counsel placeholder as meaningful consent).
//
// Presentation only. A configured text that is an unresolved placeholder
// ("[final text pending counsel]", "[… per … policy]") is never shown as a
// statement to agree to: on Staging or in development it is drawn as a
// marked test acknowledgment, and in Production the requirement it belongs
// to is "Not available yet" (it can't be met, so nothing is sent). A
// configured name that marks itself as test data ("DEV TEST …", "… (test)")
// keeps its name, with the environment marker beside it.

export const PLACEHOLDER = /\[[^\]]*\]/;

// The text is, or holds, an unresolved bracketed placeholder.
export function isPlaceholderText(text: string): boolean {
  return PLACEHOLDER.test(text);
}

const TEST_LABEL = /\bDEV[ _-]?TEST\b|\(test\)/i;

export function isTestLabel(text: string): boolean {
  return TEST_LABEL.test(text);
}

export function TestMarker({
  children = "Test configuration",
}: {
  readonly children?: string;
}) {
  return <span className="tag rz-testmark">{children}</span>;
}

// A configured name, with the marker when it marks itself as test data
// (shown only where the deployment is Staging or development).
export function ConfiguredName({
  name,
  testEnvironment,
}: {
  readonly name: string;
  readonly testEnvironment: boolean;
}) {
  return (
    <>
      {name}
      {testEnvironment && isTestLabel(name) ? (
        <>
          {" "}
          <TestMarker />
        </>
      ) : null}
    </>
  );
}

// The label of a configured acknowledgment: the text itself when it is real
// wording; on Staging or in development a marked test acknowledgment when it
// is a placeholder; null in Production for a placeholder (the requirement is
// then not available yet).
export function acknowledgmentLabelOf(
  text: string,
  testEnvironment: boolean,
): string | null {
  if (!isPlaceholderText(text)) {
    return text;
  }
  return testEnvironment
    ? "Test acknowledgment: the final wording is pending and this confirms nothing beyond testing."
    : null;
}
