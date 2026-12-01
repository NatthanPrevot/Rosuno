// Registration entry (DEV-001 release 6, pass 17c1).
//
// A server page: it reads the two query values the form has always read (the
// starting path, path=attorney from For attorneys and Apply to join, and the
// checked booking continuation, rebuilt by selectionContinuationOf), and
// whether this deployment is Staging or development (never Production), and hands
// them to the client form (form.tsx), which keeps every behaviour of the
// registration form: the secure registration action, its fields, fixed
// messages and the neutral "Check your email" panel. Nothing else is read,
// nothing is written, and no identity or destination comes from the query.

import { selectionContinuationOf } from "../../src/application/sign-in-continuation.ts";
import { isPreProductionEnvironment } from "../../src/infrastructure/environment/environment-configuration.ts";
import { SignUpForm } from "./form.tsx";

export default async function SignUpPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly path?: string | string[];
    readonly continuation?: string | string[];
  }>;
}) {
  const query = await searchParams;
  const queryPath = query.path === "attorney" ? "attorney" : "client";
  return (
    <SignUpForm
      key={queryPath}
      initialPath={queryPath}
      continuation={selectionContinuationOf(query.continuation)}
      environmentNote={isPreProductionEnvironment()}
    />
  );
}
