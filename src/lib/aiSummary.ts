/**
 * Turns the live counts and the saved history into a compact JSON summary for
 * the Gemini analyst (chat + report). Only these aggregate numbers are sent:
 * never video or images.
 */
import type { CountEvent, History } from "./history";
import type { CameraView, ClassGroup, Anchor, Counts } from "./vision/types";
import type { Bucket } from "@/components/counter/useCounterEngine";

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (t: number) => {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const day = (t: number) => new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

type InOut = { in: number; out: number };

function byKey(events: CountEvent[], key: (e: CountEvent) => string) {
  const m = new Map<string, InOut>();
  for (const e of events) {
    const k = key(e);
    const v = m.get(k) ?? { in: 0, out: 0 };
    v[e.dir] += 1;
    m.set(k, v);
  }
  return m;
}

/** Totals, type mix and time patterns for a list of crossings. */
export function summarizeEvents(events: CountEvent[]) {
  const inbound = events.filter((e) => e.dir === "in").length;
  const types = Object.fromEntries(
    [...byKey(events, (e) => e.type)].sort((a, b) => b[1].in + b[1].out - (a[1].in + a[1].out)),
  );
  const span = events.length ? events.at(-1)!.t - events[0].t : 0;

  // Time buckets sized to the span: minutes for a short session, hours for a day, days beyond.
  let timeline: (InOut & { period: string })[] = [];
  if (events.length) {
    const size = span <= 2 * 3_600_000 ? 60_000 : span <= 2 * 86_400_000 ? 3_600_000 : 86_400_000;
    const label = (t: number) =>
      size === 86_400_000 ? day(t) : size === 3_600_000 ? `${day(t)} ${clock(t)}` : clock(t);
    timeline = [...byKey(events, (e) => String(Math.floor(e.t / size) * size))]
      .map(([k, v]) => ({ period: label(Number(k)), ...v }))
      .slice(-120);
  }

  // Hour-of-day profile (useful over several days: "when is it busiest?")
  const hours = [...byKey(events, (e) => pad(new Date(e.t).getHours()))]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([h, v]) => ({ hour: `${h}:00`, ...v }));
  const busiest = hours.reduce<(typeof hours)[number] | null>((a, b) => (!a || b.in + b.out > a.in + a.out ? b : a), null);

  return {
    crossings: events.length,
    in: inbound,
    out: events.length - inbound,
    net_arrivals: inbound - (events.length - inbound),
    first_crossing: events.length ? `${day(events[0].t)} ${clock(events[0].t)}` : null,
    last_crossing: events.length ? `${day(events.at(-1)!.t)} ${clock(events.at(-1)!.t)}` : null,
    by_type: types,
    busiest_hour_of_day: busiest ? `${busiest.hour} (${busiest.in + busiest.out} crossings)` : null,
    by_hour_of_day: hours,
    timeline,
    recent_crossings: events.slice(-25).map((e) => `${day(e.t)} ${clock(e.t)} ${e.type} ${e.dir.toUpperCase()}`),
  };
}

/** Summary of the saved history for the dashboard's selected range. */
export function summarizeHistory(history: History, events: CountEvent[], rangeLabel: string, sample: boolean) {
  const ids = new Set(events.map((e) => e.session));
  return {
    scope: `saved history on the dashboard, range: ${rangeLabel}`,
    sample_data: sample,
    time_now: `${day(Date.now())} ${clock(Date.now())}`,
    sessions_in_range: history.sessions.filter((x) => ids.has(x.id)).length,
    ...summarizeEvents(events),
  };
}

/** Summary of the session running in the live counter right now. */
export function summarizeLive(opts: {
  counts: Counts | null;
  timeline: Bucket[];
  sessionEvents: CountEvent[];
  config: { classes: ClassGroup; anchor: Anchor; view: CameraView; hasLine: boolean; hasZone: boolean };
  running: boolean;
}) {
  const { counts, timeline, sessionEvents, config, running } = opts;
  const perClass = Object.fromEntries(
    Object.entries(counts?.classes ?? {}).filter(([, v]) => v.in + v.out + v.zone + v.visited + v.now + v.seen > 0),
  );
  return {
    scope: "live counter session (what is on screen now)",
    sample_data: false,
    running,
    time_now: clock(Date.now()),
    counting: config.classes,
    camera_view: config.view,
    count_point: config.anchor === "bottom" ? "box bottom" : "box centre",
    has_counting_line: config.hasLine,
    has_zone: config.hasZone,
    live_totals: counts?.total ?? null,
    live_per_type: perClass,
    last_5_minutes_10s_buckets: timeline.map((b) => ({ from: clock(b.start) + `:${pad(new Date(b.start).getSeconds())}`, in: b.in, out: b.out })),
    session_crossings: summarizeEvents(sessionEvents),
  };
}
