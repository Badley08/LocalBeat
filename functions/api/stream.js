// Cloudflare Pages Function: /api/stream (Résolution audio pur JS pour Edge Workers)
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

async function resolveYouTubeEdge(videoId) {
  const html = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
    headers: { "User-Agent": UA, Cookie: "CONSENT=YES+" },
  }).then((r) => r.text());
  const key = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
  const clients = [
    {
      clientName: "IOS",
      clientVersion: "19.29.1",
      ua: "com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)",
    },
    {
      clientName: "ANDROID_VR",
      clientVersion: "1.56.21",
      ua: "com.google.android.apps.youtube.vr.oculus/1.56.21 (Linux; U; Android 12L) gzip",
    },
  ];
  for (const c of clients) {
    const res = await fetch(`https://www.youtube.com/youtubei/v1/player?key=${key || ""}&prettyPrint=false`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": c.ua },
      body: JSON.stringify({ videoId, context: { client: { clientName: c.clientName, clientVersion: c.clientVersion } } }),
    });
    if (!res.ok) continue;
    const data = await res.json();
    const fmts = (data?.streamingData?.adaptiveFormats || [])
      .filter((f) => f.url && f.mimeType?.startsWith("audio/"))
      .sort((a, b) => (b.mimeType.includes("audio/mp4") ? 1 : 0) - (a.mimeType.includes("audio/mp4") ? 1 : 0) || (b.bitrate || 0) - (a.bitrate || 0));
    if (fmts.length) return { url: fmts[0].url, mime: fmts[0].mimeType.split(";")[0] };
  }
  throw new Error("Flux audio indisponible");
}

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id") || "";
  const dl = url.searchParams.get("dl") || "";
  if (!id) return new Response("Missing id", { status: 400 });

  try {
    const { url: audioUrl, mime } = await resolveYouTubeEdge(id);
    const headers = { "User-Agent": UA };
    if (request.headers.get("range")) headers.Range = request.headers.get("range");
    const upstream = await fetch(audioUrl, { headers });
    const out = new Headers({
      "Content-Type": upstream.headers.get("content-type") || mime,
      "Accept-Ranges": "bytes",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
    });
    for (const h of ["content-length", "content-range"]) {
      const v = upstream.headers.get(h);
      if (v) out.set(h, v);
    }
    if (dl) out.set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(dl)}`);
    return new Response(upstream.body, { status: upstream.status, headers: out });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), { status: 502, headers: { "Content-Type": "application/json" } });
  }
}
