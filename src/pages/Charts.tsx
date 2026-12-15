import { useMemo, useState } from "react";
import type { Transaction } from "../db";
import { ChartCard, Columns, DivergingBars, PairedColumns, PaceLines, StackedColumns } from "../components/ChartKit";
import { useBackLayer } from "../lib/back";
import {
  categoryMonths,
  incomeVsSpending,
  monthlyTotals,
  OTHER,
  paceCompare,
  purchaseSizes,
  vsUsual,
  WEEKDAYS,
  weekdayAverages,
} from "../lib/charts";
import { addDays, addMonths, daysBetween, monthKey, monthLabel } from "../lib/dates";
import { fmt } from "../lib/money";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const mon = (m: string) => MONTHS[Number(m.slice(5, 7)) - 1];
const longMonth = (m: string) =>
  ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][Number(m.slice(5, 7)) - 1];
const SIZE_SHORT = ["<500", "500–1k", "1k–2.5k", "2.5k–5k", "5k–10k", "10k+"];
const WEEKDAY_NAMES = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];

/** Full-screen set of charts for one month, opened from the Overview. */
export default function Charts({ txs, initialMonth, todayStr, onClose }: { txs: Transaction[]; initialMonth: string; todayStr: string; onClose: () => void }) {
  useBackLayer(true, onClose);
  const [month, setMonth] = useState(initialMonth);
  const thisMonth = monthKey(todayStr);
  const end = month === thisMonth ? todayStr : addDays(`${addMonths(month, 1)}-01`, -1);
  const prev = addMonths(month, -1);

  const data = useMemo(() => {
    const totals = monthlyTotals(txs, month, 12);
    return {
      totals,
      pace: paceCompare(txs, month, todayStr),
      cats: categoryMonths(txs, month, 6, 4),
      usual: vsUsual(txs, month, todayStr),
      weekdays: weekdayAverages(txs, end, 12),
      sizes: purchaseSizes(txs, `${month}-01`, end),
      inout: incomeVsSpending(txs, month, 6),
    };
  }, [txs, month, todayStr, end]);

  const { totals, pace, cats, usual, weekdays, sizes, inout } = data;
  const biggest = totals.months.reduce((b, m) => (m.value > (b?.value ?? -1) ? m : b), null as null | { month: string; value: number });
  const daysInMonth = daysBetween(`${month}-01`, `${addMonths(month, 1)}-01`);
  const topDay = weekdays.indexOf(Math.max(...weekdays));
  const purchases = sizes.reduce((s, b) => s + b.count, 0);
  const spent = sizes.reduce((s, b) => s + b.total, 0);
  const small = sizes[0].count + sizes[1].count;
  const bigShare = spent > 0 ? Math.round(((sizes[4].total + sizes[5].total) / spent) * 100) : 0;
  const ahead = pace.difference;

  return (
    <div className="screen" role="dialog" aria-label="Charts">
      <header className="screen-head">
        <button className="icon-btn" onClick={onClose} aria-label="Back">
          ‹
        </button>
        <h1>Charts</h1>
      </header>
      <div className="period-nav">
        <button className="icon-btn" onClick={() => setMonth(addMonths(month, -1))} aria-label="Previous month">
          ‹
        </button>
        <h2>{monthLabel(month)}</h2>
        <button className="icon-btn" onClick={() => setMonth(addMonths(month, 1))} disabled={month >= thisMonth} aria-label="Next month">
          ›
        </button>
      </div>

      <ChartCard
        id="months"
        title="Month by month"
        takeaway={
          totals.months.length > 1 && biggest
            ? `You spend about ${fmt(totals.average)} a month. ${monthLabel(biggest.month)} cost the most, ${fmt(biggest.value)}.`
            : "Once you have a few months of data, you can compare them here."
        }
        table={{ head: ["Month", "Spent"], rows: totals.months.map((m) => [monthLabel(m.month), m.value]) }}
      >
        <Columns
          ariaLabel="Spending per month"
          data={totals.months.map((m) => ({ key: m.month, label: mon(m.month), value: m.value }))}
          average={totals.months.length > 1 ? totals.average : undefined}
          highlight={month}
          labels={totals.months.length <= 7 ? "all" : "ends"}
          detail={(i) => (
            <>
              <strong>{fmt(totals.months[i].value)}</strong> <span className="muted">{monthLabel(totals.months[i].month)}</span>
            </>
          )}
        />
      </ChartCard>

      <ChartCard
        id="pace"
        title={`${longMonth(month)} against ${longMonth(prev)}`}
        takeaway={
          pace.lastMonth.length === 0
            ? "There's no data for last month yet, so this shows only the running total."
            : pace.day === 0
              ? "This month hasn't started yet."
              : `By day ${pace.day} you'd spent ${fmt(pace.thisMonth[pace.day - 1])}, ${fmt(Math.abs(ahead))} ${ahead >= 0 ? "more" : "less"} than by the same day in ${longMonth(prev)}.`
        }
        table={{
          head: ["Day", longMonth(month), longMonth(prev)],
          rows: Array.from({ length: Math.max(pace.thisMonth.length, pace.lastMonth.length) }, (_, i) => [
            String(i + 1),
            pace.thisMonth[i] != null ? fmt(pace.thisMonth[i]) : "–",
            pace.lastMonth[i] != null ? fmt(pace.lastMonth[i]) : "–",
          ]),
        }}
      >
        <PaceLines current={pace.thisMonth} previous={pace.lastMonth} daysInMonth={daysInMonth} monthName={mon(month)} prevName={mon(prev)} />
      </ChartCard>

      {cats.keys.length > 0 && (
        <ChartCard
          id="categories"
          title="Categories month by month"
          takeaway={`Your biggest category over these months is ${cats.labels[cats.keys[0]]}.`}
          table={{
            head: ["Month", ...cats.keys.map((k) => cats.labels[k])],
            rows: cats.rows.map((r) => [mon(r.month), ...cats.keys.map((k) => r.values[k])]),
          }}
        >
          <StackedColumns
            rows={cats.rows.map((r) => ({ key: r.month, label: mon(r.month), values: r.values, total: r.total }))}
            keys={cats.keys}
            labels={cats.labels}
            otherKey={OTHER}
            highlight={month}
          />
        </ChartCard>
      )}

      <ChartCard
        id="usual"
        title="Against a usual month"
        takeaway={
          usual.length === 0
            ? "This needs three months of history before it can compare."
            : usual[0].diff > 0
              ? `${usual[0].label} is up the most: ${fmt(usual[0].diff)} more than usual by this point.`
              : `${usual[0].label} moved the most: ${fmt(-usual[0].diff)} less than usual by this point.`
        }
        table={usual.length ? { head: ["Category", "This month", "Usual"], rows: usual.map((u) => [u.label, u.value, u.usual]) } : undefined}
      >
        {usual.length > 0 && <DivergingBars rows={usual.map((u) => ({ key: u.id, label: u.label, diff: u.diff, value: u.value, usual: u.usual }))} />}
      </ChartCard>

      <ChartCard
        id="weekdays"
        title="Day of the week"
        takeaway={weekdays.some((v) => v > 0) ? `${WEEKDAY_NAMES[topDay]} cost the most, about ${fmt(weekdays[topDay])} on average over the last 12 weeks.` : "No spending in the last 12 weeks."}
        table={{ head: ["Day", "Average"], rows: WEEKDAYS.map((d, i) => [d, weekdays[i]]) }}
      >
        <Columns
          ariaLabel="Average spending by day of the week"
          data={WEEKDAYS.map((d, i) => ({ key: d, label: d, value: weekdays[i] }))}
          labels="all"
          detail={(i) => (
            <>
              <strong>{fmt(weekdays[i])}</strong> <span className="muted">on an average {WEEKDAY_NAMES[i].slice(0, -1)}</span>
            </>
          )}
        />
      </ChartCard>

      <ChartCard
        id="sizes"
        title="Purchase sizes"
        takeaway={
          purchases === 0
            ? "No purchases this month yet."
            : `${small} of your ${purchases} purchases were under 1.000 RSD. Purchases of 5.000 RSD and up made ${bigShare}% of the money spent.`
        }
        table={{ head: ["Size (RSD)", "Purchases", "Spent"], rows: sizes.map((b) => [b.label, String(b.count), b.total]) }}
      >
        <Columns
          ariaLabel="Money spent by purchase size"
          data={sizes.map((b, i) => ({ key: b.label, label: SIZE_SHORT[i], value: b.total }))}
          labels="all"
          detail={(i) => (
            <>
              <strong>{fmt(sizes[i].total)}</strong>{" "}
              <span className="muted">
                in {sizes[i].count} purchase{sizes[i].count === 1 ? "" : "s"} of {sizes[i].label} RSD
              </span>
            </>
          )}
        />
      </ChartCard>

      <ChartCard
        id="inout"
        title="Money in and out"
        takeaway={
          inout.some((r) => r.income > 0)
            ? `In ${longMonth(month)}, ${inout[inout.length - 1].left >= 0 ? `${fmt(inout[inout.length - 1].left)} was left after spending` : `spending was ${fmt(-inout[inout.length - 1].left)} more than what came in`}.`
            : "No income recorded in these months."
        }
        table={{ head: ["Month", "In", "Spent", "Left"], rows: inout.map((r) => [mon(r.month), r.income, r.spending, r.left]) }}
      >
        <PairedColumns rows={inout.map((r) => ({ key: r.month, label: mon(r.month), a: r.income, b: r.spending }))} highlight={month} />
      </ChartCard>
    </div>
  );
}
