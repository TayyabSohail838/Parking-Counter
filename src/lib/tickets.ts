/**
 * Parking tickets, saved on this device (localStorage) like the counting
 * history. A car crossing the line toward IN opens a ticket with its plate;
 * crossing toward OUT closes the ticket for that plate and calculates the fee.
 */
import { plateDistance } from "./vision/plates";

const KEY = "parking-counter-tickets-v1";
const CHANGE = "parking-counter-tickets";
const MAX_TICKETS = 1000;

export interface Pricing {
  lotName: string;
  currency: string;
  /** price per started hour */
  ratePerHour: number;
  /** grace period, not charged */
  freeMinutes: number;
  /** lowest fee once anything is charged */
  minimumFee: number;
  /** open the print dialog as soon as a car exits */
  autoPrint: boolean;
}

export interface Ticket {
  id: string;
  /** receipt number, e.g. 000042 */
  number: number;
  plate: string;
  entry: number;
  exit?: number;
  fee?: number;
  /** the plate as seen at the gate (small JPEG) */
  image?: string;
  /** entered or edited by hand */
  manual?: boolean;
  /** exit with no matching entry: fee could not be calculated */
  noEntry?: boolean;
  /** exit whose plate could not be read: no ticket was closed, check the car out by hand */
  unreadExit?: boolean;
}

interface Store {
  next: number;
  pricing: Pricing;
  tickets: Ticket[];
}

export const DEFAULT_PRICING: Pricing = {
  lotName: "Parking Counter",
  currency: "Rs",
  ratePerHour: 100,
  freeMinutes: 10,
  minimumFee: 50,
  autoPrint: false,
};

const EMPTY: Store = { next: 1, pricing: DEFAULT_PRICING, tickets: [] };
let rawCache: string | null = null;
let parsedFor: string | null = null;
let parsed: Store = EMPTY;

function readRaw() {
  if (rawCache === null) {
    try {
      rawCache = localStorage.getItem(KEY) ?? "";
    } catch {
      rawCache = "";
    }
  }
  return rawCache;
}

export function parseTickets(raw: string): Store {
  if (raw === parsedFor) return parsed;
  let s = EMPTY;
  try {
    if (raw) {
      const v = JSON.parse(raw) as Store;
      if (Array.isArray(v.tickets)) s = { next: v.next || 1, pricing: { ...DEFAULT_PRICING, ...v.pricing }, tickets: v.tickets };
    }
  } catch {
    /* corrupt - start empty */
  }
  parsedFor = raw;
  parsed = s;
  return s;
}

function load() {
  return parseTickets(readRaw());
}

function save(s: Store) {
  // keep the newest tickets; drop plate photos from old closed ones to save space
  const tickets = s.tickets.slice(-MAX_TICKETS).map((t, i, all) =>
    t.exit && i < all.length - 100 ? { ...t, image: undefined } : t);
  const raw = JSON.stringify({ ...s, tickets });
  rawCache = raw;
  try {
    localStorage.setItem(KEY, raw);
  } catch {
    /* storage full or blocked - kept for this tab only */
  }
  window.dispatchEvent(new Event(CHANGE));
}

/** For useSyncExternalStore. */
export function getTicketsSnapshot() {
  return readRaw();
}
export function subscribeTickets(onChange: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return;
    rawCache = null;
    onChange();
  };
  window.addEventListener(CHANGE, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function setPricing(p: Partial<Pricing>) {
  const s = load();
  save({ ...s, pricing: { ...s.pricing, ...p } });
}

/** Fee for a stay: free minutes first, then the hourly rate per started hour, never below the minimum. */
export function feeFor(entry: number, exit: number, p: Pricing) {
  const minutes = Math.max(0, (exit - entry) / 60_000);
  const billable = minutes - p.freeMinutes;
  if (billable <= 0) return 0;
  return Math.max(p.minimumFee, Math.ceil(billable / 60) * p.ratePerHour);
}

export const normalisePlate = (p: string) => p.toUpperCase().replace(/[^A-Z0-9]/g, "");
export const UNREAD = "UNREAD";

/** For matching only: letters the OCR mixes up with digits count as the same (O/0, I/1). */
const plateKey = (p: string) => p.replace(/O/g, "0").replace(/I/g, "1");

/** The open ticket for this plate: exact match first, else one character off (a misread). */
export function findOpen(plate: string, tickets = load().tickets) {
  const p = normalisePlate(plate);
  // An unread plate matches nothing: it must never close another car's ticket.
  if (!p || p === UNREAD) return undefined;
  const k = plateKey(p);
  const open = tickets.filter((t) => !t.exit && t.plate !== UNREAD);
  return open.find((t) => t.plate === p)
    ?? open.find((t) => plateKey(t.plate) === k)
    ?? open.filter((t) => p.length >= 5 && plateDistance(plateKey(t.plate), k) <= 1).sort((a, b) => b.entry - a.entry)[0];
}

/** A car came in. Returns the new ticket, or the existing one if this plate is already inside. */
export function openTicket(plate: string, at = Date.now(), image?: string, manual = false): Ticket {
  const s = load();
  const p = normalisePlate(plate) || UNREAD;
  if (p !== UNREAD) {
    const existing = findOpen(p, s.tickets);
    if (existing) return existing;
  }
  const t: Ticket = { id: `${at.toString(36)}-${s.next}`, number: s.next, plate: p, entry: at, image, manual: manual || undefined };
  save({ ...s, next: s.next + 1, tickets: [...s.tickets, t] });
  return t;
}

/** A car left. Closes its ticket and calculates the fee; with no matching entry, records it for checking. */
export function closeTicket(plate: string, at = Date.now(), image?: string): Ticket {
  const s = load();
  const open = findOpen(plate, s.tickets);
  if (open) {
    const closed: Ticket = { ...open, exit: at, fee: feeFor(open.entry, at, s.pricing), image: open.image ?? image };
    save({ ...s, tickets: s.tickets.map((t) => (t.id === open.id ? closed : t)) });
    return closed;
  }
  const p = normalisePlate(plate) || UNREAD;
  const t: Ticket = {
    id: `${at.toString(36)}-${s.next}`, number: s.next, plate: p, entry: at, exit: at, fee: 0, image,
    ...(p === UNREAD ? { unreadExit: true } : { noEntry: true }),
  };
  save({ ...s, next: s.next + 1, tickets: [...s.tickets, t] });
  return t;
}

/** Close a ticket by hand (e.g. the plate couldn't be read at the exit). */
export function checkOut(id: string, at = Date.now()): Ticket | null {
  const s = load();
  const t = s.tickets.find((x) => x.id === id);
  if (!t || t.exit) return null;
  const closed: Ticket = { ...t, exit: at, fee: feeFor(t.entry, at, s.pricing) };
  save({ ...s, tickets: s.tickets.map((x) => (x.id === id ? closed : x)) });
  return closed;
}

/** Correct a misread plate. */
export function editPlate(id: string, plate: string) {
  const s = load();
  save({ ...s, tickets: s.tickets.map((t) => (t.id === id ? { ...t, plate: normalisePlate(plate) || t.plate, manual: true } : t)) });
}

export function deleteTicket(id: string) {
  const s = load();
  save({ ...s, tickets: s.tickets.filter((t) => t.id !== id) });
}

export function clearTickets() {
  const s = load();
  save({ ...s, tickets: [] });
}
