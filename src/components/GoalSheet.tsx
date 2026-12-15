import { useState } from "react";
import { addToGoal, goalProgress, newGoal, type Goal } from "../lib/goals";
import { shortDate, today } from "../lib/dates";
import { fmt, parseAmount } from "../lib/money";
import { Sheet } from "./ui";

/** Create a savings goal, or add to, edit or delete one. */
export function GoalSheet({
  goal,
  onSave,
  onDelete,
  onClose,
}: {
  goal?: Goal;
  onSave: (g: Goal) => Promise<void>;
  onDelete?: () => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(goal?.name ?? "");
  const [target, setTarget] = useState(goal ? String(goal.target).replace(".", ",") : "");
  const [deadline, setDeadline] = useState(goal?.deadline ?? "");
  const [move, setMove] = useState("");
  const [err, setErr] = useState("");
  const todayStr = today();
  const p = goal ? goalProgress(goal, todayStr) : null;

  async function saveDetails() {
    const t = parseAmount(target);
    if (!name.trim()) return setErr("Give the goal a name.");
    if (!Number.isFinite(t) || t <= 0) return setErr("Enter how much you want to save.");
    const base = goal ?? newGoal(name, t, undefined, todayStr);
    await onSave({ ...base, name: name.trim(), target: Math.round(t * 100) / 100, deadline: deadline || undefined });
    onClose();
  }

  async function moveMoney(sign: 1 | -1) {
    const v = parseAmount(move);
    if (!goal || !Number.isFinite(v) || v <= 0) return setErr("Enter an amount first.");
    await onSave(addToGoal(goal, sign * v, todayStr));
    setMove("");
    setErr("");
  }

  return (
    <Sheet title={goal ? goal.name : "New savings goal"} onClose={onClose}>
      {goal && p && (
        <>
          <div className="detail-amount">
            {fmt(p.saved)} <span className="muted small">of {fmt(goal.target)}</span>
          </div>
          <div className="row-input goal-move">
            <input inputMode="decimal" value={move} onChange={(e) => setMove(e.target.value)} placeholder="Amount (RSD)" aria-label="Amount to move" />
            <button className="primary" onClick={() => moveMoney(1)}>
              Put in
            </button>
            <button onClick={() => moveMoney(-1)}>Take out</button>
          </div>
          {goal.entries.length > 0 && (
            <ul className="list goal-log">
              {[...goal.entries].reverse().slice(0, 8).map((e, i) => (
                <li key={i}>
                  <span className="muted">{shortDate(e.date)}</span>
                  <span className={`num ${e.amount > 0 ? "pos" : ""}`}>
                    {e.amount > 0 ? "+" : "−"}
                    {fmt(Math.abs(e.amount))}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <h4>Details</h4>
        </>
      )}
      <div className="form">
        <label>
          What are you saving for?
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. New laptop" />
        </label>
        <div className="row2">
          <label>
            Amount (RSD)
            <input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="90.000" />
          </label>
          <label>
            By (optional)
            <input type="date" value={deadline} min={todayStr} onChange={(e) => setDeadline(e.target.value)} />
          </label>
        </div>
      </div>
      {err && <p className="error small">{err}</p>}
      <div className="sheet-actions">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={saveDetails}>
          {goal ? "Save changes" : "Create goal"}
        </button>
      </div>
      {goal && onDelete && (
        <button
          className="danger"
          onClick={async () => {
            if (!confirm(`Delete the goal "${goal.name}"? Your transactions aren't touched.`)) return;
            await onDelete();
            onClose();
          }}
        >
          Delete goal
        </button>
      )}
    </Sheet>
  );
}
