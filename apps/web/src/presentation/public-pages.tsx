// The public marketing pages of the owner's UI/UX design (DEV-001 release
// 6, pass 17b2; UIUX-HANDOFF-P2 build_p8: Pages.dc.html "How it works",
// "About", "Help" and "Contact", and ForAttorneys.dc.html), with the copy
// the owner approved in decision register row 37: "Adopt the established
// UI/UX reference marketing copy wherever it is accurate, consistent with
// Rosuno's positioning and supported by actual functionality. Improve
// wording where justified."
//
// Presentation only: fixed text and fixed first-party links, the same for
// everyone; nothing here reads the request or a record. Every statement
// describes something the product does today (the directory's neutral order,
// the Talk Now switch that turns off at sign-out, the scheduled time held
// while the attorney decides, the price shown before sending, the browser
// room without recording or phone dial-in, the attorney's own hours,
// lengths, fees and types, the application review, verification and
// listing). The reference's sample figures, names, ratings, previews marked
// "sample" or "illustrative", its contact form (no support-message service
// exists) and its unsupported or regulated claims are left out; where the
// reference shows a legal, regulatory, fee or payment statement, the design's
// placeholder marks the counsel's text still to come (class "ph"). Nothing
// writes an inline style.

import type { ReactNode } from "react";

import { AppLink } from "./app-link.tsx";
import { FaqList, HelpTopics, type FaqEntry } from "./faq-list.tsx";
import {
  ProfileIllustration,
  PublicNavigation,
  RoomIllustration,
} from "./public-site.tsx";
import { SitePage } from "./site-chrome.tsx";

// A placeholder for the counsel's text the design marks.
function Counsel({ topic }: { readonly topic: string }) {
  return <span className="ph">{`[${topic} — counsel’s text]`}</span>;
}

// The site-pages frame (Pages.dc.html): the site-pages list beside the
// page's article.
function ArticlePage({
  current,
  titleId,
  children,
}: {
  readonly current: string;
  readonly titleId: string;
  readonly children: ReactNode;
}) {
  return (
    <SitePage session="anonymous">
      <div className="wrap l-pt40-pb96">
        <div className="l-dgrid-cols220-mm0-1fr-g64-aistart">
          <PublicNavigation current={current} />
          <article className="l-mw860" aria-labelledby={titleId}>
            {children}
          </article>
        </div>
      </div>
    </SitePage>
  );
}

// ---------------------------------------------------------------------------
// How it works
// ---------------------------------------------------------------------------

export const HOW_STEPS: readonly {
  readonly title: string;
  readonly text: string;
}[] = Object.freeze([
  {
    title: "Describe your matter",
    text: "Use your own words or pick a legal issue, and choose the state where it’s happening. The list then shows attorneys licensed there.",
  },
  {
    title: "Choose an attorney",
    text: "Compare practice areas, consultation types, lengths and fees. The list is sorted by name — it isn’t ranked or sponsored, and you decide.",
  },
  {
    title: "Talk now or pick a time",
    text: "Talk now with an attorney who is available at the moment, or choose an open time on their calendar.",
  },
  {
    title: "Send a request",
    text: "The attorney accepts or declines. A scheduled time is held while they decide, and nothing is booked until they accept.",
  },
  {
    title: "Meet by video or audio",
    text: "Join from your browser — there’s no phone dial-in, and consultations aren’t recorded.",
  },
]);

export function HowItWorksContent() {
  return (
    <ArticlePage current="/how-it-works" titleId="how-title">
      <span className="kicker">How Rosuno works</span>
      <h1 className="h2 l-mt14" id="how-title">
        From a question to a conversation with an attorney.
      </h1>
      <p className="lead l-mt16">
        Rosuno helps you find an attorney and talk by video or audio in your
        browser — now, or at a time you choose.
      </p>
      <ol className="stack rz-pp-steps">
        {HOW_STEPS.map((step, index) => (
          <li className="row rz-pp-step" key={step.title}>
            <span className="num rz-pp-num" aria-hidden="true">
              {index + 1}
            </span>
            <span className="stack rz-pp-step__tx">
              <span className="h4">{step.title}</span>
              <span className="body">{step.text}</span>
            </span>
          </li>
        ))}
      </ol>
      <div className="well rz-pp-well">
        <p className="h4">About fees</p>
        <p className="body rz-pp-well__tx">
          Each attorney sets their own fee for each length. You see the full
          price, and any Rosuno fee that applies, before you send a request.{" "}
          <Counsel topic="fee and payment timing" />
        </p>
      </div>
      <div className="row rz-pp-acts">
        <AppLink className="btn btn-ink" href="/find-an-attorney">
          Find an attorney
        </AppLink>
        <AppLink className="btn btn-line" href="/find-an-attorney/help">
          Help me find an attorney
        </AppLink>
      </div>
    </ArticlePage>
  );
}

// ---------------------------------------------------------------------------
// About
// ---------------------------------------------------------------------------

export const ABOUT_PRINCIPLES: readonly {
  readonly title: string;
  readonly text: string;
}[] = Object.freeze([
  {
    title: "You choose",
    text: "No paid placement and no automatic matching: the list is sorted by name, and you pick the attorney.",
  },
  {
    title: "Attorneys set their terms",
    text: "Each attorney sets their own fees, consultation lengths and hours, and decides on every request.",
  },
  {
    title: "Clear before you commit",
    text: "You see the price before you send, and nothing is booked until the attorney accepts.",
  },
]);

export function AboutContent() {
  return (
    <ArticlePage current="/about" titleId="about-title">
      <span className="kicker">About</span>
      <h1 className="h2 l-mt14" id="about-title">
        Making it easier to talk to a lawyer.
      </h1>
      <p className="lead l-mt16">
        Rosuno helps people find an attorney and talk by video or audio — now,
        or at a time that suits them. <Counsel topic="platform description" />
      </p>
      <div className="rz-pp-principles">
        {ABOUT_PRINCIPLES.map((principle) => (
          <div className="panel rz-pp-principle" key={principle.title}>
            <p className="h4 rz-pp-principle__t">{principle.title}</p>
            <p className="sm muted rz-pp-principle__d">{principle.text}</p>
          </div>
        ))}
      </div>
    </ArticlePage>
  );
}

// ---------------------------------------------------------------------------
// Help
// ---------------------------------------------------------------------------

export const HELP_CATEGORIES = Object.freeze([
  "Requests",
  "Consultations",
  "Payments",
  "Account",
] as const);

export const HELP_TOPICS: readonly (FaqEntry & {
  readonly category: (typeof HELP_CATEGORIES)[number];
})[] = Object.freeze([
  {
    category: "Requests",
    question: "What happens after I send a request?",
    answer:
      "The attorney accepts or declines. A scheduled time is held while they decide, and you can follow the request in My consultations.",
  },
  {
    category: "Requests",
    question: "Why didn’t my request go through?",
    answer:
      "Availability is checked again when you send. If the attorney is no longer available or the time was taken, nothing is sent — your length and type are kept so you can choose again.",
  },
  {
    category: "Consultations",
    question: "How do I join a consultation?",
    answer:
      "Open it in My consultations and choose Join. Everything happens in your browser, with no phone dial-in, and consultations aren’t recorded.",
  },
  {
    category: "Payments",
    question: "When do I see the price?",
    answer:
      "You see the full price for the length and type you chose before you send a request.",
    counsel: "payment timing",
  },
  {
    category: "Account",
    question: "Do I need an account to browse?",
    answer:
      "No. You can browse attorneys and their open times without an account, and sign in when you’re ready to send a request.",
  },
]);

export function HelpContent() {
  return (
    <ArticlePage current="/help" titleId="help-title">
      <span className="kicker">Help center</span>
      <h1 className="h2 l-mt14" id="help-title">
        How can we help?
      </h1>
      <HelpTopics categories={HELP_CATEGORIES} topics={HELP_TOPICS} />
    </ArticlePage>
  );
}

// ---------------------------------------------------------------------------
// Contact
// ---------------------------------------------------------------------------

export function ContactContent() {
  return (
    <ArticlePage current="/contact" titleId="contact-title">
      <span className="kicker">Contact</span>
      <h1 className="h2 l-mt14" id="contact-title">
        Get in touch
      </h1>
      <p className="body l-mt10">
        Questions about Rosuno, a request, a payment or a consultation? Start
        here.
      </p>
      <div className="rz-pp-contact">
        <section className="panel rz-pp-card" aria-labelledby="contact-acct">
          <h2 className="h4" id="contact-acct">
            About a request or consultation
          </h2>
          <p className="sm muted rz-pp-card__tx">
            Sign in and open Help &amp; support in your account to raise a
            concern about a request or consultation, and follow it there.
          </p>
          <AppLink
            className="btn btn-line btn-sm rz-pp-card__btn"
            href="/client/complaints"
          >
            Help &amp; support
          </AppLink>
        </section>
        <section className="panel rz-pp-card" aria-labelledby="contact-find">
          <h2 className="h4" id="contact-find">
            Looking for an attorney
          </h2>
          <p className="sm muted rz-pp-card__tx">
            Browse attorneys and their open times, or answer a few questions to
            narrow the list.
          </p>
          <div className="row rz-pp-card__acts">
            <AppLink className="btn btn-ink btn-sm" href="/find-an-attorney">
              Find an attorney
            </AppLink>
            <AppLink className="btn btn-line btn-sm" href="/help">
              Help
            </AppLink>
          </div>
        </section>
      </div>
      <p className="xs subtle rz-pp-note">
        <Counsel topic="support contact details" />
      </p>
    </ArticlePage>
  );
}

// ---------------------------------------------------------------------------
// Home: the questions (Home.dc.html "Good to know")
// ---------------------------------------------------------------------------

export const HOME_FAQ: readonly FaqEntry[] = Object.freeze([
  {
    question: "How much does a consultation cost?",
    answer:
      "Each attorney sets their own price for each length. You see the full price, including any Rosuno fee that applies, before you send a request.",
  },
  {
    question: "What happens after I send a request?",
    answer:
      "The attorney accepts or declines. A scheduled time is held while they decide; if they decline or don’t respond in time, the held time is released.",
  },
  {
    question: "Can I browse attorneys without an account?",
    answer:
      "Yes. Attorney profiles are public, so you can search and compare before signing in.",
  },
]);

// The Home page's closing questions, after its configurable sections (a
// fixed section: the appearance studio neither moves nor hides it).
export function HomeQuestions() {
  return (
    <section className="rz-pp-home-faq" id="faq" aria-labelledby="home-faq">
      <div className="wrap rz-pp-home-faq__in">
        <div className="stack">
          <span className="kicker">Questions</span>
          <h2 className="h2 l-mt14" id="home-faq">
            Good to know
          </h2>
          <p className="body rz-pp-home-faq__tx">
            The basics before you send a request. The help center covers the
            rest.
          </p>
          <AppLink className="link sm rz-pp-home-faq__link" href="/help">
            Visit the help center
          </AppLink>
        </div>
        <div>
          <FaqList entries={HOME_FAQ} />
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// For attorneys
// ---------------------------------------------------------------------------

export const ATTORNEY_TOOLS: readonly {
  readonly title: string;
  readonly text: string;
}[] = Object.freeze([
  {
    title: "Talk Now, one switch",
    text: "Be reachable right now — or not. It turns off when you sign out.",
  },
  {
    title: "Requests you decide on",
    text: "Read the client’s note, then accept or decline. Nothing is booked without you.",
  },
  {
    title: "A calendar that stays clear",
    text: "Confirmed, requested, completed and time off — easy to tell apart.",
  },
  {
    title: "Meet in the browser",
    text: "Video or audio in the browser, never recorded, with no phone dial-in.",
  },
  {
    title: "Your profile, previewed",
    text: "See your card and profile as clients will see them.",
  },
  {
    title: "Earnings and activity",
    text: "Completed consultations and fees in one place.",
  },
]);

export const JOIN_STEPS: readonly {
  readonly title: string;
  readonly text: string;
}[] = Object.freeze([
  {
    title: "Apply",
    text: "Your details, licensure, practice and insurance.",
  },
  {
    title: "Application review",
    text: "Rosuno reviews your application and may ask for more information.",
  },
  {
    title: "Verification",
    text: "Your license, standing and insurance are checked.",
  },
  {
    title: "Professional setup",
    text: "Your lengths, fees, consultation types and hours.",
  },
  {
    title: "Ready for clients",
    text: "When you’re eligible in your jurisdiction, clients can find and book you.",
  },
]);

export const YOU_SET = Object.freeze([
  "Weekly hours and time off",
  "The lengths you offer",
  "Your fees, within the platform’s limits",
  "Video, audio or both",
  "When Talk Now is on",
]);

export const ROSUNO_MANAGES = Object.freeze([
  "Verification and eligibility",
  "Payments",
  "Marketplace rules — no paid placement",
]);

export const ATTORNEY_FAQ: readonly FaqEntry[] = Object.freeze([
  {
    question: "Do I have to use Talk Now?",
    answer:
      "No. Talk Now is optional: you can offer scheduled consultations only, and turn Talk Now on whenever you’re eligible and ready.",
  },
  {
    question: "What does it cost to join?",
    answer: "",
    counsel: "platform fees",
  },
  {
    question: "How do payments work?",
    answer: "Clients pay through Rosuno.",
    counsel: "payment timing and payouts",
  },
  {
    question: "Which jurisdictions can I serve?",
    answer:
      "Eligibility is checked for each jurisdiction against your verified licensure and the jurisdictions Rosuno is open in.",
  },
]);

function Tick() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="rz-pp-tick"
    >
      <path d="m5 12.5 4.5 4.5L19 7" />
    </svg>
  );
}

function Lock() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="rz-pp-lock"
    >
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

function CalendarGlyph() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </svg>
  );
}

// The Talk Now switch, drawn (a picture of the workspace's own control).
function SwitchRow({
  on,
  label,
  note = null,
}: {
  readonly on: boolean;
  readonly label: string;
  readonly note?: string | null;
}) {
  return (
    <div className="row rz-pp-switch">
      <span className={on ? "switch on" : "switch"} aria-hidden="true" />
      <span className="stack rz-pp-switch__tx">
        <span className="sm l-fw600">{label}</span>
        {note === null ? null : <span className="xs subtle">{note}</span>}
      </span>
    </div>
  );
}

// The tools' pictures: the workspace's own controls and states, drawn with
// blank lines in place of any name, time or figure.
function ToolPicture({ index }: { readonly index: number }) {
  if (index === 0) {
    return (
      <div className="panel rz-pp-pv">
        <SwitchRow
          on
          label="Talk Now is on"
          note="Turns off when you sign out"
        />
        <div className="rz-pp-pv__sep">
          <SwitchRow
            on={false}
            label="Talk Now is off"
            note="Scheduled requests still arrive"
          />
        </div>
      </div>
    );
  }
  if (index === 1) {
    return (
      <div className="panel rz-pp-pv rz-pp-pv--rows">
        {["Talk now", "Time held"].map((kind) => (
          <div className="row rz-pp-req" key={kind}>
            <span className="ini rz-pp-ini" />
            <span className="stack rz-pp-req__tx">
              <span className="rz-ill-line rz-ill-line--label" />
              <span className="xs subtle">{kind}</span>
            </span>
            <span className="btn btn-ink btn-sm rz-pp-req__btn">Review</span>
          </div>
        ))}
      </div>
    );
  }
  if (index === 2) {
    return (
      <div className="panel fa-cal rz-pp-cal">
        {[
          [
            ["Requested", "pen"],
            ["Time off", "off"],
          ],
          [
            ["Confirmed", "acc"],
            ["Completed", "done"],
          ],
          [
            ["Confirmed", "acc"],
            ["Cancelled", "cxl"],
          ],
        ].map((column, at) => (
          <div className="fa-col" key={at}>
            {column.map(([label, kind]) => (
              <span className={`fa-ev ${kind} rz-pp-ev`} key={label}>
                {label}
              </span>
            ))}
          </div>
        ))}
      </div>
    );
  }
  if (index === 5) {
    return (
      <div className="panel rz-pp-pv">
        <span className="xs subtle">Completed consultations</span>
        <span className="rz-ill-line rz-pp-line" />
        <span className="rz-ill-line rz-ill-line--label rz-pp-line" />
        <span className="rz-ill-line rz-pp-line" />
      </div>
    );
  }
  return null;
}

export function ForAttorneysContent() {
  return (
    <SitePage session="anonymous">
      <section className="rz-pp-hero" aria-labelledby="fa-title">
        <div className="wrap rz-pp-hero__in">
          <div className="stack">
            <span className="kicker">Rosuno for attorneys</span>
            <h1 className="display rz-pp-display" id="fa-title">
              Consultations,
              <br />
              on your terms.
            </h1>
            <p className="lead rz-pp-hero__lead">
              Offer video and audio consultations to people looking for legal
              help. Set your hours, lengths and fees — and decide on every
              request.
            </p>
            <div className="row rz-pp-hero__acts">
              <AppLink
                className="btn btn-ink rz-pp-big"
                href="/sign-up?path=attorney"
              >
                Apply to join
              </AppLink>
              <AppLink className="btn btn-line rz-pp-big" href="/sign-in">
                Sign in
              </AppLink>
            </div>
            <p className="xs subtle rz-pp-hero__note">
              Applications are reviewed. Joining depends on verification and
              eligibility in your jurisdiction, so approval isn’t immediate.
            </p>
          </div>
          <div className="well rz-pp-hero__pv">
            <div className="panel rz-pp-hero__panel">
              <div className="row tn on rz-pp-tn">
                <span className="switch on" aria-hidden="true" />
                <span className="stack rz-pp-switch__tx">
                  <span className="sm l-fw600">Talk Now is on</span>
                  <span className="xs subtle">
                    Turns off automatically when you sign out.
                  </span>
                </span>
              </div>
              <p className="lbl-sm rz-pp-hero__lbl">Needs your response</p>
              <ToolPicture index={1} />
            </div>
          </div>
        </div>
      </section>

      <section className="rz-pp-band" aria-labelledby="fa-ways">
        <div className="wrap">
          <div className="stack rz-pp-head">
            <span className="kicker">How you take consultations</span>
            <h2 className="h2 l-mt14" id="fa-ways">
              Be available now, or let clients book ahead.
            </h2>
          </div>
          <div className="rz-pp-two">
            <article className="panel rz-pp-way">
              <span className="kicker rz-pp-live">
                <span className="dot" />
                Talk Now
              </span>
              <h3 className="h3 rz-pp-way__t">Turn it on when you’re ready</h3>
              <p className="body rz-pp-way__d">
                Once you’re eligible and set up, switch on Talk Now and clients
                can send you requests right away. You accept or decline each
                one, and it turns off when you sign out.
              </p>
              <div className="stack rz-pp-way__pv">
                <SwitchRow on={false} label="Talk Now is off" />
                <SwitchRow on label="Talk Now is on" />
              </div>
            </article>
            <article className="panel rz-pp-way">
              <span className="kicker">
                <CalendarGlyph />
                Scheduled
              </span>
              <h3 className="h3 rz-pp-way__t">Set your hours once</h3>
              <p className="body rz-pp-way__d">
                Choose your weekly hours, time off and the lengths you offer. A
                requested time is held while you decide, and it’s confirmed only
                when you accept.
              </p>
              <div className="rz-pp-way__pv">
                <ToolPicture index={2} />
              </div>
            </article>
          </div>
        </div>
      </section>

      <section className="rz-pp-sec" aria-labelledby="fa-tools">
        <div className="wrap">
          <div className="row between rz-pp-head2">
            <div className="stack">
              <span className="kicker">The workspace</span>
              <h2 className="h2 l-mt14" id="fa-tools">
                Built around your consultations.
              </h2>
            </div>
            <p className="body rz-pp-head2__tx">
              Requests, calendar, the call itself and your public profile —
              nothing you don’t need.
            </p>
          </div>
          <div className="rz-pp-tools">
            {ATTORNEY_TOOLS.map((tool, index) => (
              <article className="stack" key={tool.title}>
                <div className="well fa-pv" aria-hidden="true">
                  {index === 3 ? (
                    <RoomIllustration />
                  ) : index === 4 ? (
                    <ProfileIllustration />
                  ) : (
                    <ToolPicture index={index} />
                  )}
                </div>
                <p className="h4 rz-pp-tool__t">{tool.title}</p>
                <p className="sm muted rz-pp-tool__d">{tool.text}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="rz-pp-band" aria-labelledby="fa-join">
        <div className="wrap">
          <div className="stack rz-pp-head">
            <span className="kicker">How joining works</span>
            <h2 className="h2 l-mt14" id="fa-join">
              Five steps, each one separate.
            </h2>
            <p className="body rz-pp-head__tx">
              An approved application doesn’t make you visible to clients by
              itself: verification, eligibility and setup each have their own
              status.
            </p>
          </div>
          <ol className="rz-pp-join">
            {JOIN_STEPS.map((step, index) => (
              <li className="panel stack rz-pp-join__step" key={step.title}>
                <span
                  className="num rz-pp-num rz-pp-num--sm"
                  aria-hidden="true"
                >
                  {index + 1}
                </span>
                <p className="h4 rz-pp-join__t">{step.title}</p>
                <p className="sm muted rz-pp-join__d">{step.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="rz-pp-sec" aria-labelledby="fa-who">
        <div className="wrap rz-pp-two rz-pp-two--wide">
          <div>
            <span className="kicker">Who decides what</span>
            <h2 className="h2 l-mt14 rz-pp-who" id="fa-who">
              You run your practice.
              <br />
              Rosuno runs the platform.
            </h2>
            <div className="rz-pp-split">
              <div className="stack rz-pp-list">
                <p className="sm l-fw600">You set</p>
                {YOU_SET.map((item) => (
                  <p className="row sm muted rz-pp-li" key={item}>
                    <Tick />
                    <span>{item}</span>
                  </p>
                ))}
              </div>
              <div className="stack rz-pp-list">
                <p className="sm l-fw600">Rosuno manages</p>
                {ROSUNO_MANAGES.map((item) => (
                  <p className="row sm muted rz-pp-li" key={item}>
                    <Lock />
                    <span>{item}</span>
                  </p>
                ))}
              </div>
            </div>
          </div>
          <div>
            <FaqList entries={ATTORNEY_FAQ} />
          </div>
        </div>
      </section>

      <section className="rz-pp-cta" aria-labelledby="fa-ready">
        <div className="wrap">
          <div className="well row between rz-pp-cta__in">
            <span className="stack rz-pp-cta__tx">
              <span className="h3" id="fa-ready">
                Ready to apply?
              </span>
              <span className="sm muted">
                Tell us about your practice and licensure. We review your
                application and keep you updated at each step.
              </span>
            </span>
            <span className="row rz-pp-cta__acts">
              <AppLink className="btn btn-line" href="/sign-in">
                Sign in
              </AppLink>
              <AppLink className="btn btn-ink" href="/sign-up?path=attorney">
                Apply to join
              </AppLink>
            </span>
          </div>
        </div>
      </section>
    </SitePage>
  );
}
