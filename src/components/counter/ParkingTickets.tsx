"use client";

import { useMemo, useState, useSyncExternalStore, type FormEvent, type RefObject } from "react";
import { GeminiPlateScan } from "@/components/ai/GeminiPlateScan";
import {
  checkOut, deleteTicket, editPlate, getTicketsSnapshot, openTicket, parseTickets, setPricing, subscribeTickets,
  type Pricing, type Ticket,
} from "@/lib/tickets";
import type { PlateStatus } from "./useCounterEngine";
import { fmtStay, money } from "./Receipt";
import s from "./counter.module.css";

/** The current time, ticking every 30 s, as an external store (keeps render pure). */
const TICK = 30_000;
const subscribeClock = (cb: () => void) => {
  const id = window.setInterval(cb, TICK);
  return () => window.clearInterval(id);
};
const getClock = () => Math.floor(Date.now() / TICK) * TICK;

const fmtTime = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function useTickets() {
  const raw = useSyncExternalStore(subscribeTickets, getTicketsSnapshot, () => "");
  return useMemo(() => parseTickets(raw), [raw]);
}

/** On/off switch for number-plate reading. Used in the Counting card and the tickets panel (same state). */
export function PlateSwitch({ platesOn, onToggle, plateStatus, plateProgress, hasLine }: {
  platesOn: boolean;
  onToggle: (on: boolean) => void;
  plateStatus: PlateStatus;
  plateProgress: number;
  hasLine: boolean;
}) {
  const status = !platesOn ? "Off - turn on to read plates and open tickets"
    : plateStatus === "loading" ? `Loading plate models… ${Math.round(plateProgress * 100)}%`
    : plateStatus === "error" ? "Could not load the plate models"
    : hasLine ? "On - reading plates · IN opens a ticket, OUT prints the receipt"
    : "On - reading plates · draw a line across the gate to open tickets";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={platesOn}
      className={`${s.plateSwitch} ${platesOn ? s.plateSwitchOn : ""}`}
      onClick={() => onToggle(!platesOn)}
    >
      <span className={s.switchTrack} aria-hidden="true"><span className={s.switchThumb} /></span>
      <span className={s.switchText}>
        <b>Read number plates <em>{platesOn ? "ON" : "OFF"}</em></b>
        <small aria-live="polite">{status}</small>
      </span>
    </button>
  );
}

export function ParkingTickets({ platesOn, onToggle, plateStatus, plateProgress, hasLine, entryTicket, onReceipt, videoRef, hasSource }: {
  platesOn: boolean;
  onToggle: (on: boolean) => void;
  plateStatus: PlateStatus;
  plateProgress: number;
  hasLine: boolean;
  entryTicket: Ticket | null;
  onReceipt: (t: Ticket) => void;
  videoRef: RefObject<HTMLVideoElement | null>;
  hasSource: boolean;
}) {
  const { tickets, pricing } = useTickets();
  const now = useSyncExternalStore(subscribeClock, getClock, () => 0);
  const [showPricing, setShowPricing] = useState(false);
  const [manual, setManual] = useState("");
  const inside = tickets.filter((t) => !t.exit).slice().reverse();
  const done = tickets.filter((t) => t.exit).slice(-6).reverse();
  const today = tickets.filter((t) => t.exit && new Date(t.exit).toDateString() === new Date(now).toDateString());
  const revenue = today.reduce((a, t) => a + (t.fee ?? 0), 0);

  const addManual = (e: FormEvent) => {
    e.preventDefault();
    if (!manual.trim()) return;
    openTicket(manual, Date.now(), undefined, true);
    setManual("");
  };

  return (
    <div className={s.card}>
      <div className={s.cardHead}>
        <h2>Parking tickets</h2>
        <span className={s.cardMeta}>{inside.length} inside · {money(revenue, pricing)} today</span>
      </div>

      <PlateSwitch platesOn={platesOn} onToggle={onToggle} plateStatus={plateStatus} plateProgress={plateProgress} hasLine={hasLine} />

      <GeminiPlateScan videoRef={videoRef} hasSource={hasSource} tickets={tickets} onReceipt={onReceipt} />

      {entryTicket && platesOn && (
        <p className={s.ticketNote}>
          Ticket <b>{String(entryTicket.number).padStart(6, "0")}</b> opened for <b>{entryTicket.plate}</b> at {fmtTime(entryTicket.entry)}
        </p>
      )}

      <button className={s.linkBtn} onClick={() => setShowPricing((v) => !v)} aria-expanded={showPricing}>
        {showPricing ? "Hide pricing" : `Pricing: ${money(pricing.ratePerHour, pricing)}/hour · ${pricing.freeMinutes} min free`}
      </button>
      {showPricing && <PricingForm pricing={pricing} />}

      <h3 className={s.subHead}>Cars inside</h3>
      {inside.length === 0 ? <p className={s.empty}>No open tickets.</p> : (
        <ul className={s.ticketList}>
          {inside.map((t) => (
            <li key={t.id}>
              {t.image ? (
                // eslint-disable-next-line @next/next/no-img-element -- tiny data-URL plate photo, nothing to optimise
                <img src={t.image} alt={`Plate ${t.plate}`} />
              ) : <span className={s.noImg}>no photo</span>}
              <div>
                <input
                  className={s.plateInput}
                  defaultValue={t.plate}
                  aria-label="Number plate (edit to correct a misread)"
                  onBlur={(e) => e.target.value.trim() && e.target.value !== t.plate && editPlate(t.id, e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                />
                <small>in {fmtTime(t.entry)} · {fmtStay(Math.max(0, now - t.entry))}</small>
              </div>
              <button className="btn btn-sm" onClick={() => { const c = checkOut(t.id); if (c) onReceipt(c); }}>Check out</button>
            </li>
          ))}
        </ul>
      )}
      <form className={s.manualRow} onSubmit={addManual}>
        <input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Add a car by plate, e.g. LEA1234" aria-label="Plate to add by hand" />
        <button className="btn btn-sm" type="submit" disabled={!manual.trim()}>Add</button>
      </form>

      {done.length > 0 && (
        <>
          <h3 className={s.subHead}>Recent receipts</h3>
          <ul className={s.receiptList}>
            {done.map((t) => (
              <li key={t.id}>
                <span className={s.mono}>{String(t.number).padStart(6, "0")}</span>
                <b>{t.plate}</b>
                <span>{t.unreadExit ? "plate unread" : t.noEntry ? "no entry" : fmtStay((t.exit ?? 0) - t.entry)}</span>
                <span className={s.fee}>{money(t.fee ?? 0, pricing)}</span>
                <button className={s.linkBtn} onClick={() => onReceipt(t)}>Print</button>
                <button className={s.linkBtn} onClick={() => window.confirm(`Delete receipt ${t.number}?`) && deleteTicket(t.id)} aria-label={`Delete receipt ${t.number}`}>×</button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function PricingForm({ pricing }: { pricing: Pricing }) {
  const num = (k: keyof Pricing) => (e: React.ChangeEvent<HTMLInputElement>) => setPricing({ [k]: Math.max(0, Number(e.target.value) || 0) });
  return (
    <div className={s.pricing}>
      <label className={s.field}>Car park name<input defaultValue={pricing.lotName} onBlur={(e) => setPricing({ lotName: e.target.value || "Parking" })} /></label>
      <label className={s.field}>Currency<input defaultValue={pricing.currency} onBlur={(e) => setPricing({ currency: e.target.value || "Rs" })} /></label>
      <label className={s.field}>Rate per hour<input type="number" min={0} defaultValue={pricing.ratePerHour} onChange={num("ratePerHour")} /></label>
      <label className={s.field}>Free minutes<input type="number" min={0} defaultValue={pricing.freeMinutes} onChange={num("freeMinutes")} /></label>
      <label className={s.field}>Minimum fee<input type="number" min={0} defaultValue={pricing.minimumFee} onChange={num("minimumFee")} /></label>
      <label className={s.switchRow}>
        <input type="checkbox" defaultChecked={pricing.autoPrint} onChange={(e) => setPricing({ autoPrint: e.target.checked })} />
        <span><b>Print automatically on exit</b><small>Opens the print dialog as soon as a car leaves</small></span>
      </label>
      <p className={s.note}>Charged per started hour after the free minutes, never below the minimum.</p>
    </div>
  );
}
