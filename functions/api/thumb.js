// Cloudflare Pages Function: /api/thumb (Proxy miniatures sans CORS)
export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const target = url.searchParams.get("url") || "";
  if (!/^https:\/\/(i\.ytimg\.com|yt3\.ggpht\.com|i1\.sndcdn\.com|.*audius)/i.test(target)) {
    return new Response("Invalid thumbnail URL", { status: 400 });
  }
  const upstream = await fetch(target);
  if (!upstream.ok) return new Response(null, { status: upstream.status });
  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": upstream.headers.get("content-type") || "image/jpeg",
      "Cache-Control": "public, max-age=86400",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
