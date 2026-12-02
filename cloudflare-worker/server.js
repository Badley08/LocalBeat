import { onRequestGet as search } from "../functions/api/search.js";
import { onRequestGet as stream } from "../functions/api/stream.js";
import { onRequestGet as thumb } from "../functions/api/thumb.js";

const apiRoutes = new Map([
  ["/api/search", search],
  ["/api/stream", stream],
  ["/api/thumb", thumb],
]);

function withCors(response) {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Range, Content-Type");
  headers.set("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(payload, status) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      if (request.method === "OPTIONS") {
        return withCors(new Response(null, { status: 204 }));
      }
      if (request.method !== "GET") {
        return withCors(new Response("Method Not Allowed", {
          status: 405,
          headers: { Allow: "GET, OPTIONS" },
        }));
      }

      const handler = apiRoutes.get(url.pathname);
      if (!handler) return withCors(new Response("Not Found", { status: 404 }));

      const source = (url.searchParams.get("source") || "youtube").toLowerCase();
      if (source !== "youtube") {
        return withCors(jsonResponse({ error: "Seule la recherche YouTube est disponible sur Workers." }, 501));
      }

      try {
        return withCors(await handler({ request, env }));
      } catch (error) {
        console.error(`Erreur API ${url.pathname}:`, error);
        return withCors(jsonResponse({ error: error.message || "Erreur serveur" }, 502));
      }
    }

    return new Response("Not Found", { status: 404 });
  },
};
