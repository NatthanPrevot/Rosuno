// The root layout's dialog slot on every other page (DEV-001 release 6,
// pass 17b): nothing, so the profile dialog closes when the visitor moves on
// from it (to the Review, sign-in or any other page) instead of staying open
// over the next page.

export default function NoDialogElsewhere() {
  return null;
}
