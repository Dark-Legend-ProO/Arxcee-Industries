import express from "express";
import cors from "cors";
import { Innertube, UniversalCache } from "youtubei.js";

const app = express();
app.use(cors());

const PORT = process.env.PORT || 3000;
let yt = null;

async function getYT() {
  if (!yt) {
    yt = await Innertube.create({
      cache: new UniversalCache(false),
      generate_session_locally: true,
      retrieve_player: true
    });
  }
  return yt;
}

app.get("/", (req, res) => {
  res.json({ ok: true, service: "arxcee-music-backend" });
});

app.get("/search", async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (!q) return res.json({ tracks: [] });
  try {
    const client = await getYT();
    const results = await client.music.search(q, { type: "song" });
    const items = results?.contents?.[0]?.contents || [];
    const tracks = items
      .filter((it) => it && it.id && it.title)
      .slice(0, 20)
      .map((it) => {
        const thumbs = it.thumbnails || [];
        const bestThumb = (thumbs[thumbs.length - 1]?.url || thumbs[0]?.url || "")
          .replace(/=w\d+-h\d+[^&]*/i, "=w600-h600-l90-rj");
        const artists = Array.isArray(it.artists)
          ? it.artists.map((a) => a.name).filter(Boolean).join(", ")
          : (it.author?.name || "");
        return {
          videoId: it.id,
          trackName: it.title,
          artistName: artists,
          artworkUrl100: bestThumb,
          duration: it.duration?.text || "",
          source: "yt"
        };
      });
    res.json({ tracks });
  } catch (err) {
    res.status(500).json({ error: "search_failed", message: err?.message || "" });
  }
});

app.get("/stream", async (req, res) => {
  const id = String(req.query.id || "").trim();
  if (!id) return res.status(400).json({ error: "missing_id" });
  try {
    const client = await getYT();
    const clientsToTry = ["IOS", "ANDROID", "TV", "YTMUSIC", "WEB"];
    let info = null;
    let lastErr = null;

    for (const c of clientsToTry) {
      try {
        const candidate = await client.getBasicInfo(id, { client: c });
        const fmt = candidate.chooseFormat({ type: "audio", quality: "best" });
        if (fmt) {
          info = { candidate, fmt };
          break;
        }
      } catch (e) {
        lastErr = e;
      }
    }

    if (!info) {
      return res.status(502).json({ error: "no_client_worked", message: lastErr?.message || "" });
    }

    const { fmt } = info;
    const mime = fmt.mime_type?.split(";")[0] || "audio/mp4";
    const range = req.headers.range;
    const directUrl = await fmt.decipher(client.session.player);

    const fetchHeaders = { "User-Agent": "Mozilla/5.0" };
    if (range) fetchHeaders.Range = range;

    const upstream = await fetch(directUrl, { headers: fetchHeaders });
    if (!upstream.ok && upstream.status !== 206) {
      return res.status(upstream.status).json({ error: "upstream_failed", status: upstream.status });
    }

    res.status(upstream.status);
    res.setHeader("Content-Type", mime);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "public, max-age=3600");
    const contentLength = upstream.headers.get("content-length");
    const contentRange = upstream.headers.get("content-range");
    if (contentLength) res.setHeader("Content-Length", contentLength);
    if (contentRange) res.setHeader("Content-Range", contentRange);

    if (!upstream.body) return res.end();
    const reader = upstream.body.getReader();
    const pump = async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!res.write(value)) {
          await new Promise((r) => res.once("drain", r));
        }
      }
      res.end();
    };
    req.on("close", () => reader.cancel().catch(() => {}));
    await pump();
  } catch (err) {
    res.status(500).json({ error: "stream_failed", message: err?.message || "" });
  }
});

app.get("/lyrics", async (req, res) => {
  const track = String(req.query.track || "").trim();
  const artist = String(req.query.artist || "").trim();
  if (!track) return res.json({});
  try {
    const r = await fetch(
      `https://lrclib.net/api/get?track_name=${encodeURIComponent(track)}&artist_name=${encodeURIComponent(artist)}`,
      { headers: { "User-Agent": "ArxceeMusic/1.0" } }
    );
    if (r.ok) return res.json(await r.json());
    const sr = await fetch(
      `https://lrclib.net/api/search?q=${encodeURIComponent(`${track} ${artist}`.trim())}`,
      { headers: { "User-Agent": "ArxceeMusic/1.0" } }
    );
    return res.json(await sr.json());
  } catch (_) {
    res.json({});
  }
});

app.listen(PORT, () => {
  console.log(`Arxcee Music Backend running on :${PORT}`);
});
