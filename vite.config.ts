import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      registerType: "autoUpdate",
      injectManifest: { maximumFileSizeToCacheInBytes: 8 * 1024 * 1024 },
      manifest: {
        name: "Spending",
        short_name: "Spending",
        description: "Personal spending tracker",
        start_url: "/",
        display: "standalone",
        background_color: "#f5f3ee",
        theme_color: "#14382b",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
        // Lets Android's share sheet send an NLB statement PDF or a receipt photo straight into the app.
        share_target: {
          action: "/share-target",
          method: "POST",
          enctype: "multipart/form-data",
          params: { files: [{ name: "files", accept: ["application/pdf", "image/*"] }] },
        },
      } as never,
    }),
  ],
});
