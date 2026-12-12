import { useEffect, useRef, useState } from "react";

interface Track {
  id: string;
  title: string;
  duration_sec: number;
  artist_name: string;
  album_title: string | null;
  play_count: number;
  audio_url: string | null;
  cover_url: string | null;
}

const API_URL = import.meta.env.VITE_API_URL;

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export default function App() {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [currentIndex, setCurrentIndex] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.8);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const currentTrack = currentIndex !== null ? tracks[currentIndex] : null;

  // Step 3: Fetch tracks from Render API
  useEffect(() => {
    async function loadTracks() {
      try {
        const res = await fetch(`${API_URL}/tracks`);
        if (!res.ok) throw new Error(`API error: ${res.status}`);
        const data = await res.json();
        setTracks(data.tracks || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load tracks");
      } finally {
        setLoading(false);
      }
    }
    loadTracks();
  }, []);

  // Load & auto-play whenever currentIndex changes
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack?.audio_url) return;

    audio.src = currentTrack.audio_url;
    audio.volume = volume;
    audio
      .play()
      .then(() => setIsPlaying(true))
      .catch(() => setIsPlaying(false));
  }, [currentIndex]);

  function selectTrack(index: number) {
    if (index === currentIndex && audioRef.current) {
      togglePlayPause();
      return;
    }
    setCurrentTime(0);
    setCurrentIndex(index);
  }

  function togglePlayPause() {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;

    if (audio.paused) {
      audio.play().then(() => setIsPlaying(true));
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }

  function playNext() {
    if (tracks.length === 0 || currentIndex === null) return;
    setCurrentIndex((currentIndex + 1) % tracks.length);
  }

  function playPrev() {
    if (tracks.length === 0 || currentIndex === null) return;
    if (audioRef.current && audioRef.current.currentTime > 3) {
      audioRef.current.currentTime = 0;
      return;
    }
    setCurrentIndex((currentIndex - 1 + tracks.length) % tracks.length);
  }

  function handleSeek(value: number) {
    if (!audioRef.current) return;
    audioRef.current.currentTime = value;
    setCurrentTime(value);
  }

  function handleVolume(value: number) {
    setVolume(value);
    if (audioRef.current) {
      audioRef.current.volume = value;
    }
  }

  return (
    <div style={{ minHeight: "100vh", background: "#0f0d15", color: "#f4f2f8", paddingBottom: "110px", fontFamily: "system-ui, sans-serif" }}>
      {/* Header */}
      <header style={{ padding: "24px 32px", borderBottom: "1px solid #262136" }}>
        <h1 style={{ margin: 0, fontSize: "1.5rem", color: "#a855f7" }}>Muphic</h1>
        <p style={{ margin: "4px 0 0", fontSize: "0.9rem", color: "#9ca3af" }}>
          Streaming MVP • Connected to Render + R2
        </p>
      </header>

      {/* Main Track List */}
      <main style={{ maxWidth: "900px", margin: "24px auto", padding: "0 24px" }}>
        {loading && <p>Loading tracks (waking Render if idle)...</p>}
        {error && <p style={{ color: "#f87171" }}>Error: {error}</p>}

        {!loading && !error && tracks.length === 0 && (
          <p>No tracks found in database.</p>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {tracks.map((track, idx) => {
            const active = idx === currentIndex;
            return (
              <div
                key={track.id}
                onClick={() => selectTrack(idx)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "12px 16px",
                  borderRadius: "10px",
                  cursor: "pointer",
                  background: active ? "#241b35" : "#181522",
                  border: active ? "1px solid #9333ea" : "1px solid transparent",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
                  {track.cover_url ? (
                    <img
                      src={track.cover_url}
                      alt={track.title}
                      style={{ width: 48, height: 48, borderRadius: 6, objectFit: "cover" }}
                    />
                  ) : (
                    <div style={{ width: 48, height: 48, borderRadius: 6, background: "#2e2644", display: "grid", placeItems: "center" }}>
                      🎵
                    </div>
                  )}
                  <div>
                    <div style={{ fontWeight: 600, color: active ? "#c084fc" : "#fff" }}>
                      {track.title}
                    </div>
                    <div style={{ fontSize: "0.85rem", color: "#9ca3af" }}>
                      {track.artist_name} {track.album_title ? `• ${track.album_title}` : ""}
                    </div>
                  </div>
                </div>
                <span style={{ fontSize: "0.85rem", color: "#9ca3af" }}>
                  {formatTime(track.duration_sec)}
                </span>
              </div>
            );
          })}
        </div>
      </main>

      {/* Step 2: Persistent Root Audio Element + Bottom Player Bar */}
      <audio
        ref={audioRef}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onEnded={playNext}
      />

      <footer
        style={{
          position: "fixed",
          bottom: 0,
          left: 0,
          right: 0,
          height: "88px",
          background: "#161221",
          borderTop: "1px solid #2d2542",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 24px",
          gap: "20px",
        }}
      >
        {/* Now Playing Info */}
        <div style={{ width: "25%", minWidth: "140px" }}>
          {currentTrack ? (
            <>
              <div style={{ fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {currentTrack.title}
              </div>
              <div style={{ fontSize: "0.8rem", color: "#9ca3af" }}>{currentTrack.artist_name}</div>
            </>
          ) : (
            <div style={{ fontSize: "0.85rem", color: "#6b7280" }}>Select a track to play</div>
          )}
        </div>

        {/* Transport + Scrub Bar */}
        <div style={{ flex: 1, maxWidth: "520px", display: "flex", flexDirection: "column", alignItems: "center", gap: "6px" }}>
          <div style={{ display: "flex", gap: "16px", alignItems: "center" }}>
            <button onClick={playPrev} disabled={!currentTrack}>⏮</button>
            <button
              onClick={togglePlayPause}
              disabled={!currentTrack}
              style={{
                background: "#9333ea",
                color: "#fff",
                border: "none",
                borderRadius: "999px",
                padding: "8px 18px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {isPlaying ? "Pause" : "Play"}
            </button>
            <button onClick={playNext} disabled={!currentTrack}>⏭</button>
          </div>

          <div style={{ width: "100%", display: "flex", alignItems: "center", gap: "10px", fontSize: "0.75rem", color: "#9ca3af" }}>
            <span>{formatTime(currentTime)}</span>
            <input
              type="range"
              min={0}
              max={duration || 0}
              step={0.1}
              value={currentTime}
              onChange={(e) => handleSeek(Number(e.target.value))}
              disabled={!currentTrack}
              style={{ flex: 1, accentColor: "#a855f7" }}
            />
            <span>{formatTime(duration)}</span>
          </div>
        </div>

        {/* Volume */}
        <div style={{ width: "160px", display: "flex", alignItems: "center", gap: "8px" }}>
          <span style={{ fontSize: "0.85rem" }}>🔊</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(e) => handleVolume(Number(e.target.value))}
            style={{ width: "100%", accentColor: "#a855f7" }}
          />
        </div>
      </footer>
    </div>
  );
}