// Development-only test policies, told apart from regulatory requirements
// (DEV-001 release 6, pass 18e; owner decision #53: "Clearly distinguish
// Arizona's development-only test policies from actual regulatory
// requirements.").
//
// Presentation only. A policy version recorded as development_only is a test
// value a development or staging database may select; it is never approved,
// never selected in production, and never shown as decided. Every place that
// shows such a version, or text derived from one, uses this wording.

export const DEVELOPMENT_TEST_POLICY =
  "Development test policy — not a regulatory requirement";

// The plural, for a list or a section of them.
export const DEVELOPMENT_TEST_POLICIES =
  "Development test policies — not regulatory requirements";

// The note for the people a test policy's derived text reaches (attorneys
// and clients on a development or staging deployment): attorneys and clients
// can't read which policy version applies, so on such a deployment the
// requirements and amounts shown are said to come from test configuration.
export const DEVELOPMENT_TEST_POLICY_NOTE =
  "Test environment: these come from development test policies, not regulatory requirements.";
