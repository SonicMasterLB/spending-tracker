/// <reference lib="webworker" />
import { precacheAndRoute, createHandlerBoundToURL } from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";

declare let self: ServiceWorkerGlobalScope;

self.skipWaiting();
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

precacheAndRoute(self.__WB_MANIFEST);
registerRoute(new NavigationRoute(createHandlerBoundToURL("/index.html"), { denylist: [/^\/share-target/] }));

// Android's share sheet POSTs the shared file here. Park it in a cache and
// open the app, which picks it up from the same cache.
export const SHARE_CACHE = "shared-files";

self.addEventListener("fetch", (event: FetchEvent) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "POST" || url.pathname !== "/share-target") return;
  event.respondWith(
    (async () => {
      const form = await event.request.formData();
      const files = form.getAll("files").filter((f): f is File => f instanceof File);
      const cache = await caches.open(SHARE_CACHE);
      await Promise.all(
        files.map((f, i) =>
          cache.put(
            `/shared/${i}`,
            new Response(f, { headers: { "content-type": f.type, "x-file-name": encodeURIComponent(f.name) } }),
          ),
        ),
      );
      return Response.redirect("/?shared=1", 303);
    })(),
  );
});
