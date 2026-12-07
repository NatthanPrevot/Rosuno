"use client";

// The home page's "Available now" controls (DEV-001 pass 6; the owner's
// UI/UX design, Home.dc.html, the carousel's filter, count and arrows).
//
// HomeAreaFilter is a first-party GET form back to the home page: each
// button submits one practice area (or none), so the server reads the
// directory's own instant list for exactly that area; it works without
// script, and nothing filters the list in the browser (a client-side filter
// over one page could hide real attorneys and claim none are available).
// These are buttons, not tabs: each choice is a new server read, not an
// in-page panel.
//
// HomeCarousel scrolls the server-rendered cards: it measures the cards
// after mount, follows the scroll position to say which cards are in view
// ("1–3 of 20+ available now"; "+" when the directory says more follow), and
// moves one view at a time with the arrows or with the arrow, Home and End
// keys on the focused carousel. The scroll uses the stylesheet's own smooth
// behaviour, which the reduced-motion rule turns off. No timer, no storage,
// no network call, no inline style; the first render is the same on the
// server and in the browser (the measured view only replaces it after
// mount).

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { AppForm } from "./app-link.tsx";

export type HomeAreaOption = {
  readonly id: string;
  readonly name: string;
};

export function HomeAreaFilter({
  areas,
  jurisdictionId,
  selected,
}: {
  readonly areas: readonly HomeAreaOption[];
  readonly jurisdictionId: string | null;
  // The chosen practice area, or null for all.
  readonly selected: string | null;
}) {
  const choices: readonly HomeAreaOption[] = [
    { id: "", name: "All" },
    ...areas,
  ];
  return (
    <AppForm action="/#available" className="rz-seg-scroll">
      {jurisdictionId === null ? null : (
        <input type="hidden" name="jurisdiction" value={jurisdictionId} />
      )}
      <div className="seg" role="group" aria-label="Filter by legal issue">
        {choices.map((choice) => {
          const on = (selected ?? "") === choice.id;
          return (
            <button
              key={choice.id === "" ? "all" : choice.id}
              type="submit"
              name="practice_area"
              value={choice.id}
              className={on ? "on" : undefined}
              aria-pressed={on ? "true" : "false"}
            >
              {choice.name}
            </button>
          );
        })}
      </div>
    </AppForm>
  );
}

// The design's count wording: the cards in view of all those listed.
export function carouselLabel(
  first: number,
  perView: number,
  count: number,
  more: boolean,
): string {
  if (count === 0) {
    return "";
  }
  const start = Math.min(Math.max(first, 0), count - 1) + 1;
  const end = Math.min(start - 1 + Math.max(perView, 1), count);
  return `${start}–${end} of ${count}${more ? "+" : ""} available now`;
}

function ChevronLeft() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m15 6-6 6 6 6" />
    </svg>
  );
}

function ChevronRight() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

export function HomeCarousel({
  count,
  more,
  filter,
  children,
}: {
  // How many cards the carousel holds, and whether the directory says more
  // attorneys are available than this first page shows.
  readonly count: number;
  readonly more: boolean;
  // The filter form, on the same row as the count and arrows.
  readonly filter: ReactNode;
  readonly children: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [first, setFirst] = useState(0);
  const [perView, setPerView] = useState(Math.min(3, count));
  const slide = useRef(0);

  useEffect(() => {
    const element = scroller.current;
    if (element === null) {
      return;
    }
    let frame: number | null = null;
    const measure = () => {
      const card = element.firstElementChild;
      if (!(card instanceof HTMLElement)) {
        return;
      }
      const gap = Number.parseFloat(getComputedStyle(element).columnGap) || 0;
      const width = card.getBoundingClientRect().width + gap;
      if (width <= 0) {
        return;
      }
      slide.current = width;
      setPerView(Math.max(1, Math.round(element.clientWidth / width)));
      setFirst(Math.round(element.scrollLeft / width));
    };
    const onScroll = () => {
      if (frame !== null) {
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = null;
        if (slide.current > 0) {
          setFirst(Math.round(element.scrollLeft / slide.current));
        }
      });
    };
    measure();
    element.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      element.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", measure);
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, [count]);

  const atStart = first <= 0;
  const atEnd = first + perView >= count;

  function move(direction: -1 | 1) {
    const element = scroller.current;
    if (element === null || (direction < 0 ? atStart : atEnd)) {
      return;
    }
    element.scrollBy({ left: direction * element.clientWidth });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const element = scroller.current;
    if (element === null || event.target !== element) {
      return;
    }
    const step = slide.current > 0 ? slide.current : element.clientWidth;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      element.scrollBy({ left: event.key === "ArrowLeft" ? -step : step });
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      element.scrollTo({
        left: event.key === "Home" ? 0 : element.scrollWidth,
      });
    }
  }

  return (
    <>
      <div className="row between l-mt32-g24">
        {filter}
        <div className="row l-g14">
          <span className="xs subtle num" aria-live="polite">
            {carouselLabel(first, perView, count, more)}
          </span>
          <button
            type="button"
            className="car-btn"
            aria-controls="home-car"
            aria-label="Previous attorneys"
            aria-disabled={atStart ? "true" : "false"}
            onClick={() => move(-1)}
          >
            <ChevronLeft />
          </button>
          <button
            type="button"
            className="car-btn"
            aria-controls="home-car"
            aria-label="Next attorneys"
            aria-disabled={atEnd ? "true" : "false"}
            onClick={() => move(1)}
          >
            <ChevronRight />
          </button>
        </div>
      </div>
      <div
        ref={scroller}
        className="car l-mt20"
        id="home-car"
        role="region"
        aria-roledescription="carousel"
        aria-label="Attorneys available now"
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    </>
  );
}
