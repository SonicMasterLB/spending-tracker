import { useEffect, useRef, useState } from "react";
import { Spinner } from "../components/ui";
import { ask, type ChatTurn } from "../lib/chat";
import { describeError } from "../lib/claude";
import { getSetting, setSetting } from "../db";

const STARTERS = [
  "How much did I spend on food this month, groceries and eating out together?",
  "What are my biggest recurring costs?",
  "Where could I save 10.000 RSD a month?",
  "How does this week compare to my usual week?",
];

// The last chat is saved on the phone so it survives closing the app.
// "New chat" clears it. Only the newest turns are kept.
const SAVED_KEY = "chatTurns";
const MAX_SAVED = 100;
let saved: ChatTurn[] | null = null;

export default function Ask() {
  const [turns, setTurns] = useState<ChatTurn[]>(saved ?? []);
  const [loaded, setLoaded] = useState(saved !== null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [streaming, setStreaming] = useState("");
  const [error, setError] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (loaded) return;
    getSetting<ChatTurn[]>(SAVED_KEY, []).then((t) => {
      saved = t;
      setTurns(t);
      setLoaded(true);
    });
  }, [loaded]);

  useEffect(() => {
    if (!loaded) return;
    saved = turns.slice(-MAX_SAVED);
    setSetting(SAVED_KEY, saved);
  }, [turns, loaded]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, busy, streaming]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy || !loaded) return;
    setInput("");
    setError("");
    const history = turns;
    setTurns([...history, { role: "user", text: q }]);
    setBusy(true);
    try {
      const answer = await ask(history, q, setStreaming);
      setTurns((t) => [...t, { role: "assistant", text: answer }]);
    } catch (e) {
      setError(describeError(e));
      setTurns(history); // let them retry the same question
      setInput(q);
    } finally {
      setStreaming("");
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

      {loaded && turns.length === 0 && (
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
        {busy && streaming && <div className="bubble assistant">{streaming}</div>}
        {busy && !streaming && <Spinner label="Looking through your data…" />}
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
