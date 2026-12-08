"use client";

// A line icon drawn in the browser's render (DEV-001 release 6 staging fixes,
// the local retest r6fix-2: Content Security Policy errors on signed-in
// pages).
//
// Why a Client Component: a page streamed after its layout (a loading.tsx
// boundary) reaches the server renderer as a React Server Component payload
// that React splits into rows of about 3200 bytes; an element past that point
// becomes a reference that is read later. When that point falls inside an
// <svg> a Server Component drew, the renderer streams the rest of the icon in
// a hidden <svg aria-hidden="true" style="display:none"> container, and the
// policy (style-src 'self', never loosened) blocks that inline style. Here
// the icon's shapes arrive as plain data (strings and numbers) and its
// elements are made in one piece by this component, so no part of an <svg>
// is ever streamed on its own. The markup is the same as the inline icons it
// replaces.
//
// Display only: fixed shapes the caller names. No storage, no fetch, no timer
// and no inline style.

export type StrokeShape =
  | { readonly d: string }
  | { readonly cx: number; readonly cy: number; readonly r: number }
  | {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly rx: number;
    };

export function StrokeIcon({
  shapes,
  size,
  strokeWidth,
  className,
  join = true,
  hidden = true,
}: {
  readonly shapes: readonly StrokeShape[];
  readonly size: number;
  readonly strokeWidth: string;
  readonly className?: string;
  // Rounded joins (strokeLinejoin="round"); a few icons draw without them.
  readonly join?: boolean;
  // aria-hidden="true"; an icon inside an element already hidden from
  // assistive technology may leave it out, as the icon it replaces did.
  readonly hidden?: boolean;
}) {
  return (
    <svg
      className={className}
      width={String(size)}
      height={String(size)}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin={join ? "round" : undefined}
      aria-hidden={hidden ? "true" : undefined}
    >
      {shapes.map((shape, index) =>
        "d" in shape ? (
          <path key={index} d={shape.d} />
        ) : "r" in shape ? (
          <circle key={index} cx={shape.cx} cy={shape.cy} r={shape.r} />
        ) : (
          <rect
            key={index}
            x={shape.x}
            y={shape.y}
            width={shape.width}
            height={shape.height}
            rx={shape.rx}
          />
        ),
      )}
    </svg>
  );
}
