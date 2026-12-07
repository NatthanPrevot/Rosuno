// Client accounts (MVP-001 S11 pass 2; MBS section 18.4 "clients"; TA
// sections 18 and 41).
//
// Rendered on the server for every request. The step-up gate comes first
// (aal2); access then needs the global manage_client_accounts grant (the
// database decides again). One page of client accounts, newest first, with
// account metadata and counts only: never intake content, a message, a
// document or a payment detail. The two query values read, state and page,
// only choose the list and the page.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, People › Clients): the
// design's state tabs and list, one row per account opening its record.
//
// DEV-001 release 6 (pass 18d; the owner's direction: searchable directory
// tables): a search by name (one more query value, q). DEV-001 release 6
// staging fixes (the owner's decision of 2026-12-07): the database searches
// the whole list (staff_clients_search, the same gate and page size), and
// the pages of the matches carry the search.

import type { Metadata } from "next";
import { connection } from "next/server";

import {
  ACCOUNT_STATES,
  resolveClients,
} from "../../../src/application/administration-workspace.ts";
import { ADMINISTRATION_SOURCES } from "../../../src/infrastructure/staff/operations-adapter.ts";
import { AppForm, AppLink } from "../../../src/presentation/app-link.tsx";
import {
  ACCOUNT_STATE_LABELS,
  CLIENTS_INTRO,
} from "../../../src/presentation/operations-labels.ts";
import {
  Cell,
  Empty,
  ListBox,
  ListRow,
  PagerRow,
  PillCell,
  TabLinks,
} from "../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { refusalPage, StaffFrame } from "../frame.tsx";
import { LocalTime } from "../../../src/presentation/local-time.tsx";

export const metadata: Metadata = {
  title: "Client accounts",
  robots: { index: false, follow: false },
};

const COLUMNS = [
  "Client",
  "Created",
  "Requests",
  "Consultations",
  "State",
] as const;

export default async function ClientAccountsPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly state?: string | string[];
    readonly page?: string | string[];
    readonly q?: string | string[];
  }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/clients", null, searchParams);
  const { state, page, q } = await searchParams;
  const view = await resolveClients(ADMINISTRATION_SOURCES, state, page, q);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/clients", "Client accounts");
  }
  const clients = view.clients;
  const search = view.search;
  const query = new URLSearchParams();
  if (view.stateFilter !== null) {
    query.set("state", view.stateFilter);
  }
  if (search !== null) {
    query.set("q", search);
  }
  const base = `/staff/clients?${query.size === 0 ? "" : `${query.toString()}&`}`;
  return (
    <StaffFrame
      title="Clients"
      subtitle="Client accounts and their requests."
      lead={<p>{CLIENTS_INTRO}</p>}
      local
    >
      <TabLinks
        label="Client accounts by state"
        links={[
          { href: "/staff/clients", label: "Every state" },
          ...ACCOUNT_STATES.map((entry) => ({
            href: `/staff/clients?state=${entry}`,
            label: ACCOUNT_STATE_LABELS[entry].label,
          })),
        ]}
        current={
          view.stateFilter === null
            ? "/staff/clients"
            : `/staff/clients?state=${view.stateFilter}`
        }
      />
      <AppForm
        className="st-pol-filters"
        action="/staff/clients"
        role="search"
        aria-label="Search clients"
      >
        {view.stateFilter === null ? null : (
          <input type="hidden" name="state" value={view.stateFilter} />
        )}
        <label className="st-pol-filter">
          <span>Search</span>
          <input
            className="inp"
            type="search"
            name="q"
            defaultValue={search ?? ""}
            maxLength={80}
            placeholder="Client name"
          />
        </label>
        <span className="st-pol-filterbtns">
          <button className="btn btn-line btn-sm" type="submit">
            Show
          </button>
          {search === null ? null : (
            <AppLink
              className="btn btn-quiet btn-sm"
              href={
                view.stateFilter === null
                  ? "/staff/clients"
                  : `/staff/clients?state=${view.stateFilter}`
              }
            >
              Clear search
            </AppLink>
          )}
        </span>
      </AppForm>
      {search === null ? null : (
        <p className="st-emd">
          {`Client accounts whose name contains “${search}”, across every page.`}
        </p>
      )}
      {/* DEV-001 release 6 staging fixes (L8): the list's own class, so its
          creation time shows in full. */}
      <div className="st-clients">
        <ListBox label="Client accounts, newest first" columns={COLUMNS}>
          {clients.length === 0 ? (
            <Empty
              title={
                view.pager.page === 1
                  ? search === null
                    ? "There are no client accounts in this list."
                    : "No client account matches the search."
                  : "There are no client accounts on this page."
              }
            />
          ) : (
            clients.map((client) => {
              const label = ACCOUNT_STATE_LABELS[client.state];
              return (
                <ListRow
                  key={client.id}
                  href={`/staff/clients/${client.id}`}
                  columns={5}
                >
                  <Cell label="Client" strong>
                    {client.displayName ?? "No name recorded"}
                  </Cell>
                  <Cell label="Created">
                    <LocalTime at={client.createdAt} />
                  </Cell>
                  <Cell label="Requests">{client.requests}</Cell>
                  <Cell label="Consultations">{client.consultations}</Cell>
                  <PillCell label="State" tone={label.tone}>
                    {label.label}
                  </PillCell>
                </ListRow>
              );
            })
          )}
        </ListBox>
      </div>
      {view.pager.page === 1 && !view.pager.hasNext ? null : (
        <PagerRow
          note={`Page ${view.pager.page} of this list.`}
          previous={
            view.pager.page > 1 ? `${base}page=${view.pager.page - 1}` : null
          }
          next={
            view.pager.hasNext ? `${base}page=${view.pager.page + 1}` : null
          }
        />
      )}
    </StaffFrame>
  );
}
