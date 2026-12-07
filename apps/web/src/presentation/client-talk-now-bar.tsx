"use client";

// The client's persistent Talk Now bar (DEV-001 pass 7; PASS6-SPEC §5, PASS3
// N-C9; the owner's UI/UX design, Main.dc.html tnBar): while one of the
// client's own Talk Now requests waits for the attorney's answer, every
// client page except the request and consultation pages (which show the
// waiting room themselves) carries one sticky line: "Talk Now request to
// {first} · {M:SS} left to respond" with "Return to waiting room".
//
// Display only. The client layout reads the request on the server (the
// client's own open requests, client_requests('open')) and hands over only
// the attorney's first name, the stored response deadline, the server's clock
// reading and the request page's path; the countdown is anchored to that
// reading. While the bar shows and the page is visible, the page asks the
// server for a fresh render every 15 seconds (LiveRefresh), so the bar
// leaves as soon as the request is answered, withdrawn or expired. No
// storage, no fetch, no inline style; the only timers are the countdown's
// and LiveRefresh's own.
//
// DEV-001 pass 8 (the design's C-2 variant): once the attorney accepted the
// client's Talk Now request and while its Consultation has not ended, the
// same line says "{first} accepted" with "Go to your consultation" (the
// client's own consultation page). The layout reads it on the server
// (client_talk_now_consultation) and hands over only the attorney's first
// name and that page's path; a waiting request takes precedence. Nothing
// counts down and nothing refreshes: the line leaves when the Consultation
// ends and a page is next rendered.

import { usePathname } from "next/navigation";

import { AppLink } from "./app-link.tsx";
import { Countdown } from "./countdown.tsx";
import { LiveRefresh } from "./live-refresh.tsx";

export type TalkNowBarRequest = {
  readonly attorneyFirstName: string | null;
  readonly responseDeadline: string;
  readonly href: string;
};

// DEV-001 pass 8: the accepted Talk Now request's consultation page.
export type TalkNowBarAccepted = {
  readonly attorneyFirstName: string | null;
  readonly href: string;
};

// The client pages that already show the request's own waiting room.
export function showsTalkNowBar(pathname: string | null): boolean {
  return !(
    pathname === null ||
    pathname.startsWith("/client/requests/") ||
    pathname.startsWith("/client/consultations/")
  );
}

export const TALK_NOW_BAR_REFRESH_SECONDS = 15;

export function ClientTalkNowBar({
  request,
  accepted = null,
  serverNow,
}: {
  readonly request: TalkNowBarRequest | null;
  readonly accepted?: TalkNowBarAccepted | null;
  readonly serverNow: number;
}) {
  const pathname = usePathname();
  if ((request === null && accepted === null) || !showsTalkNowBar(pathname)) {
    return null;
  }
  if (request === null && accepted !== null) {
    return (
      <div
        className="l-possticky-t0-z39-bgpage-bb1-solid-line"
        data-tn-bar="1"
        role="status"
      >
        <div className="wrap row l-g12-pt10-pb10-fwrwrap">
          <span className="sm l-fw600">
            {`${accepted.attorneyFirstName ?? "Your attorney"} accepted`}
          </span>
          <AppLink className="btn btn-ink btn-sm l-mlauto" href={accepted.href}>
            Go to your consultation
          </AppLink>
        </div>
      </div>
    );
  }
  if (request === null) {
    return null;
  }
  return (
    <div
      className="l-possticky-t0-z39-bgpage-bb1-solid-line"
      data-tn-bar="1"
      role="status"
    >
      <div className="wrap row l-g12-pt10-pb10-fwrwrap">
        <span className="sm l-fw600">
          {`Talk Now request to ${request.attorneyFirstName ?? "your attorney"} · `}
          <Countdown
            until={request.responseDeadline}
            fallback="Waiting for a response"
            ended="Checking…"
            serverNow={serverNow}
          />
          {" left to respond"}
        </span>
        <AppLink className="btn btn-ink btn-sm l-mlauto" href={request.href}>
          Return to waiting room
        </AppLink>
      </div>
      <LiveRefresh seconds={TALK_NOW_BAR_REFRESH_SECONDS} />
    </div>
  );
}
