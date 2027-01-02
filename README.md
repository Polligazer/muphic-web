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

- `GET /tracks` returns `{ "tracks": [...] }` (or a track array). Each track includes `id`, `artist_id`, `album_id`, `title`, `duration_sec`, `artist_name`, `album_title`, `play_count`, `audio_url`, and `cover_url`. `album_id` can be `null`. The expanded player's details panel can additionally display `description`, `artist_bio`, and `credits: [{ role, name }]`; these fields are optional in the response.
- `GET /search?q=...` returns `{ "tracks": [...], "artists": [...], "albums": [...] }`. Artist and album results include their database `id`; album results also include `artist_id`. Until deployed, a 404 falls back to case-insensitive filtering of the loaded track catalog.
- Artist and album detail pages prefer ID-based track matching. They fall back to artist name and album title only for older API responses without IDs.
- Authentication is handled by Firebase Auth in the browser: email/password registration and sign-in, Google and Facebook popup sign-in/up, and email password-reset links. Firebase keeps the session in browser persistence. `apiFetch` obtains and sends a fresh Firebase ID token only for protected API calls. Public `GET /tracks` and `GET /search` do not require a token. Protected-call failures preserve `ApiError.status`; in particular, callers can detect `status === 401` and prompt sign-in.
- On restored/sign-in sessions, the client calls `POST /auth/sync` with `{ firebase_uid, email, display_name, avatar_url }`. The API should verify the bearer token and derive the trusted Firebase UID from its claims, then upsert/resolve the matching Neon user and return `{ id, firebase_uid, email, display_name, avatar_url }` (or wrap it in `{ profile }`). The Neon profile replaces the Firebase fallback in the header when sync succeeds; sync failures keep Firebase's display name visible and expose a retry message. Requests taking longer than three seconds can invoke `apiFetch`'s `onSlow` callback, so the UI can report a Render cold start while the request continues.
- Playlists: authenticated `GET /playlists` returns `{ playlists }`; `POST /playlists` accepts `{ name, description }` and returns `{ playlist }`; `GET /playlists/:id/tracks` returns `{ tracks }`; `POST /playlists/:id/tracks` accepts `{ track_id }`; `DELETE /playlists/:id/tracks/:trackId` removes a track.
- `POST /tracks/:id/play` records a real playback start. The client calls it after audio playback starts, not when seeking.
- Queue order and the selected track are saved in this browser's local storage and restored after reload. The restored track does not autoplay. Queue data is not synchronized to the user's account or other devices.
- Liked songs and the last 50 recently played tracks are saved in this browser's local storage. Listening history is recorded only after audio playback successfully starts. These collections are not synchronized to the user's account or other devices.

The current Neon schema stores `artists.bio`, but it does not store track descriptions or individual track credits. To populate the expanded player's complete metadata panel, expose `artist_bio` from the artist join and add those fields in a deliberate backend migration. A minimal additive schema option is:

```sql
ALTER TABLE public.tracks
  ADD COLUMN IF NOT EXISTS description text;

CREATE TABLE IF NOT EXISTS public.track_credits (
  track_id uuid NOT NULL REFERENCES public.tracks(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position >= 0),
  role text NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (track_id, position)
);
```

The API should aggregate `track_credits` in `position` order into the optional `credits` array. Review the existing table and deploy this migration on the API/database side before relying on those additional values; this frontend does not execute schema changes.

## Backend contract and Neon prerequisites (music-api)

The API allows the local development origin and the exact Cloudflare Pages production/custom domain, allows `Authorization` and `Content-Type`, and supports `GET`, `POST`, `DELETE`, and `OPTIONS`. Keep credentials disabled for bearer-token CORS unless cookie auth is introduced. Playlist routes and play telemetry require Firebase auth and scope database access to the resolved Neon `users.id`. Adding/removing playlist tracks returns `204 No Content`; `apiFetch` converts that to `undefined`.

Enable **Email/Password**, **Google**, and **Facebook** under Firebase Console → Authentication → Sign-in method. Register the local and production hostnames under Authentication → Settings → Authorized domains. Facebook additionally requires a Meta developer app with OAuth redirect URI `https://<firebase-auth-domain>/__/auth/handler`; copy its App ID/secret into Firebase's Facebook provider settings. Firebase Web API keys are client identifiers, not backend authorization secrets.

The API verifies Firebase ID tokens before serving user-specific playlists or recording user-scoped play history. Use the verified `uid` as the identity for sync; never trust the client-supplied `firebase_uid`. Firebase Admin credentials belong only in Render's server-side environment, never in this frontend or `.env.example`.

The existing Neon `users.id` may be a database UUID referenced by playlists and history. If so, add a unique `firebase_uid` mapping (or an equivalent server-side identity mapping) and resolve the verified Firebase `uid` to the existing `users.id`; do not change foreign-key identities to raw Firebase IDs without a migration.

## Admin song uploads

The owner-only upload screen is available at `/upload` after `POST /auth/sync` confirms the signed-in Firebase identity against its Neon profile. The API independently checks both the verified Firebase UID/email and the matching synced Neon user before issuing upload URLs or creating tracks. `ADMIN_EMAIL` and `ADMIN_FIREBASE_UID` should be set explicitly in Render; the code's owner values are documented fallbacks, not a substitute for configuring production identity.

Apply [`music-api/schema/002_track_artists.sql`](./music-api/schema/002_track_artists.sql) to Neon before deploying the new API. It creates the ordered `track_artists` relationship and backfills existing primary artists, while `tracks.artist_id` remains the primary-artist compatibility field.

Deploy the API from the `music-api` directory with `npm install` and `npm start`. The API accepts the variable names already used by the Render service:

```text
DATABASE_URL
FIREBASE_CLIENT_EMAIL
FIREBASE_PRIVATE_KEY
FIREBASE_PROJECT_ID
R2_ACCESS_KEY_ID
R2_SECRET_ACCESS_KEY
R2_ACCOUNT_ID
R2_BUCKET_NAME=music-tracks
R2_PUBLIC_BASE_URL=<public R2 bucket URL or custom-domain base URL>
MUPHIC_WEB_ORIGIN=<frontend production origin>
ADMIN_EMAIL=leikezea2007@gmail.com
ADMIN_FIREBASE_UID=pYsAQOHg5ygXWKd67JUJdIub3Ds2
```

The three `FIREBASE_*` variables can be used instead of `FIREBASE_SERVICE_ACCOUNT_JSON`; the API also accepts that full service-account JSON variable as an alternative. Keep all Firebase and R2 credentials only in Render. Create the R2 access key with write access limited to the `music-tracks` bucket. `R2_PUBLIC_BASE_URL` must point at the public bucket/custom domain used for playback; the API does not expose credentials to the browser. The existing `MUPHIC_WEB_ORIGIN` is used for API CORS; alternatively, set `CORS_ORIGINS` to a comma-separated list of frontend origins. Configure R2 bucket CORS to allow `PUT` and the `Content-Type` header from each frontend origin. Configure `VITE_API_URL` in the frontend deployment to the API origin. The owner-only routes are `POST /admin/uploads/presign` and `POST /admin/tracks`; `GET /tracks`, `GET /search`, and playlist-track results include ordered `artists: [{ id, name }]` while retaining `artist_name` as the primary artist display name.

Search requires `pg_trgm`; run this once if it is not already enabled. The indexes support the `ILIKE` and trigram lookups:

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS tracks_title_trgm_idx ON tracks USING GIN (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS artists_name_trgm_idx ON artists USING GIN (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS albums_title_trgm_idx ON albums USING GIN (title gin_trgm_ops);
```

`POST /playlists/:playlistId/tracks` uses `ON CONFLICT (playlist_id, track_id) DO NOTHING`, so `playlist_tracks` must have a unique constraint on those columns. Check the existing constraint before adding it:

```sql
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.playlist_tracks'::regclass
  AND contype = 'u';
```

The expected definition is `UNIQUE (playlist_id, track_id)`. If missing, check for duplicate pairs and then add the constraint:

```sql
SELECT playlist_id, track_id, COUNT(*)
FROM playlist_tracks
GROUP BY playlist_id, track_id
HAVING COUNT(*) > 1;

ALTER TABLE playlist_tracks
  ADD CONSTRAINT playlist_tracks_playlist_id_track_id_key
  UNIQUE (playlist_id, track_id);
```

Verify the trigram indexes (and any existing uniqueness/index definitions) with:

```sql
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('tracks', 'artists', 'albums', 'playlist_tracks');
```

## Manual verification

1. Run `npm run dev`, open `http://localhost:5173`, and confirm the catalog loads. Selecting a track should start audio; navigate between views while it plays to verify the persistent player.
2. Try pause/resume, previous/next, shuffle, repeat modes, seeking, volume, and queue reordering/removal. Right-click a track to test Play now, Play next, Add to queue, liked songs, playlist actions, and artist/album navigation. Open the expanded player to review track metadata and Next in queue. Confirm seeking does not create a play event.
3. Use Search with a query and verify the backend results; temporarily use an API without `/search` to see the loaded-catalog fallback.
4. With Firebase providers enabled and the current hostname authorized, test email registration/sign-in, Google, Facebook, and password reset. Social signup creates the Firebase user if one does not already exist; missing provider display names fall back to the email name and are saved to the Firebase profile.
5. After sign-in, verify the network panel shows `POST /auth/sync` with a Bearer ID token and a Neon profile response. Reload and verify Firebase restores the session and sync runs again. Simulate an unavailable sync route to check the fallback identity and retry banner; audio playback should continue through both cases.
6. Sign in, create a playlist, add tracks from Discover/Search, play that playlist, then remove a track. Verify the API validates Firebase ID tokens and the routes listed above are deployed.
7. In Cloudflare Pages, add the `VITE_FIREBASE_*` settings and `VITE_API_URL`, then rebuild. Verify the deployed origin is allowed by API CORS and Firebase Auth authorized domains.
