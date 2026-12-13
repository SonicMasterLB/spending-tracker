import { useEffect, useState } from "react";
import { useBackLayer } from "./lib/back";
import Overview from "./pages/Overview";
import Activity from "./pages/Activity";
import Add from "./pages/Add";
import Ask from "./pages/Ask";
import Settings from "./pages/Settings";

export type Tab = "overview" | "activity" | "add" | "ask" | "settings";

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "overview", label: "Overview", icon: "M4 19V9m6 10V5m6 14v-7m4 7H2" },
  { id: "activity", label: "Activity", icon: "M4 6h16M4 12h16M4 18h10" },
  { id: "add", label: "Add", icon: "M12 5v14M5 12h14" },
  { id: "ask", label: "Ask", icon: "M4 5h16v11H9l-5 4z" },
  { id: "settings", label: "Settings", icon: "M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4" },
];

/** Files shared into the app from Android's share sheet, parked by the service worker. */
async function takeSharedFiles(): Promise<File[]> {
  if (!("caches" in window)) return [];
  const cache = await caches.open("shared-files");
  const keys = await cache.keys();
  const files: File[] = [];
  for (const req of keys) {
    const res = await cache.match(req);
    if (!res) continue;
    const blob = await res.blob();
    const name = decodeURIComponent(res.headers.get("x-file-name") ?? "shared");
    files.push(new File([blob], name, { type: res.headers.get("content-type") ?? blob.type }));
    await cache.delete(req);
  }
  return files;
}

export default function App() {
  const [tab, setTab] = useState<Tab>("overview");
  const [shared, setShared] = useState<File | null>(null);

  // Back from any other tab returns to the Overview before it leaves the app.
  useBackLayer(tab !== "overview", () => setTab("overview"));

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!params.has("shared")) return;
    history.replaceState(null, "", "/");
    takeSharedFiles().then((files) => {
      if (files[0]) {
        setShared(files[0]);
        setTab("add");
      }
    });
  }, []);

  return (
    <div className="app">
      <main className="content">
        {tab === "overview" && <Overview onNavigate={setTab} />}
        {tab === "activity" && <Activity />}
        {tab === "add" && <Add sharedFile={shared} onSharedHandled={() => setShared(null)} onDone={() => setTab("activity")} />}
        {tab === "ask" && <Ask />}
        {tab === "settings" && <Settings />}
      </main>
      <nav className="tabbar">
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? "active" : ""} onClick={() => setTab(t.id)} aria-label={t.label}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d={t.icon} />
            </svg>
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
