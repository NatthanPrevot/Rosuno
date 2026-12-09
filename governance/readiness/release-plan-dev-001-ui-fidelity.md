# Consolidated release plan: grant/DEV-001/ui-fidelity

Facts only. Nothing here is executed by the Builder: publication, the pull request, merge, Staging migration
application, deployment and every hosted check are the owner's operations, each on the owner's explicit word.

## 1. Publication

1. Owner word to publish: `git push origin grant/DEV-001/ui-fidelity` (the only form).
2. Owner creates the pull request (capability `E` only) and the designated approver reviews it.
3. Merge order: the PS-A7 timing work is already on owner `main` (PR 123); current owner `main` is merged into this
   branch (re-run the guard self-check after any further merge).

## 2. Staging sequence (reconciled with the PS-A7 activation sequence)

Each step is an owner operation on the owner's word; the Builder applies nothing.

1. PS-A7 step 1 (additive timing configuration), if not yet applied.
2. Deploy the application built from owner `main` plus this branch (it reads the timing view with or without the new
   column).
3. PS-A7 `20261227020000` (participants' timing view cutoff), only after step 2.
4. The owner supplies the jurisdiction timing policy values and records them as configuration per jurisdiction; no
   value is set by the Builder.
5. PS-A7 step 2 gate `20261227030000`: consultations are offered only where the jurisdiction timing configuration
   is complete.
6. The eight migrations below, in version order, with `20261229040000` applied together with `20261229010000`.
7. Hosted verification (section 4). The attorney disclosure switch stays off until counsel approves the wording.

Migrations of this branch (all registered in `governance/migrations/reviewed-migrations.json`, sequence 163 to 170,
`reviewed: false` until the designated human review):

| Version        | Purpose                                                                                            |
| -------------- | -------------------------------------------------------------------------------------------------- |
| 20261228010000 | saved attorneys                                                                                    |
| 20261228020000 | marketplace analytics counts                                                                       |
| 20261228030000 | saved payment methods (provider-managed)                                                           |
| 20261229010000 | booking materials (note, voice memo, documents, attorney disclosure gate)                          |
| 20261229020000 | booking saved card (Checkout customer reference)                                                   |
| 20261229030000 | business analytics (comparison, funnel, retention, trends, finance per currency)                   |
| 20261229040000 | document limits policy, client removal, resource-kind check correction (apply with 20261229010000) |
| 20261229050000 | review reports (append-only), reported-reviews list                                                |

Every new table has row level security on and no API privileges; every function is EXECUTE for `authenticated`
only (the guards for no API role). Each migration was applied to the local disposable database and exercised in
rolled-back transactions (gate chains, ACLs, append-only guards, limits).

## 3. Deployment configuration

No new environment settings. JSON-LD is emitted only where the deployment has a configured public origin.
Documents use the existing private storage bucket and 60-second signed links.

## 4. Hosted verification (after the migrations are applied)

1. Booking (Talk Now and scheduled): add a note, a voice memo, two documents; remove one document; send the request.
2. Staff `/staff/policies`: change the document limits (audited); confirm a new upload respects them.
3. Disclosure switch off: the attorney sees nothing after accepting; on, with the confirmation recorded, the note,
   memo and the remaining document open (each opening audited); the removed document never opens.
4. Saved card (Stripe test mode, owner-authorized): the hosted payment page lists a saved card for a returning
   client; the client confirms explicitly; no card data touches Rosuno.
5. Reviews: a client reviews a completed consultation; staff publish; the attorney reports it; the report appears
   at `/staff/reviews/reported`; a take-down removes it from cards and profile.
6. Analytics `/staff/analytics`: window, path and jurisdiction filters; finance section only for staff holding the
   financial grant; charts and tables agree.
7. Public pages: view source for the Organization/WebSite and attorney Person JSON-LD on a production origin only.

## 5. Not verified locally

Browser-driven authenticated flows (the signed-in pages were checked only for build success and signed-out
response), Stripe hosted behavior (fake transport only), real storage uploads, and every provider operation.

## 6. Decisions waiting on counsel or the owner (none block other engineering)

- Conflict-check requirements, and whether attorneys need party names before accepting a request.
- Wording and version code of the attorney confirmation before opening client materials.
- Document storage ceiling above 1 MB (an infrastructure change, not a setting) and retention of removed documents.
- Off-session or automatic charging of saved cards (separate unresolved policy); consent wording and retention.
- Whether rating and review structured data (AggregateRating, Review) may be published.
- Attorney responses to reviews, retention of review reports, and whether a client is told of a take-down.
- Review display and moderation rules beyond the existing human publication.
