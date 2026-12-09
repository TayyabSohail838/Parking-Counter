"use client";

import { useEffect, useState } from "react";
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
export function Receipt({ ticket, pricing, onClose, autoPrint, waiting = 0 }: {
  ticket: Ticket;
  pricing: Pricing;
  onClose: () => void;
  autoPrint?: boolean;
  /** more receipts queued behind this one */
  waiting?: number;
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
  const [saving, setSaving] = useState(false);
  const savePdf = async () => {
    setSaving(true);
    try {
      await downloadReceiptPdf(ticket, pricing);
    } finally {
      setSaving(false);
    }
  };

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
            {ticket.unreadExit || ticket.noEntry ? (
              <>
                <div className="rc-row"><span>Exit</span><b>{fmtTime(exit)}</b></div>
                <div className="rc-note">{exceptionNote(ticket)}</div>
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
          <button className="btn" onClick={() => void savePdf()} disabled={saving}>{saving ? "Saving…" : "Save as PDF"}</button>
          <button className="btn" onClick={onClose}>{waiting > 0 ? `Next receipt (${waiting} waiting)` : "Close"}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const exceptionNote = (t: Ticket) => t.unreadExit
  ? "The plate could not be read, so no ticket was closed. Check the car out by hand under Cars inside."
  : "No entry was recorded for this plate. Check the plate or add the entry time by hand.";

/**
 * The same slip as a PDF file (80 mm wide, like the printed one), saved straight
 * to the device. jsPDF is loaded only when someone asks for a PDF.
 */
async function downloadReceiptPdf(ticket: Ticket, pricing: Pricing) {
  const { jsPDF } = await import("jspdf");
  const exit = ticket.exit ?? ticket.entry;
  const W = 80, M = 6;
  const rows: Array<[string, string] | "rule" | { center: string; size: number; bold?: boolean } | { note: string }> = [
    { center: pricing.lotName, size: 13, bold: true },
    { center: "PARKING RECEIPT", size: 9 },
    "rule",
    ["Receipt no.", pad(ticket.number, 6)],
    ["Date", fmtDate(exit)],
    "rule",
    { center: "VEHICLE", size: 8 },
    { center: ticket.plate, size: 18, bold: true },
    "rule",
  ];
  if (ticket.unreadExit || ticket.noEntry) {
    rows.push(["Exit", fmtTime(exit)], { note: exceptionNote(ticket) });
  } else {
    rows.push(
      ["Entry", fmtDate(ticket.entry) === fmtDate(exit) ? fmtTime(ticket.entry) : `${fmtDate(ticket.entry)} ${fmtTime(ticket.entry)}`],
      ["Exit", fmtTime(exit)],
      ["Duration", fmtStay(exit - ticket.entry)],
      "rule",
      ["Rate", `${money(pricing.ratePerHour, pricing)} / hour`],
    );
    if (pricing.freeMinutes > 0) rows.push(["Free time", `${pricing.freeMinutes} min`]);
    if (pricing.minimumFee > 0) rows.push(["Minimum", money(pricing.minimumFee, pricing)]);
    rows.push("rule", { center: `TOTAL  ${money(ticket.fee ?? 0, pricing)}`, size: 14, bold: true });
  }
  rows.push("rule", { center: "Thank you · Drive safely", size: 9 },
    { center: `${ticket.manual ? "Plate entered by staff" : "Plate read automatically"} · ${pad(ticket.number, 6)}`, size: 7 });

  // measure first so the page is exactly as long as the slip
  const height = rows.reduce<number>((h, r) => h + (r === "rule" ? 4 : Array.isArray(r) ? 6 : "note" in r ? 16 : r.size * 0.55 + 2), M * 2);
  const doc = new jsPDF({ unit: "mm", format: [W, Math.max(100, height)] });
  let y = M;
  for (const r of rows) {
    if (r === "rule") {
      doc.setDrawColor(150);
      doc.line(M, y + 1.5, W - M, y + 1.5);
      y += 4;
    } else if (Array.isArray(r)) {
      doc.setFont("helvetica", "normal").setFontSize(9);
      doc.text(r[0], M, y + 4);
      doc.setFont("helvetica", "bold").text(r[1], W - M, y + 4, { align: "right" });
      y += 6;
    } else if ("note" in r) {
      doc.setFont("helvetica", "normal").setFontSize(8);
      doc.text(doc.splitTextToSize(r.note, W - M * 2), M, y + 4);
      y += 16;
    } else {
      doc.setFont("helvetica", r.bold ? "bold" : "normal").setFontSize(r.size);
      doc.text(r.center, W / 2, y + r.size * 0.4, { align: "center" });
      y += r.size * 0.55 + 2;
    }
  }
  doc.save(`receipt-${pad(ticket.number, 6)}-${ticket.plate}.pdf`);
}
