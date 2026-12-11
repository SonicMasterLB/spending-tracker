import { useEffect, useRef, useState } from "react";
import { Spinner } from "../components/ui";
import { ask, type ChatTurn } from "../lib/chat";
import { describeError } from "../lib/claude";

const STARTERS = [
  "How much did I spend on food this month, groceries and eating out together?",
  "What are my biggest recurring costs?",
  "Where could I save 10.000 RSD a month?",
  "How does this week compare to my usual week?",
];

// Kept in memory only while the app is open; a fresh visit starts a fresh chat.
let saved: ChatTurn[] = [];

export default function Ask() {
  const [turns, setTurns] = useState<ChatTurn[]>(saved);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    saved = turns;
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, busy]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setInput("");
    setError("");
    const history = turns;
    setTurns([...history, { role: "user", text: q }]);
    setBusy(true);
    try {
      const answer = await ask(history, q);
      setTurns((t) => [...t, { role: "assistant", text: answer }]);
    } catch (e) {
      setError(describeError(e));
      setTurns(history); // let them retry the same question
      setInput(q);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="page chat-page">
      <div className="chat-head">
        <h1>Ask</h1>
        {turns.length > 0 && (
          <button className="link" onClick={() => setTurns([])}>
            New chat
          </button>
        )}
      </div>

      {turns.length === 0 && (
        <div className="starters">
          <p className="muted">Ask anything about your spending. Claude looks up the numbers itself.</p>
          {STARTERS.map((s) => (
            <button key={s} className="starter" onClick={() => send(s)}>
              {s}
            </button>
          ))}
        </div>
      )}

      <div className="messages">
        {turns.map((t, i) => (
          <div key={i} className={`bubble ${t.role}`}>
            {t.text}
          </div>
        ))}
        {busy && <Spinner label="Looking through your data…" />}
        {error && <p className="error">{error}</p>}
        <div ref={endRef} />
      </div>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask about your spending" disabled={busy} />
        <button className="primary" disabled={busy || !input.trim()}>
          Send
        </button>
      </form>
    </section>
  );
}
