# Muphic Web

Responsive React + TypeScript music client for the Muphic API. The root audio element lives in `PlayerProvider`, outside the view shell, so navigating between Discover, Search, and Library does not interrupt playback.

## Run and build

```sh
npm install
npm run dev
npm run build
```

Copy `.env.example` to `.env` and fill in the Firebase Web App values from Firebase Console → Project settings → Your apps. `VITE_API_URL` should point to the API origin (for example `https://music-streaming-api-46u6.onrender.com`). Vite embeds these values at build time. Add the same variables to Cloudflare Pages and rebuild after changes. The output directory is `dist`.

The API client uses a 60-second request timeout to allow Render's free service to wake from idle. Slow requests, network failures, and server errors are reported as a wake-up/retry state instead of silently treating the catalog as empty.

## API contract expected by the web client

- `GET /tracks` returns `{ "tracks": [...] }` (or a track array). Each track includes `id`, `title`, `duration_sec`, `artist_name`, `album_title`, `play_count`, `audio_url`, and `cover_url`.
- `GET /search?q=...` returns `{ "tracks": [...], "artists": [...], "albums": [...] }`. Until deployed, a 404 falls back to case-insensitive filtering of the loaded track catalog.
- Authentication is handled by Firebase Auth in the browser: email/password registration and sign-in, Google and Facebook popup sign-in/up, and email password-reset links. Firebase keeps the session in browser persistence. API requests use `apiFetch`, which obtains a fresh Firebase ID token for each request and sends it as `Authorization: Bearer <token>`.
- On restored/sign-in sessions, the client calls `POST /auth/sync` with `{ firebase_uid, email, display_name, avatar_url }`. The API should verify the bearer token and derive the trusted Firebase UID from its claims, then upsert/resolve the matching Neon user and return `{ id, firebase_uid, email, display_name, avatar_url }` (or wrap it in `{ profile }`). The Neon profile replaces the Firebase fallback in the header when sync succeeds; sync failures keep Firebase's display name visible and expose a retry message. Requests taking longer than three seconds can invoke `apiFetch`'s `onSlow` callback, so the UI can report a Render cold start while the request continues.
- Playlists: authenticated `GET /playlists` returns `{ playlists }`; `POST /playlists` accepts `{ name, description }` and returns `{ playlist }`; `GET /playlists/:id/tracks` returns `{ tracks }`; `POST /playlists/:id/tracks` accepts `{ track_id }`; `DELETE /playlists/:id/tracks/:trackId` removes a track.
- `POST /tracks/:id/play` records a real playback start. The client calls it after audio playback starts, not when seeking.
- Queue is currently held in the browser. The UI is structured to add a `/queue` persistence hook later; Redis synchronization is not enabled.

## Backend additions (music-api)

The web project does not include `music-api/src/server.js`, so confirm these routes and CORS settings in the API deployment. Allow the local development origin and the exact Cloudflare Pages production/custom domain, allow `Authorization` and `Content-Type`, and support `GET`, `POST`, and `DELETE` plus `OPTIONS`. Keep credentials disabled for bearer-token CORS unless cookie auth is introduced.

Enable **Email/Password**, **Google**, and **Facebook** under Firebase Console → Authentication → Sign-in method. Register the local and production hostnames under Authentication → Settings → Authorized domains. Facebook additionally requires a Meta developer app with OAuth redirect URI `https://<firebase-auth-domain>/__/auth/handler`; copy its App ID/secret into Firebase's Facebook provider settings. Firebase Web API keys are client identifiers, not backend authorization secrets.

The API must implement `/auth/sync`, verify Firebase ID tokens before serving user-specific playlists or recording user-scoped play history, and verify the bearer token with Firebase Admin SDK (`admin.auth().verifyIdToken(token)`). Use the verified `uid` as the identity for sync; never trust the client-supplied `firebase_uid`. Firebase Admin credentials belong only in Render's server-side environment, never in this frontend or `.env.example`.

The existing Neon `users.id` may be a database UUID referenced by playlists and history. If so, add a unique `firebase_uid` mapping (or an equivalent server-side identity mapping) and resolve the verified Firebase `uid` to the existing `users.id`; do not change foreign-key identities to raw Firebase IDs without a migration.

If the search endpoint is missing, enable `pg_trgm` once in Neon (`CREATE EXTENSION IF NOT EXISTS pg_trgm;`) and add a route like this to the existing Express server. This example assumes the existing `pool` PostgreSQL client and `serializeTrack(row)` formatter used by `GET /tracks`; using the same formatter is important because it resolves storage keys into the public `audio_url`/`cover_url` consumed by the player.

```js
app.get("/search", async (req, res, next) => {
  const q = String(req.query.q ?? "").trim();
  if (!q) return res.json({ tracks: [], artists: [], albums: [] });
  if (q.length > 120) return res.status(400).json({ error: "Search query is too long." });

  try {
    const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const [trackRows, artistRows, albumRows] = await Promise.all([
      pool.query(
        `SELECT t.id, t.title, t.duration_sec, t.audio_key, t.cover_key, t.play_count,
                ar.name AS artist_name, al.title AS album_title
         FROM tracks t
         JOIN artists ar ON ar.id = t.artist_id
         LEFT JOIN albums al ON al.id = t.album_id
         WHERE t.title ILIKE $1 ESCAPE '\\'
            OR ar.name ILIKE $1 ESCAPE '\\'
            OR COALESCE(al.title, '') ILIKE $1 ESCAPE '\\'
            OR similarity(t.title, $2) > 0.2
            OR similarity(ar.name, $2) > 0.2
         ORDER BY GREATEST(similarity(t.title, $2), similarity(ar.name, $2)) DESC,
                  t.play_count DESC
         LIMIT 30`,
        [pattern, q],
      ),
      pool.query(
        `SELECT id, name, avatar_key FROM artists
         WHERE name ILIKE $1 ESCAPE '\\' OR similarity(name, $2) > 0.2
         ORDER BY similarity(name, $2) DESC LIMIT 10`,
        [pattern, q],
      ),
      pool.query(
        `SELECT al.id, al.title, ar.name AS artist_name, al.cover_key
         FROM albums al JOIN artists ar ON ar.id = al.artist_id
         WHERE al.title ILIKE $1 ESCAPE '\\' OR similarity(al.title, $2) > 0.2
         ORDER BY similarity(al.title, $2) DESC LIMIT 10`,
        [pattern, q],
      ),
    ]);

    res.json({
      tracks: trackRows.rows.map(serializeTrack),
      artists: artistRows.rows.map((row) => ({
        id: row.id, name: row.name, avatar_url: publicAssetUrl(row.avatar_key),
      })),
      albums: albumRows.rows.map((row) => ({
        id: row.id, title: row.title, artist_name: row.artist_name,
        cover_url: publicAssetUrl(row.cover_key),
      })),
    });
  } catch (error) {
    next(error);
  }
});
```

`publicAssetUrl(key)` above denotes the same existing key-to-public-URL helper used by the API's other endpoints; use its actual name in `server.js`. Keep all SQL parameterized. The playlist and telemetry routes should likewise be authenticated and scope their reads/writes to the bearer token's user ID.

## Manual verification

1. Run `npm run dev`, open `http://localhost:5173`, and confirm the catalog loads. Selecting a track should start audio; navigate between views while it plays to verify the persistent player.
2. Try pause/resume, previous/next, shuffle, repeat modes, seeking, volume, and queue reordering/removal. Confirm seeking does not create a play event.
3. Use Search with a query and verify the backend results; temporarily use an API without `/search` to see the loaded-catalog fallback.
4. With Firebase providers enabled and the current hostname authorized, test email registration/sign-in, Google, Facebook, and password reset. Social signup creates the Firebase user if one does not already exist; missing provider display names fall back to the email name and are saved to the Firebase profile.
5. After sign-in, verify the network panel shows `POST /auth/sync` with a Bearer ID token and a Neon profile response. Reload and verify Firebase restores the session and sync runs again. Simulate an unavailable sync route to check the fallback identity and retry banner; audio playback should continue through both cases.
6. Sign in, create a playlist, add tracks from Discover/Search, play that playlist, then remove a track. Verify the API validates Firebase ID tokens and the routes listed above are deployed.
7. In Cloudflare Pages, add the `VITE_FIREBASE_*` settings and `VITE_API_URL`, then rebuild. Verify the deployed origin is allowed by API CORS and Firebase Auth authorized domains.
