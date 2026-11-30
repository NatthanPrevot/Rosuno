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

import { usePathname } from "next/navigation";

import { Countdown } from "./countdown.tsx";
import { LiveRefresh } from "./live-refresh.tsx";

export type TalkNowBarRequest = {
  readonly attorneyFirstName: string | null;
  readonly responseDeadline: string;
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
  serverNow,
}: {
  readonly request: TalkNowBarRequest | null;
  readonly serverNow: number;
}) {
  const pathname = usePathname();
  if (request === null || !showsTalkNowBar(pathname)) {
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
        <a className="btn btn-ink btn-sm l-mlauto" href={request.href}>
          Return to waiting room
        </a>
      </div>
      <LiveRefresh seconds={TALK_NOW_BAR_REFRESH_SECONDS} />
    </div>
  );
}
