// DEV-001 release 6 staging fixes, phase P2: the reference consultation's
// room stage for one participant (the reference's rv, MAIN:4789-4905): one
// status line and one next action, the one deadline as the design's panel,
// the flag once Rosuno's review case exists, the recovery steps and the
// completion summary. Display only; every command goes to the participant's
// own server action and the server decides again.

import type { RoomCopy } from "./consultation-timing-labels.ts";
import { DeadlinePanel } from "./deadline-panel.tsx";
import { LocalTime } from "./local-time.tsx";
import { RichText } from "./rich-text.tsx";
import {
  StageActions,
  TimingPanel,
  type TimingAction,
} from "./timing-controls.tsx";
import { joinOpensSub } from "./consultation-labels.ts";

export function ReferenceStage({
  copy,
  serverNow,
  consultationId,
  action,
  links,
  opensAt,
  startsAt,
}: {
  readonly copy: RoomCopy;
  readonly serverNow: number;
  readonly consultationId: string;
  // The client's commands (the attorney's stage has none).
  readonly action: TimingAction | null;
  readonly links: {
    readonly pick: string;
    readonly find: string;
    readonly tell: string;
  };
  // Scheduled: when the room opens and the start (the "Join opens" panel).
  readonly opensAt: string | null;
  readonly startsAt: string | null;
}) {
  if (copy.phase === "ended") {
    return (
      <div className="stack l-g10 l-mt12" aria-labelledby="ended-title">
        <h3 className="h3" id="ended-title">
          Consultation ended
        </h3>
        {copy.endChip === "" ? null : (
          <span className="rz-done-chip">
            <span
              className={
                copy.endChip === "Ended early" ? "pill warning" : "pill muted"
              }
            >
              {copy.endChip}
            </span>
          </span>
        )}
        <p className="sm">
          <RichText text={copy.endedLine} />
        </p>
        <dl className="cux-more">
          {copy.endFacts.map((fact) => (
            <div key={fact.term}>
              <dt>{fact.term}</dt>
              <dd>
                <RichText text={fact.value} />
              </dd>
            </div>
          ))}
        </dl>
        {copy.endNote === "" ? null : (
          <p className="xs subtle">{copy.endNote}</p>
        )}
      </div>
    );
  }
  if (copy.phase === "not_open") {
    if (opensAt === null) {
      return null;
    }
    const minutes =
      startsAt === null
        ? null
        : Math.round((Date.parse(startsAt) - Date.parse(opensAt)) / 60_000);
    return (
      <DeadlinePanel
        id="join-opens"
        title={
          <>
            {"Join opens at "}
            <LocalTime at={opensAt} style="time" />
          </>
        }
        countdownLabel="Opens in"
        deadline={opensAt}
        serverNow={serverNow}
        untilStyle="day-time"
        sub={joinOpensSub(minutes !== null && minutes > 0 ? minutes : null)}
      />
    );
  }
  const has = (text: RoomCopy["title"]) => text.length > 0;
  return (
    <div className="stack l-g10 l-mt12" role="group" aria-labelledby="stage">
      {has(copy.title) ? (
        <h3 className="h4" id="stage">
          <RichText text={copy.title} />
        </h3>
      ) : (
        <span id="stage" hidden>
          Consultation
        </span>
      )}
      {has(copy.sub) ? (
        <p className="body">
          <RichText text={copy.sub} />
        </p>
      ) : null}
      {has(copy.preLine) ? (
        <p className="sm" role="status">
          <RichText text={copy.preLine} />
        </p>
      ) : null}
      {copy.preWarn === "" ? null : (
        <p className="sm rz-warn" role="alert">
          {copy.preWarn}
        </p>
      )}
      {has(copy.line) ? (
        <p className="sm" role="status">
          <RichText text={copy.line} />
        </p>
      ) : null}
      {copy.panel === null ? null : (
        <TimingPanel
          id="timing-deadline"
          panel={copy.panel}
          serverNow={serverNow}
          action={action}
          consultationId={consultationId}
        />
      )}
      {copy.flag === "" ? null : <p className="sm b">{copy.flag}</p>}
      {copy.stepsLabel === "" ? null : (
        <h4 className="h5">{copy.stepsLabel}</h4>
      )}
      {has(copy.note) ? (
        <p className="sm" role="status">
          <RichText text={copy.note} />
        </p>
      ) : null}
      {action === null ? null : (
        <StageActions
          acts={copy.acts}
          action={action}
          consultationId={consultationId}
          links={links}
        />
      )}
    </div>
  );
}
