import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import App from "./App";
import "@fontsource-variable/onest";
import "@fontsource-variable/unbounded";
import "./styles.css";

registerSW({ immediate: true });

// Ask the browser not to evict our data when the phone is low on space.
navigator.storage?.persist?.().catch(() => {});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
