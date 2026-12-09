"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import type { Pricing, Ticket } from "@/lib/tickets";
import s from "./counter.module.css";

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const fmtDate = (t: number) => new Date(t).toLocaleDateString([], { day: "2-digit", month: "short", year: "numeric" });
const fmtTime = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const fmtStay = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${pad(m % 60)} min`;
};
export const money = (v: number, p: Pricing) => `${p.currency} ${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

/**
 * Parking receipt in an 80 mm thermal-printer layout. Shown as a paper slip
 * on screen; Print sends only the slip to the printer (see the print rules in
 * globals.css), which works with any printer, receipt printers included.
 */
export function Receipt({ ticket, pricing, onClose, autoPrint }: {
  ticket: Ticket;
  pricing: Pricing;
  onClose: () => void;
  autoPrint?: boolean;
}) {
  useEffect(() => {
    if (!autoPrint) return;
    const id = window.setTimeout(() => window.print(), 300); // let the slip render first
    return () => window.clearTimeout(id);
  }, [autoPrint, ticket.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const exit = ticket.exit ?? ticket.entry; // receipts are only made for closed tickets
  const stay = exit - ticket.entry;

  return createPortal(
    <div className={s.receiptBackdrop} role="dialog" aria-modal="true" aria-label={`Receipt ${pad(ticket.number, 6)}`}>
      <div className={s.receiptWrap}>
        <div className="receipt-print">
          <div className="receipt-paper">
            <div className="rc-center rc-title">{pricing.lotName}</div>
            <div className="rc-center rc-sub">PARKING RECEIPT</div>
            <div className="rc-rule" />
            <div className="rc-row"><span>Receipt no.</span><b>{pad(ticket.number, 6)}</b></div>
            <div className="rc-row"><span>Date</span><b>{fmtDate(exit)}</b></div>
            <div className="rc-rule" />
            <div className="rc-center rc-label">Vehicle</div>
            <div className="rc-center rc-plate">{ticket.plate}</div>
            <div className="rc-rule" />
            {ticket.noEntry ? (
              <>
                <div className="rc-row"><span>Exit</span><b>{fmtTime(exit)}</b></div>
                <div className="rc-note">No entry was recorded for this plate. Check the plate or add the entry time by hand.</div>
              </>
            ) : (
              <>
                <div className="rc-row"><span>Entry</span><b>{fmtDate(ticket.entry) === fmtDate(exit) ? fmtTime(ticket.entry) : `${fmtDate(ticket.entry)} ${fmtTime(ticket.entry)}`}</b></div>
                <div className="rc-row"><span>Exit</span><b>{fmtTime(exit)}</b></div>
                <div className="rc-row"><span>Duration</span><b>{fmtStay(stay)}</b></div>
                <div className="rc-rule rc-dashed" />
                <div className="rc-row"><span>Rate</span><b>{money(pricing.ratePerHour, pricing)} / hour</b></div>
                {pricing.freeMinutes > 0 && <div className="rc-row"><span>Free time</span><b>{pricing.freeMinutes} min</b></div>}
                {pricing.minimumFee > 0 && <div className="rc-row"><span>Minimum</span><b>{money(pricing.minimumFee, pricing)}</b></div>}
                <div className="rc-rule" />
                <div className="rc-row rc-total"><span>TOTAL</span><b>{money(ticket.fee ?? 0, pricing)}</b></div>
              </>
            )}
            <div className="rc-rule" />
            <div className="rc-center rc-foot">Thank you · Drive safely</div>
            <div className="rc-center rc-small">{ticket.manual ? "Plate entered by staff" : "Plate read automatically"} · {pad(ticket.number, 6)}</div>
          </div>
        </div>
        <div className={s.receiptActions}>
          <button className="btn btn-primary" onClick={() => window.print()} autoFocus>Print receipt</button>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
