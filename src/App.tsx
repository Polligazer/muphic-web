import { useEffect, useState, type FormEvent } from "react";
import {
  FacebookAuthProvider,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  updateProfile,
  type User as FirebaseUser,
} from "firebase/auth";
import { FirebaseError } from "firebase/app";
import { ApiError, api, type NeonProfile, type Playlist, type SearchResults, type Track, type User } from "./lib/api";
import { usePlayer } from "./context/usePlayer";
import { auth, firebaseConfigured, requireFirebaseAuth } from "./lib/firebase";

type View = "home" | "search" | "library";
type AuthMode = "login" | "register" | "reset";

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;
}

function trackListFromSearch(results: SearchResults): Track[] {
  return results.tracks ?? [];
}

function displayNameFor(firebaseUser: FirebaseUser): string {
  const existingName = firebaseUser.displayName?.trim();
  if (existingName) return existingName;
  const emailName = firebaseUser.email?.split("@")[0]?.replace(/[._-]+/g, " ").trim();
  return emailName || "Muphic listener";
}

function toAppUser(firebaseUser: FirebaseUser): User {
  return {
    id: firebaseUser.uid,
    email: firebaseUser.email ?? "",
    display_name: displayNameFor(firebaseUser),
    avatar_url: firebaseUser.photoURL,
  };
}

function authErrorMessage(error: unknown): string {
  if (error instanceof FirebaseError) {
    const messages: Record<string, string> = {
      "auth/account-exists-with-different-credential": "An account already exists with this email. Sign in using its original provider.",
      "auth/email-already-in-use": "An account already exists for this email.",
      "auth/invalid-credential": "Email or password is incorrect.",
      "auth/invalid-email": "Enter a valid email address.",
      "auth/network-request-failed": "Could not reach Firebase. Check your connection and try again.",
      "auth/operation-not-allowed": "This sign-in provider is not enabled in Firebase Authentication.",
      "auth/popup-blocked": "Your browser blocked the sign-in popup. Allow popups and try again.",
      "auth/popup-closed-by-user": "The sign-in popup was closed before finishing.",
      "auth/too-many-requests": "Too many attempts. Wait a bit and try again.",
      "auth/unauthorized-domain": "Add this site to Firebase Authentication's authorized domains.",
      "auth/user-disabled": "This account has been disabled.",
      "auth/weak-password": "Choose a stronger password.",
    };
    return messages[error.code] ?? error.message;
  }
  return error instanceof Error ? error.message : "Authentication failed. Please try again.";
}

function TrackRow({
  track,
  tracks,
  index,
  active,
  onPlay,
  playlists,
  onAdd,
}: {
  track: Track;
  tracks: Track[];
  index: number;
  active: boolean;
  onPlay: (tracks: Track[], index: number) => void;
  playlists: Playlist[];
  onAdd?: (playlistId: string, trackId: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <article className={`track-row${active ? " is-active" : ""}`}>
      <button className="track-main" onClick={() => onPlay(tracks, index)} aria-label={`Play ${track.title}`}>
        <span className="cover-wrap">
          {track.cover_url
            ? <img className="track-cover" src={track.cover_url} alt="" />
            : <span className="track-cover cover-placeholder" aria-hidden="true">♫</span>}
          <span className="cover-play">{active ? "Ⅱ" : "▶"}</span>
        </span>
        <span className="track-copy">
          <span className="track-title">{track.title}</span>
          <span className="track-subtitle">{track.artist_name}{track.album_title ? ` · ${track.album_title}` : ""}</span>
        </span>
      </button>
      {onAdd && playlists.length > 0 && (
        <span className="track-add">
          {adding ? (
            <select
              aria-label={`Add ${track.title} to playlist`}
              autoFocus
              defaultValue=""
              onChange={(event) => {
                if (event.target.value) onAdd(event.target.value, track.id);
                setAdding(false);
              }}
              onBlur={() => setAdding(false)}
            >
              <option value="" disabled>Choose playlist</option>
              {playlists.map((playlist) => <option key={playlist.id} value={playlist.id}>{playlist.name}</option>)}
            </select>
          ) : <button className="icon-button" onClick={() => setAdding(true)} aria-label={`Add ${track.title} to playlist`}>＋</button>}
        </span>
      )}
      <span className="track-duration">{formatTime(track.duration_sec)}</span>
    </article>
  );
}

export default function App() {
  const player = usePlayer();
  const [view, setView] = useState<View>("home");
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loadingTracks, setLoadingTracks] = useState(true);
  const [trackError, setTrackError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchFallback, setSearchFallback] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [neonProfile, setNeonProfile] = useState<NeonProfile | null>(null);
  const [profileSyncSlow, setProfileSyncSlow] = useState(false);
  const [profileSyncError, setProfileSyncError] = useState<string | null>(null);
  const [profileSyncRetry, setProfileSyncRetry] = useState(0);
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>("login");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [playlistError, setPlaylistError] = useState<string | null>(null);
  const [selectedPlaylist, setSelectedPlaylist] = useState<Playlist | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedSearchTracks, setSelectedSearchTracks] = useState<Track[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    void api.tracks({ signal: controller.signal }).then((data) => {
      setTracks(data);
      setTrackError(null);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setTrackError(error instanceof Error ? error.message : "Could not load tracks.");
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoadingTracks(false);
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const firebaseAuth = auth;
    if (!firebaseAuth) return;
    let active = true;
    const unsubscribe = onAuthStateChanged(firebaseAuth, (firebaseUser) => {
      if (!firebaseUser) {
        setUser(null);
        setNeonProfile(null);
        setProfileSyncSlow(false);
        setProfileSyncError(null);
        setPlaylists([]);
        setSelectedPlaylist(null);
        return;
      }

      const fallbackUser = toAppUser(firebaseUser);
      setUser(fallbackUser);
      setNeonProfile(null);
      setProfileSyncSlow(false);
      setProfileSyncError(null);
      setPlaylists([]);
      setSelectedPlaylist(null);
      setPlaylistError(null);

      void api.syncProfile({
        firebase_uid: firebaseUser.uid,
        email: firebaseUser.email ?? "",
        display_name: displayNameFor(firebaseUser),
        avatar_url: firebaseUser.photoURL,
      }, {
        onSlow: () => {
          if (active && firebaseAuth.currentUser?.uid === firebaseUser.uid) setProfileSyncSlow(true);
        },
      }).then((profile) => {
        if (!active || firebaseAuth.currentUser?.uid !== firebaseUser.uid) return;
        setNeonProfile(profile);
        setUser({
          ...profile,
          avatar_url: profile.avatar_url ?? firebaseUser.photoURL,
        });
        setProfileSyncSlow(false);
        setProfileSyncError(null);
      }).catch((error: unknown) => {
        if (!active || firebaseAuth.currentUser?.uid !== firebaseUser.uid) return;
        setProfileSyncSlow(false);
        setProfileSyncError(error instanceof Error ? error.message : "Could not sync your account profile.");
      });
    }, (error) => {
      if (active) setProfileSyncError(authErrorMessage(error));
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [profileSyncRetry]);

  useEffect(() => {
    if (view !== "search") return;
    const normalized = query.trim();
    if (!normalized) return;

    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      setSearchLoading(true);
      setSearchError(null);
      void api.search(normalized, { signal: controller.signal }).then((results) => {
        setSearchResults(results);
        setSelectedSearchTracks(trackListFromSearch(results));
        setSearchFallback(false);
      }).catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 404) {
          const needle = normalized.toLocaleLowerCase();
          const fallbackTracks = tracks.filter((track) =>
            `${track.title} ${track.artist_name} ${track.album_title ?? ""}`.toLocaleLowerCase().includes(needle),
          );
          setSearchResults({ tracks: fallbackTracks, artists: [], albums: [] });
          setSelectedSearchTracks(fallbackTracks);
          setSearchFallback(true);
          setSearchError(null);
        } else {
          setSearchError(error instanceof Error ? error.message : "Search is unavailable.");
        }
      }).finally(() => {
        if (!controller.signal.aborted) setSearchLoading(false);
      });
    }, 350);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [query, tracks, view]);

  useEffect(() => {
    if (!neonProfile) return;
    const controller = new AbortController();
    void api.playlists({ signal: controller.signal }).then(setPlaylists).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setPlaylistError(error instanceof Error ? error.message : "Could not load playlists.");
      }
    });
    return () => controller.abort();
  }, [neonProfile]);

  function retryProfileSync() {
    setProfileSyncRetry((attempt) => attempt + 1);
  }

  function showNotice(message: string) {
    setNotice(message);
    window.setTimeout(() => setNotice(null), 3200);
  }

  function updateQuery(value: string) {
    setQuery(value);
    if (!value.trim()) {
      setSelectedSearchTracks([]);
      setSearchResults(null);
      setSearchError(null);
      setSearchFallback(false);
      setSearchLoading(false);
    }
  }

  async function addTrackToPlaylist(playlistId: string, trackId: string) {
    try {
      await api.addToPlaylist(playlistId, trackId);
      showNotice("Added to playlist.");
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Could not add track.");
    }
  }

  async function openPlaylist(playlist: Playlist) {
    setSelectedPlaylist(playlist);
    if (playlist.tracks?.length) return;
    try {
      const list = await api.playlistTracks(playlist.id);
      setSelectedPlaylist({ ...playlist, tracks: list });
    } catch (error) {
      setPlaylistError(error instanceof Error ? error.message : "Could not load playlist tracks.");
    }
  }

  async function removePlaylistTrack(trackId: string) {
    if (!selectedPlaylist) return;
    try {
      await api.removeFromPlaylist(selectedPlaylist.id, trackId);
      setSelectedPlaylist((playlist) => playlist
        ? { ...playlist, tracks: (playlist.tracks ?? []).filter((track) => track.id !== trackId) }
        : null);
      showNotice("Removed from playlist.");
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Could not remove track.");
    }
  }

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAuthLoading(true);
    setAuthError(null);
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "");
    try {
      const firebaseAuth = requireFirebaseAuth();
      if (authMode === "reset") {
        await sendPasswordResetEmail(firebaseAuth, email);
        setAuthOpen(false);
        showNotice("If an account exists for that email, a password reset link is on its way.");
        return;
      }

      const password = String(form.get("password") ?? "");
      const credential = authMode === "register"
        ? await createUserWithEmailAndPassword(firebaseAuth, email, password)
        : await signInWithEmailAndPassword(firebaseAuth, email, password);

      let profileWarning: string | null = null;
      if (authMode === "register") {
        const displayName = String(form.get("display_name") ?? "").trim();
        try {
          await updateProfile(credential.user, { displayName });
        } catch (error) {
          profileWarning = `Account created, but the display name could not be saved: ${authErrorMessage(error)}`;
        }
      } else {
        profileWarning = await ensureDisplayName(credential.user);
      }

      setUser(toAppUser(credential.user));
      setAuthOpen(false);
      setAuthError(null);
      showNotice(profileWarning ?? `Welcome, ${displayNameFor(credential.user)}.`);
    } catch (error) {
      setAuthError(authErrorMessage(error));
    } finally {
      setAuthLoading(false);
    }
  }

  async function ensureDisplayName(firebaseUser: FirebaseUser): Promise<string | null> {
    if (firebaseUser.displayName?.trim()) return null;
    try {
      await updateProfile(firebaseUser, { displayName: displayNameFor(firebaseUser) });
      return null;
    } catch (error) {
      return `Signed in, but your profile name could not be saved: ${authErrorMessage(error)}`;
    }
  }

  async function submitSocialAuth(providerName: "google" | "facebook") {
    setAuthLoading(true);
    setAuthError(null);
    try {
      const firebaseAuth = requireFirebaseAuth();
      let provider: GoogleAuthProvider | FacebookAuthProvider;
      if (providerName === "google") {
        const google = new GoogleAuthProvider();
        google.setCustomParameters({ prompt: "select_account" });
        provider = google;
      } else {
        const facebook = new FacebookAuthProvider();
        facebook.addScope("email");
        provider = facebook;
      }
      const credential = await signInWithPopup(firebaseAuth, provider);
      const profileWarning = await ensureDisplayName(credential.user);
      setUser(toAppUser(credential.user));
      setAuthOpen(false);
      showNotice(profileWarning ?? `Welcome, ${displayNameFor(credential.user)}.`);
    } catch (error) {
      setAuthError(authErrorMessage(error));
    } finally {
      setAuthLoading(false);
    }
  }

  async function signOut() {
    try {
      await firebaseSignOut(requireFirebaseAuth());
      setSelectedPlaylist(null);
      showNotice("Signed out.");
    } catch (error) {
      showNotice(authErrorMessage(error));
    }
  }

  async function createPlaylist(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const result = await api.createPlaylist({
        name: String(form.get("name") ?? "").trim(),
        description: String(form.get("description") ?? "").trim(),
      });
      setPlaylists((current) => [...current, result.playlist]);
      setCreateOpen(false);
      showNotice("Playlist created.");
    } catch (error) {
      setPlaylistError(error instanceof Error ? error.message : "Could not create playlist.");
    }
  }

  function startPlayback(list: Track[], index: number) {
    if (player.currentTrack?.id === list[index]?.id) {
      player.playQueue(list, index);
      player.togglePlayPause();
      return;
    }
    player.playQueue(list, index);
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <button className="brand" onClick={() => { setView("home"); setSelectedPlaylist(null); }} aria-label="Muphic home">
          <span className="brand-mark">♫</span><span>Muphic</span>
        </button>
        <nav className="primary-nav" aria-label="Main navigation">
          <button className={view === "home" ? "nav-link selected" : "nav-link"} onClick={() => { setView("home"); setSelectedPlaylist(null); }}>Discover</button>
          <button className={view === "search" ? "nav-link selected" : "nav-link"} onClick={() => { setView("search"); setSelectedPlaylist(null); }}>Search</button>
          <button className={view === "library" ? "nav-link selected" : "nav-link"} onClick={() => { setView("library"); setSelectedPlaylist(null); }}>Your Library</button>
        </nav>
        <form className="header-search" onSubmit={(event) => { event.preventDefault(); setView("search"); }}>
          <span aria-hidden="true">⌕</span>
          <input aria-label="Search tracks" placeholder="Search music" value={query} onFocus={() => setView("search")} onChange={(event) => updateQuery(event.target.value)} />
          {query && <button type="button" className="search-clear" aria-label="Clear search" onClick={() => updateQuery("")}>×</button>}
        </form>
        <div className="account-area">
          {user ? (
            <>
              {user.avatar_url
                ? <img className="avatar" src={user.avatar_url} alt="" />
                : <span className="avatar avatar-initial">{(user.display_name || user.email).slice(0, 1).toUpperCase()}</span>}
              <span className="account-name">{user.display_name || user.email}</span>
              <button className="button button-quiet" onClick={signOut}>Sign out</button>
            </>
          ) : <button className="button button-primary" onClick={() => { setAuthMode("login"); setAuthOpen(true); }}>Sign in</button>}
        </div>
      </header>

      {user && (profileSyncSlow || profileSyncError) && (
        <div className={`profile-sync-banner${profileSyncError ? " has-error" : ""}`} role="status">
          <span>
            {profileSyncSlow
              ? "Waking up server... Your Firebase sign-in is active; syncing your library profile."
              : `Your sign-in is active as ${user.display_name || user.email}, but the Neon profile could not sync: ${profileSyncError}`}
          </span>
          {profileSyncError && <button className="text-button" onClick={retryProfileSync}>Retry sync</button>}
        </div>
      )}

      <main className="page-content">
        {view === "home" && (
          <>
            <section className="hero-panel">
              <div className="hero-copy">
                <p className="eyebrow">YOUR SOUNDTRACK STARTS HERE</p>
                <h1>Find your next<br /><span>favorite sound.</span></h1>
                <p className="hero-description">A home for the music you love, and the artists you haven’t met yet.</p>
                <button className="button button-primary hero-button" onClick={() => {
                  if (tracks.length) startPlayback(tracks, 0);
                  else setView("search");
                }}>▶ &nbsp; Play something</button>
              </div>
              <div className="hero-art" aria-hidden="true"><div className="art-orbit orbit-one" /><div className="art-orbit orbit-two" /><div className="art-disc">♫</div><span className="art-star star-one">✦</span><span className="art-star star-two">✧</span></div>
            </section>
            <section className="section-block">
              <div className="section-heading">
                <div><p className="eyebrow">THE CATALOG</p><h2>All tracks</h2></div>
                <span className="muted">{tracks.length} {tracks.length === 1 ? "track" : "tracks"}</span>
              </div>
              <TrackList
                tracks={tracks}
                loading={loadingTracks}
                error={trackError}
                currentId={player.currentTrack?.id}
                onRetry={() => {
                  setLoadingTracks(true);
                  void api.tracks().then(setTracks).catch((error: unknown) => setTrackError(error instanceof Error ? error.message : "Could not load tracks.")).finally(() => setLoadingTracks(false));
                }}
                onPlay={startPlayback}
                playlists={playlists}
                onAdd={user ? addTrackToPlaylist : undefined}
              />
            </section>
          </>
        )}

        {view === "search" && (
          <section className="section-block search-page">
            <p className="eyebrow">EXPLORE</p>
            <h1 className="page-title">Search music</h1>
            <label className="large-search"><span aria-hidden="true">⌕</span><input autoFocus placeholder="Tracks, artists, albums..." value={query} onChange={(event) => updateQuery(event.target.value)} /></label>
            {query.trim() ? (
              <>
                {searchFallback && <p className="inline-note">Search endpoint is not available yet. Showing matches from the loaded track catalog.</p>}
                {searchLoading && <p className="state-message">Searching…</p>}
                {searchError && <p className="state-error">{searchError}</p>}
                {searchResults?.artists.length ? <ResultChips title="Artists" items={searchResults.artists.map((artist) => artist.name)} /> : null}
                {searchResults?.albums.length ? <ResultChips title="Albums" items={searchResults.albums.map((album) => `${album.title}${album.artist_name ? ` · ${album.artist_name}` : ""}`)} /> : null}
                {!searchLoading && !searchError && (
                  <div className="section-block compact-block">
                    <div className="section-heading"><h2>Tracks</h2><span className="muted">{selectedSearchTracks.length} results</span></div>
                    <TrackList
                      tracks={selectedSearchTracks}
                      loading={false}
                      error={null}
                      currentId={player.currentTrack?.id}
                      onRetry={() => undefined}
                      onPlay={startPlayback}
                      playlists={playlists}
                      onAdd={user ? addTrackToPlaylist : undefined}
                    />
                  </div>
                )}
              </>
            ) : <p className="state-message">Search across tracks, artists, and albums.</p>}
          </section>
        )}

        {view === "library" && (
          <section className="section-block library-page">
            <p className="eyebrow">YOUR MUSIC</p>
            <div className="section-heading library-heading"><h1 className="page-title">Your Library</h1>{user && <button className="button button-primary" onClick={() => setCreateOpen(true)}>＋ New playlist</button>}</div>
            {!user ? (
              <div className="empty-panel"><div className="empty-icon">♫</div><h2>Your library is waiting</h2><p>Sign in to create and keep your playlists in one place.</p><button className="button button-primary" onClick={() => { setAuthMode("login"); setAuthOpen(true); }}>Sign in</button></div>
            ) : (
              <>
                {playlistError && <p className="state-error">{playlistError}</p>}
                {selectedPlaylist ? (
                  <div className="playlist-detail">
                    <button className="text-button back-button" onClick={() => setSelectedPlaylist(null)}>← All playlists</button>
                    <div className="playlist-title-row"><div><p className="eyebrow">PLAYLIST</p><h2>{selectedPlaylist.name}</h2><p className="muted">{selectedPlaylist.description || "Your personal collection"}</p></div><button className="button button-primary" disabled={!selectedPlaylist.tracks?.length} onClick={() => startPlayback(selectedPlaylist.tracks ?? [], 0)}>▶ Play playlist</button></div>
                    {(selectedPlaylist.tracks ?? []).map((track, index) => (
                      <article className="track-row" key={track.id}>
                        <button className="track-main" onClick={() => startPlayback(selectedPlaylist.tracks ?? [], index)} aria-label={`Play ${track.title}`}>
                          <span className="cover-wrap">{track.cover_url ? <img className="track-cover" src={track.cover_url} alt="" /> : <span className="track-cover cover-placeholder">♫</span>}</span>
                          <span className="track-copy"><span className="track-title">{track.title}</span><span className="track-subtitle">{track.artist_name}</span></span>
                        </button>
                        <button className="icon-button danger-action" aria-label={`Remove ${track.title} from playlist`} onClick={() => void removePlaylistTrack(track.id)}>−</button>
                        <span className="track-duration">{formatTime(track.duration_sec)}</span>
                      </article>
                    ))}
                    {!selectedPlaylist.tracks?.length && <p className="state-message">This playlist is empty. Add tracks from the Discover or Search views.</p>}
                  </div>
                ) : (
                  <>
                    {playlists.length === 0 && <div className="empty-panel"><div className="empty-icon">＋</div><h2>Create a playlist</h2><p>Collect tracks and play them in your own order.</p><button className="button button-primary" onClick={() => setCreateOpen(true)}>Create playlist</button></div>}
                    <div className="playlist-grid">
                      {playlists.map((playlist) => <button className="playlist-card" key={playlist.id} onClick={() => void openPlaylist(playlist)}>
                        <span className="playlist-art">♫</span><span className="playlist-card-title">{playlist.name}</span><span className="playlist-card-subtitle">{playlist.description || "Playlist"}</span>
                      </button>)}
                    </div>
                  </>
                )}
              </>
            )}
          </section>
        )}
      </main>

      <footer className="player-bar">
        <div className="now-playing">
          {player.currentTrack ? (
            <>
              {player.currentTrack.cover_url
                ? <img className="now-cover" src={player.currentTrack.cover_url} alt="" />
                : <span className="now-cover cover-placeholder">♫</span>}
              <span className="now-copy"><strong>{player.currentTrack.title}</strong><span>{player.currentTrack.artist_name}</span></span>
            </>
          ) : <span className="now-empty">Pick a track to start listening</span>}
        </div>
        <div className="player-controls">
          <div className="transport">
            <button className={`player-icon${player.shuffle ? " control-active" : ""}`} onClick={player.toggleShuffle} aria-label="Toggle shuffle" title="Shuffle">⤨</button>
            <button className="player-icon" onClick={player.previous} disabled={!player.currentTrack} aria-label="Previous track">⏮</button>
            <button className="play-toggle" onClick={player.togglePlayPause} disabled={!player.currentTrack} aria-label={player.isPlaying ? "Pause" : "Play"}>{player.isPlaying ? "Ⅱ" : "▶"}</button>
            <button className="player-icon" onClick={player.next} disabled={!player.currentTrack} aria-label="Next track">⏭</button>
            <button className={`player-icon${player.repeat !== "off" ? " control-active" : ""}`} onClick={player.cycleRepeat} aria-label={`Repeat ${player.repeat}`} title={`Repeat ${player.repeat}`}>{player.repeat === "one" ? "↻¹" : "↻"}</button>
          </div>
          <div className="progress-line"><span>{formatTime(player.currentTime)}</span><input type="range" min={0} max={player.duration || 0} step={0.1} value={Math.min(player.currentTime, player.duration || 0)} onChange={(event) => player.seek(Number(event.target.value))} aria-label="Track position" disabled={!player.currentTrack} /><span>{formatTime(player.duration)}</span></div>
          {player.error && <span className="player-error" role="status">{player.error}</span>}
        </div>
        <div className="player-tools">
          <button className="player-icon queue-toggle" onClick={() => setQueueOpen(true)} aria-label="Open queue" title="Queue">☷</button>
          <span aria-hidden="true">◖</span>
          <input type="range" min={0} max={1} step={0.01} value={player.volume} onChange={(event) => player.setVolume(Number(event.target.value))} aria-label="Volume" />
        </div>
      </footer>

      {notice && <div className="toast" role="status">{notice}</div>}

      {authOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setAuthOpen(false); }}>
        <section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="auth-title">
          <button className="modal-close" onClick={() => setAuthOpen(false)} aria-label="Close">×</button>
          <span className="brand-mark modal-mark">♫</span>
          <p className="eyebrow">WELCOME TO MUPHIC</p>
          <h2 id="auth-title">
            {authMode === "login" ? "Sign in" : authMode === "register" ? "Create your account" : "Reset your password"}
          </h2>
          {!firebaseConfigured && <p className="inline-note firebase-notice">Add your Firebase web app settings to `.env` to enable authentication.</p>}
          {authMode !== "reset" && (
            <>
              <div className="auth-providers">
                <button className="social-button" type="button" disabled={authLoading} onClick={() => void submitSocialAuth("google")}>
                  <span className="social-google" aria-hidden="true">G</span>Continue with Google
                </button>
                <button className="social-button" type="button" disabled={authLoading} onClick={() => void submitSocialAuth("facebook")}>
                  <span className="social-facebook" aria-hidden="true">f</span>Continue with Facebook
                </button>
              </div>
              <div className="auth-divider"><span>or use email</span></div>
            </>
          )}
          <form className="form-stack" onSubmit={(event) => void submitAuth(event)}>
            {authMode === "register" && <label>Display name<input name="display_name" required maxLength={80} autoComplete="name" /></label>}
            <label>Email<input name="email" type="email" required autoComplete="email" /></label>
            {authMode !== "reset" && <label>Password<input name="password" type="password" required minLength={8} autoComplete={authMode === "login" ? "current-password" : "new-password"} /></label>}
            {authMode === "login" && <button className="text-button forgot-link" type="button" onClick={() => { setAuthMode("reset"); setAuthError(null); }}>Forgot password?</button>}
            {authError && <p className="state-error">{authError}</p>}
            <button className="button button-primary submit-button" disabled={authLoading}>
              {authLoading ? "Please wait…" : authMode === "login" ? "Sign in" : authMode === "register" ? "Create account" : "Send reset link"}
            </button>
          </form>
          <p className="modal-switch">
            {authMode === "reset" ? (
              <>Remembered your password? <button className="text-button" type="button" onClick={() => { setAuthMode("login"); setAuthError(null); }}>Back to sign in</button></>
            ) : authMode === "login" ? (
              <>New to Muphic? <button className="text-button" type="button" onClick={() => { setAuthMode("register"); setAuthError(null); }}>Create an account</button></>
            ) : (
              <>Already have an account? <button className="text-button" type="button" onClick={() => { setAuthMode("login"); setAuthError(null); }}>Sign in</button></>
            )}
          </p>
        </section>
      </div>}

      {createOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setCreateOpen(false); }}>
        <section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="playlist-modal-title">
          <button className="modal-close" onClick={() => setCreateOpen(false)} aria-label="Close">×</button>
          <p className="eyebrow">YOUR COLLECTION</p><h2 id="playlist-modal-title">New playlist</h2>
          <form className="form-stack" onSubmit={(event) => void createPlaylist(event)}>
            <label>Name<input name="name" required maxLength={100} /></label>
            <label>Description <span className="muted">(optional)</span><textarea name="description" rows={3} maxLength={500} /></label>
            {playlistError && <p className="state-error">{playlistError}</p>}
            <button className="button button-primary submit-button">Create playlist</button>
          </form>
        </section>
      </div>}

      {queueOpen && <div className="drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setQueueOpen(false); }}>
        <aside className="queue-drawer" aria-label="Playback queue">
          <div className="drawer-heading"><div><p className="eyebrow">UP NEXT</p><h2>Queue</h2></div><button className="modal-close" onClick={() => setQueueOpen(false)} aria-label="Close queue">×</button></div>
          {player.queue.map((track, index) => <div className={`queue-row${index === player.currentIndex ? " is-active" : ""}`} key={`${track.id}-${index}`}>
            <button className="queue-track" onClick={() => startPlayback(player.queue, index)}><span className="queue-position">{index === player.currentIndex ? "♫" : index + 1}</span><span><strong>{track.title}</strong><small>{track.artist_name}</small></span></button>
            <span className="queue-actions"><button className="text-button" aria-label="Move up" disabled={index === 0} onClick={() => player.reorderQueue(index, index - 1)}>↑</button><button className="text-button" aria-label="Move down" disabled={index === player.queue.length - 1} onClick={() => player.reorderQueue(index, index + 1)}>↓</button><button className="text-button danger-action" aria-label="Remove from queue" onClick={() => player.removeFromQueue(index)}>×</button></span>
          </div>)}
          {player.queue.length === 0 && <p className="state-message">Your queue is empty.</p>}
          <p className="drawer-footnote">Queue is stored on this device for now.</p>
        </aside>
      </div>}
    </div>
  );
}

function TrackList({
  tracks, loading, error, currentId, onRetry, onPlay, playlists, onAdd,
}: {
  tracks: Track[];
  loading: boolean;
  error: string | null;
  currentId?: string;
  onRetry: () => void;
  onPlay: (tracks: Track[], index: number) => void;
  playlists: Playlist[];
  onAdd?: (playlistId: string, trackId: string) => void;
}) {
  if (loading) return <p className="state-message">Loading tracks… The server may take a moment to wake up.</p>;
  if (error) return <div className="empty-panel compact-empty"><p className="state-error">{error}</p><button className="button button-outline" onClick={onRetry}>Try again</button></div>;
  if (tracks.length === 0) return <p className="state-message">No tracks found.</p>;
  return <div className="track-list">{tracks.map((track, index) => (
    <TrackRow key={track.id} track={track} tracks={tracks} index={index} active={currentId === track.id} onPlay={onPlay} playlists={playlists} onAdd={onAdd} />
  ))}</div>;
}

function ResultChips({ title, items }: { title: string; items: string[] }) {
  return <div className="result-group"><h2>{title}</h2><div className="result-chips">{items.map((item) => <span className="result-chip" key={item}>{item}</span>)}</div></div>;
}
