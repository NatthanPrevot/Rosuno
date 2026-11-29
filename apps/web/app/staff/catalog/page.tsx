// Practice-area catalog (MVP-001 S1).
//
// Rendered on the server for every request. A fresh staff identity and the
// database's own capability predicate decide access: the catalog needs the
// jurisdiction-configuration capability for all jurisdictions, exactly as its
// row policy and its functions do. Practice areas are listed one page at a
// time, by code. The one query value read, page, only asks which page to
// show; the server checks it.
//
// DEV-001: the owner's UI/UX design (Staff.dc.html, Platform › Marketplace,
// practice areas): the design's list, each row holding its activity form,
// then the pager and the creation form. DEV-001 pass 6: each listed area's
// subcategories (pass 5), with their on/off and approval changes and the
// creation form, in one disclosure per area. DEV-001 pass 7 (PASS6-SPEC
// §1.3, J-5): each listed area's home page text (the summary and example
// situations the home page's legal-issue explorer shows), one disclosure per
// area, saved through the audited staff change; nothing is pre-filled
// beyond what was saved.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolveCatalog } from "../../../src/application/staff-configuration.ts";
import { STAFF_CONFIGURATION_SOURCES } from "../../../src/infrastructure/staff/staff-configuration-adapter.ts";
import { Disclosure, Stack } from "../../../src/presentation/design-system.tsx";
import {
  ActionCell,
  Cell,
  Empty,
  ListBox,
  ListRow,
  Panel,
  PillCell,
} from "../../../src/presentation/staff-workspace.tsx";
import { requireSteppedUp } from "../../account/gate.ts";
import { PagerLinks, refusalPage, StaffFrame } from "../frame.tsx";
import {
  CreatePracticeAreaForm,
  CreateSubcategoryForm,
  PracticeAreaActivityForm,
  PresentationForm,
  SubcategoryChangeForm,
} from "./forms.tsx";

export const metadata: Metadata = {
  title: "Practice-area catalog",
  robots: { index: false, follow: false },
};

const COLUMNS = ["Practice area", "Status", "Change"] as const;
const SUBCATEGORY_COLUMNS = [
  "Subcategory",
  "Status",
  "Approval",
  "Change",
] as const;

export default async function CatalogPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly page?: string | string[] }>;
}) {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  await requireSteppedUp("staff", "/staff/catalog");
  const { page } = await searchParams;
  const view = await resolveCatalog(STAFF_CONFIGURATION_SOURCES, page);
  if (view.status !== "ready") {
    return refusalPage(view, "/staff/catalog", "Practice-area catalog");
  }
  return (
    <StaffFrame
      title="Marketplace"
      subtitle="Practice areas in the catalog, active or inactive."
    >
      <ListBox label="Practice areas, by code" columns={COLUMNS} sub>
        {view.areas.length === 0 && view.pager.page === 1 ? (
          <Empty title="There are no practice areas yet." />
        ) : null}
        {view.areas.map((area) => (
          <ListRow key={area.id} columns={3} sub>
            <Cell label="Practice area" strong>
              {area.name}
            </Cell>
            <Cell label="">{area.code}</Cell>
            <PillCell label="Status" tone={area.active ? "success" : "neutral"}>
              {area.active ? "Active" : "Inactive"}
            </PillCell>
            <ActionCell>
              <PracticeAreaActivityForm area={area.id} active={area.active} />
            </ActionCell>
          </ListRow>
        ))}
      </ListBox>
      <PagerLinks
        pager={view.pager}
        base="/staff/catalog"
        noun="practice areas"
        shown={view.areas.length}
      />
      {view.areas.length === 0 ? null : (
        <Panel id="catalog-subcategories-title" title="Subcategories">
          {view.subcategories === null ? (
            <Empty
              title="Subcategories could not be shown right now."
              note="Please try again later."
              small
            />
          ) : (
            <Stack>
              {view.areas.map((area) => {
                const list = view.subcategories?.[area.id] ?? [];
                return (
                  <Disclosure
                    key={area.id}
                    summary={`${area.name}: ${
                      list.length === 1
                        ? "1 subcategory"
                        : `${list.length} subcategories`
                    }`}
                  >
                    <Stack>
                      {list.length === 0 ? null : (
                        <ListBox
                          label={`Subcategories of ${area.name}, by code`}
                          columns={SUBCATEGORY_COLUMNS}
                          sub
                        >
                          {list.map((sub) => (
                            <ListRow key={sub.id} columns={4} sub>
                              <Cell label="Subcategory" strong>
                                {sub.name}
                              </Cell>
                              <Cell label="">{sub.code}</Cell>
                              <PillCell
                                label="Status"
                                tone={sub.active ? "success" : "neutral"}
                              >
                                {sub.active ? "On" : "Off"}
                              </PillCell>
                              <PillCell
                                label="Approval"
                                tone={
                                  sub.approvalRequired
                                    ? "information"
                                    : "neutral"
                                }
                              >
                                {sub.approvalRequired
                                  ? "Approval required"
                                  : "No approval needed"}
                              </PillCell>
                              <ActionCell>
                                <SubcategoryChangeForm
                                  subcategory={sub.id}
                                  updatedAt={sub.updatedAt}
                                  active={sub.active}
                                  approvalRequired={sub.approvalRequired}
                                  change="active"
                                />
                                <SubcategoryChangeForm
                                  subcategory={sub.id}
                                  updatedAt={sub.updatedAt}
                                  active={sub.active}
                                  approvalRequired={sub.approvalRequired}
                                  change="approval"
                                />
                              </ActionCell>
                            </ListRow>
                          ))}
                        </ListBox>
                      )}
                      <CreateSubcategoryForm area={area.id} />
                    </Stack>
                  </Disclosure>
                );
              })}
            </Stack>
          )}
        </Panel>
      )}
      {view.areas.length === 0 ? null : (
        <Panel id="catalog-home-text-title" title="Home page text">
          {view.presentations === null ? (
            <Empty
              title="Home page text could not be shown right now."
              note="Please try again later."
              small
            />
          ) : (
            <Stack>
              {view.areas.map((area) => {
                const text = view.presentations?.[area.id] ?? null;
                const count = text?.examples.length ?? 0;
                return (
                  <Disclosure
                    key={area.id}
                    summary={`${area.name}: ${
                      text === null || (text.summary === null && count === 0)
                        ? "no home page text"
                        : count === 0
                          ? "summary only"
                          : count === 1
                            ? "1 example"
                            : `${count} examples`
                    }`}
                  >
                    <PresentationForm
                      area={area.id}
                      summary={text?.summary ?? null}
                      examples={text?.examples ?? []}
                      updatedAt={text?.updatedAt ?? null}
                    />
                  </Disclosure>
                );
              })}
            </Stack>
          )}
        </Panel>
      )}
      <Panel id="catalog-create-title" title="Add a practice area">
        <Disclosure summary="Add a practice area">
          <CreatePracticeAreaForm />
        </Disclosure>
      </Panel>
    </StaffFrame>
  );
}
