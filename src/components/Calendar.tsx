import { useMemo } from "react";
import type { Transaction } from "../db";
import { monthCalendar } from "../lib/calendar";
import { fmt } from "../lib/money";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** A month of days shaded by spending, with no-spend days and the current streak. Tap a day for its transactions. */
export function SpendCalendar({
  txs,
  month,
  todayStr,
  onDay,
}: {
  txs: Transaction[];
  month: string;
  todayStr: string;
  onDay: (date: string) => void;
}) {
  const cal = useMemo(() => monthCalendar(txs, month, todayStr), [txs, month, todayStr]);
  const inProgress = cal.weeks.flat().some((d) => d?.future);

  return (
    <div className="calendar">
      <div className="cal-stats">
        <div>
          <span className="cal-big num">{cal.noSpendDays}</span>
          <span className="muted small">no-spend days</span>
        </div>
        <div>
          <span className="cal-big num">{inProgress ? cal.streak : cal.longestStreak}</span>
          <span className="muted small">{inProgress ? "in a row, up to today" : "longest run"}</span>
        </div>
      </div>
      <div className="cal-grid" role="grid" aria-label="Spending by day">
        {WEEKDAYS.map((w) => (
          <span key={w} className="cal-wd" aria-hidden>
            {w.slice(0, 2)}
          </span>
        ))}
        {cal.weeks.flat().map((d, i) =>
          d ? (
            <button
              key={d.date}
              className={`cal-day l${d.level}${d.future ? " future" : ""}${d.date === todayStr ? " today" : ""}`}
              disabled={d.future}
              onClick={() => onDay(d.date)}
              aria-label={`${Number(d.date.slice(8))}: ${d.value > 0 ? fmt(d.value) : "nothing spent"}`}
            >
              {Number(d.date.slice(8))}
            </button>
          ) : (
            <span key={`pad${i}`} className="cal-pad" />
          ),
        )}
      </div>
      <p className="muted small">Darker days cost more. Bills and subscriptions that come out on their own don't break a no-spend day.</p>
    </div>
  );
}
