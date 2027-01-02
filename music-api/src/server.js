import "dotenv/config";
import { randomUUID } from "node:crypto";
import path from "node:path";
import express from "express";
import pg from "pg";
import { cert, getApps, initializeApp, applicationDefault } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const { Pool } = pg;
const app = express();
const port = Number(process.env.PORT || 3000);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adminEmail = (process.env.ADMIN_EMAIL || "leikezea2007@gmail.com").trim().toLowerCase();
const adminFirebaseUid = process.env.ADMIN_FIREBASE_UID || "pYsAQOHg5ygXWKd67JUJdIub3Ds2";
const bucketName = process.env.R2_BUCKET_NAME || "music-tracks";
const audioTypes = new Set(["audio/mp4", "audio/mpeg", "audio/flac", "audio/ogg", "audio/wav"]);
const coverTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
const origins = (process.env.CORS_ORIGINS || process.env.MUPHIC_WEB_ORIGIN || "*")
  .split(",")
  .map((origin) => origin.trim().replace(/\/+$/, ""));

const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const firebaseClientEmail = process.env.FIREBASE_CLIENT_EMAIL;
const firebasePrivateKey = process.env.FIREBASE_PRIVATE_KEY;
const firebaseProjectId = process.env.FIREBASE_PROJECT_ID;
const hasSplitFirebaseConfig = Boolean(firebaseClientEmail || firebasePrivateKey || firebaseProjectId);
if (!serviceAccountJson && hasSplitFirebaseConfig &&
    !(firebaseClientEmail && firebasePrivateKey && firebaseProjectId)) {
  throw new Error(
    "Set FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY, and FIREBASE_PROJECT_ID together, or provide FIREBASE_SERVICE_ACCOUNT_JSON.",
  );
}
const firebaseCredential = serviceAccountJson
  ? cert(JSON.parse(serviceAccountJson))
  : hasSplitFirebaseConfig
    ? cert({
        projectId: firebaseProjectId,
        clientEmail: firebaseClientEmail,
        privateKey: firebasePrivateKey.replace(/\\n/g, "\n"),
      })
    : applicationDefault();
if (getApps().length === 0) initializeApp({ credential: firebaseCredential });
const firebaseAuth = getAuth();

let s3Client;
const r2AccountId = process.env.R2_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID;
const r2PublicBaseUrl = process.env.R2_PUBLIC_BASE_URL || process.env.R2_PUBLIC_URL;

function getS3Client() {
  if (!r2AccountId || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY) {
    const error = new Error("R2 is not configured. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY.");
    error.status = 503;
    throw error;
  }
  if (!s3Client) {
    s3Client = new S3Client({
      region: "auto",
      endpoint: `https://${r2AccountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
      },
    });
  }
  return s3Client;
}

function publicUrl(objectKey) {
  if (!objectKey) return null;
  const base = r2PublicBaseUrl?.replace(/\/+$/, "");
  return base ? `${base}/${objectKey.split("/").map(encodeURIComponent).join("/")}` : null;
}

app.disable("x-powered-by");
app.use((req, res, next) => {
  const origin = req.get("origin");
  if (origins.includes("*")) res.set("Access-Control-Allow-Origin", "*");
  else if (origin && origins.includes(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
  }
  res.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: "1mb" }));

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function requireFirebaseAuth(req, res, next) {
  const authorization = req.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) return res.status(401).json({ error: "A Firebase bearer token is required." });
  void firebaseAuth.verifyIdToken(match[1]).then((claims) => {
    req.firebaseUser = claims;
    next();
  }).catch((error) => {
    console.warn("Firebase token verification failed:", error.message);
    res.status(401).json({ error: "The Firebase token is invalid or expired." });
  });
}

function requireAdmin(req, res, next) {
  const user = req.firebaseUser;
  const email = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  if (user.uid !== adminFirebaseUid || email !== adminEmail) {
    return res.status(403).json({ error: "Administrator access is required." });
  }
  void pool.query(
    `SELECT id, firebase_uid, email, display_name, avatar_url
       FROM public.users
      WHERE firebase_uid = $1 AND lower(email) = $2
      LIMIT 1`,
    [user.uid, email],
  ).then(({ rows }) => {
    if (!rows[0]) return res.status(403).json({ error: "Sync this owner account before uploading." });
    req.neonUser = rows[0];
    next();
  }).catch(next);
}

function requireNeonUser(req, res, next) {
  const user = req.firebaseUser;
  void pool.query(
    "SELECT id FROM public.users WHERE firebase_uid = $1 LIMIT 1",
    [user.uid],
  ).then(({ rows }) => {
    if (!rows[0]) return res.status(403).json({ error: "Sync your profile before using this feature." });
    req.neonUser = rows[0];
    next();
  }).catch(next);
}

const trackSelect = `
  SELECT t.id, t.artist_id, t.album_id, t.title, t.duration_sec,
         t.play_count, t.audio_key, t.cover_key,
         primary_artist.name AS artist_name, primary_artist.bio AS artist_bio,
         album.title AS album_title, album.release_date AS album_release_date,
         COALESCE(
           (SELECT json_agg(json_build_object('id', credit_artist.id, 'name', credit_artist.name)
                            ORDER BY credit."position")
              FROM public.track_artists AS credit
              JOIN public.artists AS credit_artist ON credit_artist.id = credit.artist_id
             WHERE credit.track_id = t.id),
           json_build_array(json_build_object('id', primary_artist.id, 'name', primary_artist.name))
         ) AS artists
    FROM public.tracks AS t
    JOIN public.artists AS primary_artist ON primary_artist.id = t.artist_id
    LEFT JOIN public.albums AS album ON album.id = t.album_id`;

function presentTrack(row) {
  const { audio_key: audioKey, cover_key: coverKey, ...track } = row;
  return {
    ...track,
    play_count: Number(track.play_count),
    audio_url: publicUrl(audioKey),
    cover_url: publicUrl(coverKey),
  };
}

async function fetchTracks(where = "", values = [], suffix = "") {
  const ordering = suffix.startsWith("ORDER BY")
    ? suffix
    : `ORDER BY t.created_at DESC ${suffix}`;
  const { rows } = await pool.query(
    `${trackSelect} ${where} ${ordering}`,
    values,
  );
  return rows.map(presentTrack);
}

function normalizedSlug(value) {
  if (typeof value !== "string") return "";
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}

function presignObjectKey(kind, filename, artistSlug, titleSlug) {
  const safeFilename = path.posix.basename(filename.replace(/\\/g, "/"));
  const extension = path.posix.extname(safeFilename).replace(/[^.a-zA-Z0-9]/g, "").slice(0, 12);
  const label = [normalizedSlug(artistSlug), normalizedSlug(titleSlug)].filter(Boolean).join("-");
  const name = [label, randomUUID()].filter(Boolean).join("-") + extension.toLowerCase();
  return `${kind === "audio" ? "tracks" : "covers"}/${name}`;
}

app.get("/health", (_req, res) => res.json({ status: "ok" }));

app.post("/auth/sync", requireFirebaseAuth, asyncRoute(async (req, res) => {
  const firebaseUser = req.firebaseUser;
  const email = typeof firebaseUser.email === "string" ? firebaseUser.email.trim() : "";
  if (!email) return res.status(400).json({ error: "The Firebase account must have an email address." });
  const displayName = typeof req.body?.display_name === "string" && req.body.display_name.trim()
    ? req.body.display_name.trim().slice(0, 200)
    : email.split("@")[0];
  const avatarUrl = typeof req.body?.avatar_url === "string" ? req.body.avatar_url.slice(0, 2048) : null;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: matched } = await client.query(
      `SELECT id, firebase_uid FROM public.users
        WHERE firebase_uid = $1 OR lower(email) = lower($2)
        LIMIT 1 FOR UPDATE`,
      [firebaseUser.uid, email],
    );
    if (matched[0]?.firebase_uid && matched[0].firebase_uid !== firebaseUser.uid) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This email is linked to another Firebase account." });
    }
    const { rows } = matched[0]
      ? await client.query(
          `UPDATE public.users
              SET email = $2, firebase_uid = $1, display_name = $3, avatar_url = $4, updated_at = now()
            WHERE id = $5
            RETURNING id, firebase_uid, email, display_name, avatar_url`,
          [firebaseUser.uid, email, displayName, avatarUrl, matched[0].id],
        )
      : await client.query(
          `INSERT INTO public.users (firebase_uid, email, display_name, avatar_url)
           VALUES ($1, $2, $3, $4)
           RETURNING id, firebase_uid, email, display_name, avatar_url`,
          [firebaseUser.uid, email, displayName, avatarUrl],
        );
    await client.query("COMMIT");
    const profile = rows[0];
    profile.is_admin = profile.firebase_uid === adminFirebaseUid &&
      profile.email.trim().toLowerCase() === adminEmail &&
      Boolean(firebaseUser.email && firebaseUser.uid === adminFirebaseUid);
    res.json({ profile });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.get("/tracks", asyncRoute(async (_req, res) => {
  res.json({ tracks: await fetchTracks() });
}));

app.get("/artists", asyncRoute(async (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const values = query ? [`%${query}%`] : [];
  const { rows } = await pool.query(
    `SELECT id, name, bio, avatar_key
       FROM public.artists
      ${query ? "WHERE name ILIKE $1" : ""}
      ORDER BY name
      LIMIT 100`,
    values,
  );
  res.json({ artists: rows.map(({ avatar_key: avatarKey, ...artist }) => ({
    ...artist,
    avatar_url: publicUrl(avatarKey),
  })) });
}));

app.get("/search", asyncRoute(async (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (!query) return res.json({ tracks: [], artists: [], albums: [] });
  const needle = `%${query}%`;
  const [tracks, artistResults, albumResults] = await Promise.all([
    fetchTracks("WHERE t.title ILIKE $1 OR primary_artist.name ILIKE $1 OR album.title ILIKE $1", [needle], "LIMIT 50"),
    pool.query(
      `SELECT id, name, bio, avatar_key FROM public.artists
        WHERE name ILIKE $1 ORDER BY name LIMIT 20`,
      [needle],
    ),
    pool.query(
      `SELECT album.id, album.artist_id, album.title, artist.name AS artist_name, album.cover_key
         FROM public.albums AS album
         JOIN public.artists AS artist ON artist.id = album.artist_id
        WHERE album.title ILIKE $1 OR artist.name ILIKE $1
        ORDER BY album.title LIMIT 20`,
      [needle],
    ),
  ]);
  res.json({
    tracks,
    artists: artistResults.rows.map(({ avatar_key: avatarKey, ...artist }) => ({
      ...artist,
      avatar_url: publicUrl(avatarKey),
    })),
    albums: albumResults.rows.map(({ cover_key: coverKey, ...album }) => ({
      ...album,
      cover_url: publicUrl(coverKey),
    })),
  });
}));

app.get("/playlists/:playlistId/tracks", requireFirebaseAuth, requireNeonUser, asyncRoute(async (req, res) => {
  const { rows: ownsPlaylist } = await pool.query(
    "SELECT 1 FROM public.playlists WHERE id = $1 AND user_id = $2",
    [req.params.playlistId, req.neonUser.id],
  );
  if (!ownsPlaylist.length) return res.status(404).json({ error: "Playlist not found." });
  const tracks = await fetchTracks(
    `JOIN public.playlist_tracks AS playlist_track ON playlist_track.track_id = t.id
      WHERE playlist_track.playlist_id = $1`,
    [req.params.playlistId],
    'ORDER BY playlist_track."position"',
  );
  res.json({ tracks });
}));

app.get("/playlists", requireFirebaseAuth, requireNeonUser, asyncRoute(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, name, description
       FROM public.playlists
      WHERE user_id = $1
      ORDER BY created_at DESC`,
    [req.neonUser.id],
  );
  res.json({ playlists: rows });
}));

app.post("/playlists", requireFirebaseAuth, requireNeonUser, asyncRoute(async (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const description = typeof req.body?.description === "string" ? req.body.description.trim() : "";
  if (!name || name.length > 120) {
    return res.status(400).json({ error: "Playlist name is required and must be 120 characters or fewer." });
  }
  const { rows } = await pool.query(
    `INSERT INTO public.playlists (user_id, name, description)
     VALUES ($1, $2, $3)
     RETURNING id, name, description`,
    [req.neonUser.id, name, description || null],
  );
  res.status(201).json({ playlist: rows[0] });
}));

app.post("/playlists/:playlistId/tracks", requireFirebaseAuth, requireNeonUser, asyncRoute(async (req, res) => {
  const trackId = req.body?.track_id;
  if (typeof trackId !== "string") return res.status(400).json({ error: "track_id is required." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: playlists } = await client.query(
      `SELECT id FROM public.playlists
        WHERE id = $1 AND user_id = $2
        FOR UPDATE`,
      [req.params.playlistId, req.neonUser.id],
    );
    if (!playlists.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Playlist not found." });
    }
    const { rows: positions } = await client.query(
      `SELECT COALESCE(MAX("position"), -1) + 1 AS next_position
         FROM public.playlist_tracks
        WHERE playlist_id = $1`,
      [req.params.playlistId],
    );
    await client.query(
      `INSERT INTO public.playlist_tracks (playlist_id, track_id, "position")
       VALUES ($1, $2, $3)
       ON CONFLICT (playlist_id, track_id) DO NOTHING`,
      [req.params.playlistId, trackId, positions[0].next_position],
    );
    await client.query("COMMIT");
    res.sendStatus(204);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.delete("/playlists/:playlistId/tracks/:trackId", requireFirebaseAuth, requireNeonUser, asyncRoute(async (req, res) => {
  const { rows: playlists } = await pool.query(
    "SELECT id FROM public.playlists WHERE id = $1 AND user_id = $2",
    [req.params.playlistId, req.neonUser.id],
  );
  if (!playlists.length) return res.status(404).json({ error: "Playlist not found." });
  await pool.query(
    "DELETE FROM public.playlist_tracks WHERE playlist_id = $1 AND track_id = $2",
    [req.params.playlistId, req.params.trackId],
  );
  res.sendStatus(204);
}));

app.post("/tracks/:trackId/play", requireFirebaseAuth, requireNeonUser, asyncRoute(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `UPDATE public.tracks
          SET play_count = play_count + 1
        WHERE id = $1
        RETURNING id, play_count`,
      [req.params.trackId],
    );
    if (!rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Track not found." });
    }
    await client.query(
      "INSERT INTO public.play_history (user_id, track_id) VALUES ($1, $2)",
      [req.neonUser.id, req.params.trackId],
    );
    await client.query("COMMIT");
    res.json({ track_id: rows[0].id, play_count: Number(rows[0].play_count) });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.post("/admin/uploads/presign", requireFirebaseAuth, requireAdmin, asyncRoute(async (req, res) => {
  const { kind, filename, contentType, artistSlug, titleSlug } = req.body ?? {};
  if (kind !== "audio" && kind !== "cover") {
    return res.status(400).json({ error: 'kind must be "audio" or "cover".' });
  }
  if (typeof filename !== "string" || !filename.trim() || filename.length > 255) {
    return res.status(400).json({ error: "filename is required and must be 255 characters or fewer." });
  }
  const allowedTypes = kind === "audio" ? audioTypes : coverTypes;
  if (typeof contentType !== "string" || !allowedTypes.has(contentType.toLowerCase())) {
    return res.status(400).json({ error: "The file content type is not allowed for this upload." });
  }
  if (!r2PublicBaseUrl) {
    return res.status(503).json({ error: "Set R2_PUBLIC_BASE_URL to the public bucket or custom-domain base URL." });
  }
  const objectKey = presignObjectKey(kind, filename, artistSlug, titleSlug);
  const command = new PutObjectCommand({
    Bucket: bucketName,
    Key: objectKey,
    ContentType: contentType.toLowerCase(),
  });
  const uploadUrl = await getSignedUrl(getS3Client(), command, { expiresIn: 900 });
  res.json({ uploadUrl, objectKey, publicUrl: publicUrl(objectKey) });
}));

app.post("/admin/tracks", requireFirebaseAuth, requireAdmin, asyncRoute(async (req, res) => {
  const body = req.body ?? {};
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const duration = Number(body.duration_sec);
  const audioKey = typeof body.audio_key === "string" ? body.audio_key : "";
  const coverKey = typeof body.cover_key === "string" ? body.cover_key : "";
  const suppliedArtists = Array.isArray(body.artists) ? body.artists : [];
  const uniqueArtists = [];
  const seenArtists = new Set();
  for (const candidate of suppliedArtists) {
    if (typeof candidate !== "string" || !candidate.trim()) {
      return res.status(400).json({ error: "artists must contain only non-empty strings." });
    }
    const name = candidate.trim();
    const normalized = name.toLocaleLowerCase();
    if (!seenArtists.has(normalized)) {
      seenArtists.add(normalized);
      uniqueArtists.push(name);
    }
  }
  if (!title || title.length > 200) return res.status(400).json({ error: "title is required and must be 200 characters or fewer." });
  if (!uniqueArtists.length || uniqueArtists.some((name) => name.length > 200)) {
    return res.status(400).json({ error: "Provide at least one artist name of 200 characters or fewer." });
  }
  if (!Number.isInteger(duration) || duration <= 0) return res.status(400).json({ error: "duration_sec must be a positive integer." });
  if (!audioKey.startsWith("tracks/") || audioKey.split("/").includes("..")) {
    return res.status(400).json({ error: "audio_key must reference an object under tracks/." });
  }
  if (!coverKey.startsWith("covers/") || coverKey.split("/").includes("..")) {
    return res.status(400).json({ error: "cover_key must reference an object under covers/." });
  }
  const albumTitle = typeof body.album_title === "string" ? body.album_title.trim() : "";
  if (albumTitle.length > 200) return res.status(400).json({ error: "album_title must be 200 characters or fewer." });
  const releaseDate = body.release_date || null;
  if (releaseDate !== null) {
    const parsedDate = typeof releaseDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(releaseDate)
      ? new Date(`${releaseDate}T00:00:00Z`)
      : null;
    if (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== releaseDate) {
      return res.status(400).json({ error: "release_date must be a valid YYYY-MM-DD date." });
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const artistIds = [];
    for (const name of uniqueArtists) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [name.toLocaleLowerCase()]);
      const { rows: existing } = await client.query(
        "SELECT id FROM public.artists WHERE lower(name) = lower($1) ORDER BY created_at LIMIT 1 FOR UPDATE",
        [name],
      );
      if (existing[0]) artistIds.push(existing[0].id);
      else {
        const { rows: created } = await client.query(
          "INSERT INTO public.artists (name) VALUES ($1) RETURNING id",
          [name],
        );
        artistIds.push(created[0].id);
      }
    }
    const primaryArtistId = artistIds[0];
    let albumId = null;
    if (albumTitle) {
      const { rows: albums } = await client.query(
        `SELECT id FROM public.albums
          WHERE artist_id = $1 AND lower(title) = lower($2)
          ORDER BY created_at LIMIT 1 FOR UPDATE`,
        [primaryArtistId, albumTitle],
      );
      if (albums[0]) {
        albumId = albums[0].id;
        await client.query(
          `UPDATE public.albums
              SET cover_key = COALESCE(cover_key, $2),
                  release_date = COALESCE(release_date, $3)
            WHERE id = $1`,
          [albumId, coverKey, releaseDate],
        );
      } else {
        const { rows: createdAlbum } = await client.query(
          `INSERT INTO public.albums (artist_id, title, cover_key, release_date)
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [primaryArtistId, albumTitle, coverKey, releaseDate],
        );
        albumId = createdAlbum[0].id;
      }
    }
    const { rows: inserted } = await client.query(
      `INSERT INTO public.tracks
         (album_id, artist_id, title, duration_sec, audio_key, cover_key)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [albumId, primaryArtistId, title, duration, audioKey, coverKey],
    );
    const trackId = inserted[0].id;
    for (const [position, artistId] of artistIds.entries()) {
      await client.query(
        'INSERT INTO public.track_artists (track_id, artist_id, "position") VALUES ($1, $2, $3)',
        [trackId, artistId, position],
      );
    }
    const { rows: trackRows } = await client.query(
      `${trackSelect} WHERE t.id = $1`,
      [trackId],
    );
    await client.query("COMMIT");
    res.status(201).json({ track: presentTrack(trackRows[0]) });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.use((error, _req, res, _next) => {
  console.error("API request failed:", error);
  const status = Number.isInteger(error.status) ? error.status : 500;
  res.status(status).json({ error: status >= 500 ? "The server could not complete the request." : error.message });
});

app.listen(port, () => {
  console.log(`Muphic music API listening on port ${port}`);
});
