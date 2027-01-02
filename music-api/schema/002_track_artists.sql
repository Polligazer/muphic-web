CREATE TABLE IF NOT EXISTS public.track_artists (
  track_id uuid NOT NULL REFERENCES public.tracks(id) ON DELETE CASCADE,
  artist_id uuid NOT NULL REFERENCES public.artists(id) ON DELETE CASCADE,
  "position" integer NOT NULL CHECK ("position" >= 0),
  PRIMARY KEY (track_id, artist_id),
  UNIQUE (track_id, "position")
);

INSERT INTO public.track_artists (track_id, artist_id, "position")
SELECT track.id, track.artist_id, 0
FROM public.tracks AS track
ON CONFLICT DO NOTHING;

CREATE INDEX IF NOT EXISTS track_artists_artist_id_idx
  ON public.track_artists (artist_id, track_id);
