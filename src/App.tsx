import { useEffect, useState, type FormEvent, type MouseEvent } from "react";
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
import { ApiError, api, type Album, type Artist, type NeonProfile, type Playlist, type SearchResults, type Track, type User } from "./lib/api";
import { usePlayer } from "./context/usePlayer";
import type { PlayerContextValue } from "./context/playerContextStore";
import { auth, firebaseConfigured, requireFirebaseAuth } from "./lib/firebase";
import UploadPage from "./pages/UploadPage";
import {
  readLibraryData,
  recordRecentlyPlayed,
  saveFavorites,
  TRACK_PLAYED_EVENT,
  type RecentlyPlayedEntry,
} from "./lib/libraryStore";

type View = "home" | "search" | "library" | "artist" | "album" | "upload";
type AuthMode = "login" | "register" | "reset";
type ThemeMode = "light" | "dark" | "auto";
type PlayerTab = "playing" | "queue";
type TrackContext = {
  track: Track;
  tracks: Track[];
  index: number;
  x: number;
  y: number;
};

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
  isFavorite,
  onToggleFavorite,
  playedAt,
  onContextMenu,
}: {
  track: Track;
  tracks: Track[];
  index: number;
  active: boolean;
  onPlay: (tracks: Track[], index: number) => void;
  playlists: Playlist[];
  onAdd?: (playlistId: string, trackId: string) => void;
  isFavorite: boolean;
  onToggleFavorite: (track: Track) => void;
  playedAt?: number;
  onContextMenu?: (event: MouseEvent<HTMLElement>, track: Track, tracks: Track[], index: number) => void;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <article
      className={`track-row${active ? " is-active" : ""}`}
      onContextMenu={(event) => onContextMenu?.(event, track, tracks, index)}
    >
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
          {playedAt !== undefined && <span className="track-played-at">Played {formatPlayedAt(playedAt)}</span>}
        </span>
      </button>
      <button
        className={`icon-button favorite-button${isFavorite ? " is-favorite" : ""}`}
        onClick={() => onToggleFavorite(track)}
        aria-label={isFavorite ? `Remove ${track.title} from favorites` : `Add ${track.title} to favorites`}
        aria-pressed={isFavorite}
        title={isFavorite ? "Remove from favorites" : "Add to favorites"}
      >
        <span className="material-symbols-outlined" aria-hidden="true">{isFavorite ? "favorite" : "favorite_border"}</span>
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

function formatPlayedAt(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(timestamp);
}

export default function App() {
  const player = usePlayer();
  const [view, setView] = useState<View>(() => window.location.pathname === "/upload" ? "upload" : "home");
  const [themeMode, setThemeMode] = useState<ThemeMode>("dark");
  const [expandedPlayer, setExpandedPlayer] = useState(false);
  const [playerTab, setPlayerTab] = useState<PlayerTab>("playing");
  const [tracks, setTracks] = useState<Track[]>([]);
  const [favoriteTracks, setFavoriteTracks] = useState<Track[]>([]);
  const [recentlyPlayed, setRecentlyPlayed] = useState<RecentlyPlayedEntry[]>([]);
  const [libraryError, setLibraryError] = useState<string | null>(null);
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
  const [selectedArtist, setSelectedArtist] = useState<Artist | null>(null);
  const [selectedAlbum, setSelectedAlbum] = useState<Album | null>(null);
  const [trackContext, setTrackContext] = useState<TrackContext | null>(null);
  const favoriteIds = new Set(favoriteTracks.map((track) => track.id));
  const isAdmin = Boolean(
    neonProfile?.is_admin === true &&
    neonProfile.firebase_uid === user?.firebase_uid &&
    neonProfile.firebase_uid === auth?.currentUser?.uid &&
    neonProfile.email.toLocaleLowerCase() === user?.email.toLocaleLowerCase(),
  );

  useEffect(() => {
    const loadLibrary = () => {
      try {
        const data = readLibraryData();
        setFavoriteTracks(data.favorites);
        setRecentlyPlayed(data.recentlyPlayed);
        setLibraryError(null);
      } catch (error) {
        setLibraryError(error instanceof Error ? error.message : "Could not load saved library data.");
      }
    };
    const onTrackPlayed = (event: Event) => {
      const track = (event as CustomEvent<Track>).detail;
      try {
        setRecentlyPlayed(recordRecentlyPlayed(track));
        setLibraryError(null);
      } catch (error) {
        setLibraryError(error instanceof Error ? error.message : "Could not save listening history.");
      }
    };
    loadLibrary();
    window.addEventListener(TRACK_PLAYED_EVENT, onTrackPlayed);
    return () => window.removeEventListener(TRACK_PLAYED_EVENT, onTrackPlayed);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const systemTheme = window.matchMedia("(prefers-color-scheme: light)");
    const applyTheme = () => {
      root.dataset.theme = themeMode === "auto"
        ? systemTheme.matches ? "light" : "dark"
        : themeMode;
    };
    applyTheme();
    systemTheme.addEventListener("change", applyTheme);
    return () => systemTheme.removeEventListener("change", applyTheme);
  }, [themeMode]);

  useEffect(() => {
    const path = view === "upload" ? "/upload" : "/";
    if (window.location.pathname !== path) window.history.pushState(null, "", path);
  }, [view]);

  useEffect(() => {
    const onPopState = () => setView(window.location.pathname === "/upload" ? "upload" : "home");
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (!expandedPlayer) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [expandedPlayer]);

  useEffect(() => {
    if (!trackContext) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(".track-context-menu")) return;
      setTrackContext(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTrackContext(null);
    };
    const closeMenu = () => setTrackContext(null);
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("scroll", closeMenu, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("scroll", closeMenu, true);
    };
  }, [trackContext]);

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
        promptSignInForUnauthorized(error);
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

  function toggleFavorite(track: Track) {
    const updated = favoriteTracks.some((favorite) => favorite.id === track.id)
      ? favoriteTracks.filter((favorite) => favorite.id !== track.id)
      : [track, ...favoriteTracks];
    try {
      saveFavorites(updated);
      setFavoriteTracks(updated);
      setLibraryError(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not save favorites.";
      setLibraryError(message);
      showNotice(message);
    }
  }

  function promptSignInForUnauthorized(error: unknown) {
    if (error instanceof ApiError && error.status === 401) {
      setAuthMode("login");
      setAuthOpen(true);
    }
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

  function openArtist(artist: Artist) {
    setSelectedArtist(artist);
    setSelectedAlbum(null);
    setView("artist");
  }

  function openAlbum(album: Album) {
    setSelectedAlbum(album);
    setSelectedArtist(null);
    setView("album");
  }

  function showTrackContext(
    event: MouseEvent<HTMLElement>,
    track: Track,
    list: Track[],
    index: number,
  ) {
    event.preventDefault();
    setTrackContext({ track, tracks: list, index, x: event.clientX, y: event.clientY });
  }

  function playContextTrack() {
    if (!trackContext) return;
    if (player.currentTrack?.id === trackContext.track.id) {
      if (!player.isPlaying) player.togglePlayPause();
    } else {
      player.playQueue(trackContext.tracks, trackContext.index);
    }
    setTrackContext(null);
  }

  function openContextArtist() {
    if (!trackContext) return;
    const { track } = trackContext;
    openArtist({
      id: track.artist_id ?? track.artist_name,
      name: track.artist_name,
      bio: track.artist_bio,
    });
    setTrackContext(null);
  }

  function openContextAlbum() {
    const albumTitle = trackContext?.track.album_title;
    if (!trackContext || !albumTitle) return;
    const { track } = trackContext;
    openAlbum({
      id: track.album_id ?? albumTitle,
      artist_id: track.artist_id,
      title: albumTitle,
      artist_name: track.artist_name,
      cover_url: track.cover_url,
    });
    setTrackContext(null);
  }

  async function addTrackToPlaylist(playlistId: string, trackId: string) {
    try {
      await api.addToPlaylist(playlistId, trackId);
      showNotice("Added to playlist.");
    } catch (error) {
      promptSignInForUnauthorized(error);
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
      promptSignInForUnauthorized(error);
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
      promptSignInForUnauthorized(error);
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
      promptSignInForUnauthorized(error);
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

  function openExpandedPlayer() {
    setPlayerTab("playing");
    setQueueOpen(true);
    setExpandedPlayer(true);
  }

  function closeExpandedPlayer() {
    setExpandedPlayer(false);
    setQueueOpen(false);
  }

  function clearUpcomingQueue() {
    player.clearUpcoming();
  }

  const knownTracks = Array.from(new Map(
    [...tracks, ...(searchResults?.tracks ?? []), ...selectedSearchTracks]
      .map((track) => [track.id, track]),
  ).values());
  const artistTracks = selectedArtist
    ? knownTracks.filter((track) => track.artist_id
      ? track.artist_id === selectedArtist.id
      : track.artist_name.toLocaleLowerCase() === selectedArtist.name.toLocaleLowerCase())
    : [];
  const albumTracks = selectedAlbum
    ? knownTracks.filter((track) =>
      track.album_id
        ? track.album_id === selectedAlbum.id
        : track.album_title?.toLocaleLowerCase() === selectedAlbum.title.toLocaleLowerCase() &&
          (track.artist_id && selectedAlbum.artist_id
            ? track.artist_id === selectedAlbum.artist_id
            : !selectedAlbum.artist_name || track.artist_name.toLocaleLowerCase() === selectedAlbum.artist_name.toLocaleLowerCase()),
    )
    : [];

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button className="brand" onClick={() => { setView("home"); setSelectedPlaylist(null); }} aria-label="Muphic home">
          <span className="brand-mark"><span className="material-symbols-outlined">graphic_eq</span></span>
          <span>Muphic</span>
        </button>
        <nav className="primary-nav" aria-label="Main navigation">
          <button className={view === "home" ? "nav-link selected" : "nav-link"} onClick={() => { setView("home"); setSelectedPlaylist(null); }}>
            <span className="material-symbols-outlined" aria-hidden="true">home</span>Discover
          </button>
          <button className={view === "search" ? "nav-link selected" : "nav-link"} onClick={() => { setView("search"); setSelectedPlaylist(null); }}>
            <span className="material-symbols-outlined" aria-hidden="true">search</span>Search
          </button>
          <button className={view === "library" ? "nav-link selected" : "nav-link"} onClick={() => { setView("library"); setSelectedPlaylist(null); }}>
            <span className="material-symbols-outlined" aria-hidden="true">library_music</span>Your Library
          </button>
          {isAdmin && <button className={view === "upload" ? "nav-link selected" : "nav-link"} onClick={() => setView("upload")}>
            <span className="material-symbols-outlined" aria-hidden="true">cloud_upload</span>Upload music
          </button>}
        </nav>
        <div className="sidebar-playlists">
          <div className="sidebar-section-heading">
            <span>Your playlists</span>
            {user && <button className="icon-button" onClick={() => setCreateOpen(true)} aria-label="Create playlist">＋</button>}
          </div>
          {playlists.length ? playlists.slice(0, 6).map((playlist) => (
            <button className="playlist-nav-item" key={playlist.id} onClick={() => { setView("library"); void openPlaylist(playlist); }}>
              <span className="material-symbols-outlined" aria-hidden="true">queue_music</span>
              <span>{playlist.name}</span>
            </button>
          )) : <p className="sidebar-empty">{user ? "Your playlists will appear here." : "Sign in to save your playlists."}</p>}
          {!user && <button className="sidebar-signin" onClick={() => { setAuthMode("login"); setAuthOpen(true); }}>Sign in to create playlists</button>}
        </div>
        <div className="sidebar-bottom">
          <button className="nav-link" onClick={() => {
            if (user) void signOut();
            else { setAuthMode("login"); setAuthOpen(true); }
          }}>
            <span className="material-symbols-outlined" aria-hidden="true">{user ? "logout" : "person"}</span>{user ? "Sign out" : "Sign in"}
          </button>
        </div>
      </aside>

      <div className="app-main">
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
        <header className="topbar">
          <button className="brand mobile-brand" onClick={() => { setView("home"); setSelectedPlaylist(null); }} aria-label="Muphic home">
            <span className="brand-mark"><span className="material-symbols-outlined" aria-hidden="true">graphic_eq</span></span>
            <span>Muphic</span>
          </button>
          <form className="header-search" onSubmit={(event) => { event.preventDefault(); setView("search"); }}>
            <span className="material-symbols-outlined" aria-hidden="true">search</span>
            <input aria-label="Search tracks" placeholder="Search tracks, artists, albums..." value={query} onFocus={() => setView("search")} onChange={(event) => updateQuery(event.target.value)} />
            {query && <button type="button" className="search-clear" aria-label="Clear search" onClick={() => updateQuery("")}>×</button>}
          </form>
          <div className="topbar-actions">
            <div className="theme-switch" role="group" aria-label="Theme mode">
              {(["light", "dark", "auto"] as const).map((mode) => (
                <button key={mode} type="button" className={themeMode === mode ? "is-selected" : ""} onClick={() => setThemeMode(mode)} aria-pressed={themeMode === mode}>
                  {mode === "auto" ? "Auto" : mode === "dark" ? "Dark" : "Light"}
                </button>
              ))}
            </div>
            {user ? (
              <div className="account-area">
                {user.avatar_url
                  ? <img className="avatar" src={user.avatar_url} alt="" />
                  : <span className="avatar avatar-initial">{(user.display_name || user.email).slice(0, 1).toUpperCase()}</span>}
                <span className="account-name">{user.display_name || user.email}</span>
                <button className="button button-quiet" onClick={signOut}>Sign out</button>
              </div>
            ) : <button className="button button-primary sign-in-button" onClick={() => { setAuthMode("login"); setAuthOpen(true); }}>Sign in</button>}
          </div>
        </header>

        {expandedPlayer ? (
          <ExpandedPlayer
            player={player}
            tab={playerTab}
            onTabChange={setPlayerTab}
            queueOpen={queueOpen}
            onToggleQueue={() => setQueueOpen((open) => !open)}
            onClose={closeExpandedPlayer}
            onClearQueue={clearUpcomingQueue}
            onPlayTrack={(index) => startPlayback(player.queue, index)}
            onOpenSignIn={() => { setAuthMode("login"); setAuthOpen(true); }}
            onAddToPlaylist={addTrackToPlaylist}
            playlists={playlists}
            canAddToPlaylist={Boolean(user)}
            onCreatePlaylist={() => setCreateOpen(true)}
            favoriteIds={favoriteIds}
            onToggleFavorite={toggleFavorite}
            onOpenArtist={(track) => {
              closeExpandedPlayer();
              openArtist({
                id: track.artist_id ?? track.artist_name,
                name: track.artist_name,
                bio: track.artist_bio,
              });
            }}
            onOpenAlbum={(track) => {
              if (!track.album_title) return;
              closeExpandedPlayer();
              openAlbum({
                id: track.album_id ?? track.album_title,
                artist_id: track.artist_id,
                title: track.album_title,
                artist_name: track.artist_name,
                cover_url: track.cover_url,
              });
            }}
            onTrackContext={showTrackContext}
          />
        ) : view === "upload" ? (
          <UploadPage isAdmin={isAdmin} signedIn={Boolean(user)} onPlay={(track) => startPlayback([track], 0)} />
        ) : <main className="page-content">
        {view === "home" && (
          <>
            <section className="welcome-section">
              <div>
                <p className="eyebrow">A LITTLE MUSIC FOR YOUR DAY</p>
                <h1>Good afternoon{user?.display_name ? `, ${user.display_name.split(" ")[0]}` : ""}</h1>
                <p className="welcome-note">Find a familiar favorite or follow a new sound.</p>
              </div>
              <button className="button button-primary" onClick={() => {
                if (tracks.length) startPlayback(tracks, 0);
                else setView("search");
              }}><span className="material-symbols-outlined">play_arrow</span>Play something</button>
            </section>

            <section className="section-block">
              <div className="section-heading">
                <div><p className="eyebrow">A PLACE TO BEGIN</p><h2>Quick picks</h2></div>
                <button className="text-button" onClick={() => setView("search")}>Explore all <span aria-hidden="true">→</span></button>
              </div>
              {loadingTracks ? <p className="state-message">Loading tracks… The server may take a moment to wake up.</p> : tracks.length ? (
                <div className="quick-picks-grid">
                  {tracks.slice(0, 6).map((track, index) => (
                    <button
                      className="quick-pick"
                      key={track.id}
                      onClick={() => startPlayback(tracks, index)}
                      onContextMenu={(event) => showTrackContext(event, track, tracks, index)}
                    >
                        {track.cover_url ? <img src={track.cover_url} alt="" /> : <span className="quick-pick-cover material-symbols-outlined" aria-hidden="true">graphic_eq</span>}
                      <span className="quick-pick-copy"><strong>{track.title}</strong><span>{track.artist_name}</span></span>
                      <span className="quick-pick-play material-symbols-outlined" aria-hidden="true">play_arrow</span>
                    </button>
                  ))}
                </div>
              ) : <p className="state-message">No tracks are available yet.</p>}
            </section>

            {tracks.length > 0 && (
              <section className="section-block">
                <div className="section-heading">
                  <div><p className="eyebrow">PICKED FROM THE CATALOG</p><h2>Featured tracks</h2></div>
                  <span className="muted">A few listener favorites</span>
                </div>
                <div className="featured-grid">
                  {[...tracks].sort((a, b) => b.play_count - a.play_count).slice(0, 4).map((track) => {
                    const index = tracks.findIndex((item) => item.id === track.id);
                    return (
                      <article
                        className="featured-card"
                        key={track.id}
                        onContextMenu={(event) => showTrackContext(event, track, tracks, index)}
                      >
                        <button className="featured-art" onClick={() => startPlayback(tracks, index)} aria-label={`Play ${track.title}`}>
                          {track.cover_url ? <img src={track.cover_url} alt="" /> : <span className="material-symbols-outlined" aria-hidden="true">graphic_eq</span>}
                          <span className="featured-play material-symbols-outlined" aria-hidden="true">play_arrow</span>
                        </button>
                        <h3>{track.title}</h3>
                        <p>{track.artist_name}</p>
                      </article>
                    );
                  })}
                </div>
              </section>
            )}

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
                favoriteIds={favoriteIds}
                onToggleFavorite={toggleFavorite}
                onTrackContext={showTrackContext}
              />
            </section>
          </>
        )}

        {view === "artist" && selectedArtist && (
          <section className="section-block detail-page">
            <button className="text-button back-button" onClick={() => setView("search")}>← Back to search</button>
            <section className="detail-hero">
              {selectedArtist.avatar_url
                ? <img className="detail-art artist-detail-art" src={selectedArtist.avatar_url} alt="" />
                : <span className="detail-art artist-detail-placeholder material-symbols-outlined" aria-hidden="true">person</span>}
              <div className="detail-heading">
                <p className="eyebrow">ARTIST</p>
                <h1 className="page-title">{selectedArtist.name}</h1>
                <p className="muted">{artistTracks.length} {artistTracks.length === 1 ? "track" : "tracks"} in the available catalog</p>
              </div>
              <button className="button button-primary detail-play" onClick={() => startPlayback(artistTracks, 0)} disabled={!artistTracks.length}>
                <span className="material-symbols-outlined" aria-hidden="true">play_arrow</span>Play artist
              </button>
            </section>
            <div className="section-heading"><h2>Tracks</h2></div>
            <TrackList
              tracks={artistTracks}
              loading={loadingTracks}
              error={trackError}
              currentId={player.currentTrack?.id}
              onRetry={() => {
                setLoadingTracks(true);
                void api.tracks().then((data) => {
                  setTracks(data);
                  setTrackError(null);
                }).catch((error: unknown) => setTrackError(error instanceof Error ? error.message : "Could not load tracks."))
                  .finally(() => setLoadingTracks(false));
              }}
              onPlay={startPlayback}
              playlists={playlists}
              onAdd={user ? addTrackToPlaylist : undefined}
              favoriteIds={favoriteIds}
              onToggleFavorite={toggleFavorite}
              onTrackContext={showTrackContext}
            />
          </section>
        )}

        {view === "album" && selectedAlbum && (
          <section className="section-block detail-page">
            <button className="text-button back-button" onClick={() => setView("search")}>← Back to search</button>
            <section className="detail-hero">
              {selectedAlbum.cover_url
                ? <img className="detail-art" src={selectedAlbum.cover_url} alt="" />
                : <span className="detail-art detail-art-placeholder material-symbols-outlined" aria-hidden="true">album</span>}
              <div className="detail-heading">
                <p className="eyebrow">ALBUM</p>
                <h1 className="page-title">{selectedAlbum.title}</h1>
                {selectedAlbum.artist_name && <p className="muted">{selectedAlbum.artist_name}</p>}
                <p className="muted">{albumTracks.length} {albumTracks.length === 1 ? "track" : "tracks"} in the available catalog</p>
              </div>
              <button className="button button-primary detail-play" onClick={() => startPlayback(albumTracks, 0)} disabled={!albumTracks.length}>
                <span className="material-symbols-outlined" aria-hidden="true">play_arrow</span>Play album
              </button>
            </section>
            <div className="section-heading"><h2>Tracks</h2></div>
            <TrackList
              tracks={albumTracks}
              loading={loadingTracks}
              error={trackError}
              currentId={player.currentTrack?.id}
              onRetry={() => {
                setLoadingTracks(true);
                void api.tracks().then((data) => {
                  setTracks(data);
                  setTrackError(null);
                }).catch((error: unknown) => setTrackError(error instanceof Error ? error.message : "Could not load tracks."))
                  .finally(() => setLoadingTracks(false));
              }}
              onPlay={startPlayback}
              playlists={playlists}
              onAdd={user ? addTrackToPlaylist : undefined}
              favoriteIds={favoriteIds}
              onToggleFavorite={toggleFavorite}
              onTrackContext={showTrackContext}
            />
          </section>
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
                {searchResults?.artists.length ? (
                  <ResultChips
                    title="Artists"
                    items={searchResults.artists}
                    getLabel={(artist) => artist.name}
                    onSelect={openArtist}
                  />
                ) : null}
                {searchResults?.albums.length ? (
                  <ResultChips
                    title="Albums"
                    items={searchResults.albums}
                    getLabel={(album) => `${album.title}${album.artist_name ? ` · ${album.artist_name}` : ""}`}
                    onSelect={openAlbum}
                  />
                ) : null}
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
                      favoriteIds={favoriteIds}
                      onToggleFavorite={toggleFavorite}
                      onTrackContext={showTrackContext}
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
            <div className="section-heading library-heading"><h1 className="page-title">Your Library</h1></div>
            {libraryError && <p className="state-error" role="alert">{libraryError}</p>}

            <section className="section-block">
              <div className="section-heading"><div><p className="eyebrow">YOUR FAVORITES</p><h2>Liked songs</h2></div><span className="muted">{favoriteTracks.length} tracks · saved on this device</span></div>
              {favoriteTracks.length ? (
                <TrackList
                  tracks={favoriteTracks}
                  loading={false}
                  error={null}
                  currentId={player.currentTrack?.id}
                  onRetry={() => undefined}
                  onPlay={startPlayback}
                  playlists={playlists}
                  onAdd={user ? addTrackToPlaylist : undefined}
                  favoriteIds={favoriteIds}
                  onToggleFavorite={toggleFavorite}
                  onTrackContext={showTrackContext}
                />
              ) : <p className="state-message">Use the heart beside a track to save it here.</p>}
            </section>

            <section className="section-block">
              <div className="section-heading"><div><p className="eyebrow">YOUR LISTENING</p><h2>Recently played</h2></div><span className="muted">Last 50 tracks · saved on this device</span></div>
              {recentlyPlayed.length ? (
                <div className="track-list">
                  {recentlyPlayed.map(({ track, playedAt }, index) => (
                    <TrackRow
                      key={`${track.id}-${playedAt}`}
                      track={track}
                      tracks={recentlyPlayed.map((entry) => entry.track)}
                      index={index}
                      active={player.currentTrack?.id === track.id}
                      onPlay={startPlayback}
                      playlists={playlists}
                      onAdd={user ? addTrackToPlaylist : undefined}
                      isFavorite={favoriteIds.has(track.id)}
                      onToggleFavorite={toggleFavorite}
                      playedAt={playedAt}
                      onContextMenu={showTrackContext}
                    />
                  ))}
                </div>
              ) : <p className="state-message">Tracks you start playing will appear here.</p>}
            </section>

            <section className="section-block">
              <div className="section-heading"><div><p className="eyebrow">YOUR COLLECTION</p><h2>Playlists</h2></div>{user && <button className="button button-primary" onClick={() => setCreateOpen(true)}>＋ New playlist</button>}</div>
              {!user ? (
                <div className="empty-panel compact-empty"><h2>Save your playlists</h2><p>Sign in to create and keep playlists across your account.</p><button className="button button-primary" onClick={() => { setAuthMode("login"); setAuthOpen(true); }}>Sign in</button></div>
              ) : (
                <>
                  {playlistError && <p className="state-error">{playlistError}</p>}
                  {selectedPlaylist ? (
                    <div className="playlist-detail">
                      <button className="text-button back-button" onClick={() => setSelectedPlaylist(null)}>← All playlists</button>
                      <div className="playlist-title-row"><div><p className="eyebrow">PLAYLIST</p><h2>{selectedPlaylist.name}</h2><p className="muted">{selectedPlaylist.description || "Your personal collection"}</p></div><button className="button button-primary" disabled={!selectedPlaylist.tracks?.length} onClick={() => startPlayback(selectedPlaylist.tracks ?? [], 0)}>▶ Play playlist</button></div>
                      {(selectedPlaylist.tracks ?? []).map((track, index) => (
                        <article
                          className="track-row"
                          key={track.id}
                          onContextMenu={(event) => showTrackContext(event, track, selectedPlaylist.tracks ?? [], index)}
                        >
                          <button className="track-main" onClick={() => startPlayback(selectedPlaylist.tracks ?? [], index)} aria-label={`Play ${track.title}`}>
                            <span className="cover-wrap">{track.cover_url ? <img className="track-cover" src={track.cover_url} alt="" /> : <span className="track-cover cover-placeholder">♫</span>}</span>
                            <span className="track-copy"><span className="track-title">{track.title}</span><span className="track-subtitle">{track.artist_name}</span></span>
                          </button>
                          <button className={`icon-button favorite-button${favoriteIds.has(track.id) ? " is-favorite" : ""}`} onClick={() => toggleFavorite(track)} aria-label={favoriteIds.has(track.id) ? `Remove ${track.title} from favorites` : `Add ${track.title} to favorites`} aria-pressed={favoriteIds.has(track.id)}>
                            <span className="material-symbols-outlined" aria-hidden="true">{favoriteIds.has(track.id) ? "favorite" : "favorite_border"}</span>
                          </button>
                          <button className="icon-button danger-action" aria-label={`Remove ${track.title} from playlist`} onClick={() => void removePlaylistTrack(track.id)}>−</button>
                          <span className="track-duration">{formatTime(track.duration_sec)}</span>
                        </article>
                      ))}
                      {!selectedPlaylist.tracks?.length && <p className="state-message">This playlist is empty. Add tracks from the Discover or Search views.</p>}
                    </div>
                  ) : playlists.length ? (
                    <div className="playlist-grid">
                      {playlists.map((playlist) => <button className="playlist-card" key={playlist.id} onClick={() => void openPlaylist(playlist)}>
                        <span className="playlist-art">♫</span><span className="playlist-card-title">{playlist.name}</span><span className="playlist-card-subtitle">{playlist.description || "Playlist"}</span>
                      </button>)}
                    </div>
                  ) : <div className="empty-panel compact-empty"><h2>Create a playlist</h2><p>Collect tracks and play them in your own order.</p><button className="button button-primary" onClick={() => setCreateOpen(true)}>Create playlist</button></div>}
                </>
              )}
            </section>
          </section>
        )}
      </main>}

      <footer className="player-bar">
      <button className="now-playing" onClick={expandedPlayer ? closeExpandedPlayer : openExpandedPlayer} aria-label={expandedPlayer ? "Collapse expanded player" : player.currentTrack ? `Open now playing: ${player.currentTrack.title}` : "Open expanded player"}>
          {player.currentTrack ? (
            <>
              {player.currentTrack.cover_url
                ? <img className="now-cover" src={player.currentTrack.cover_url} alt="" />
                : <span className="now-cover cover-placeholder">♫</span>}
              <span className="now-copy"><strong>{player.currentTrack.title}</strong><span>{player.currentTrack.artist_name}</span></span>
            </>
          ) : <span className="now-empty">Pick a track to start listening</span>}
        </button>
        <div className="player-controls">
          <div className="transport">
            <button className={`player-icon${player.shuffle ? " control-active" : ""}`} onClick={player.toggleShuffle} aria-label="Toggle shuffle" title="Shuffle"><span className="material-symbols-outlined">shuffle</span></button>
            <button className="player-icon" onClick={player.previous} disabled={!player.currentTrack} aria-label="Previous track"><span className="material-symbols-outlined">skip_previous</span></button>
            <button className="play-toggle" onClick={player.togglePlayPause} disabled={!player.currentTrack} aria-label={player.isPlaying ? "Pause" : "Play"}><span className="material-symbols-outlined">{player.isPlaying ? "pause" : "play_arrow"}</span></button>
            <button className="player-icon" onClick={player.next} disabled={!player.currentTrack} aria-label="Next track"><span className="material-symbols-outlined">skip_next</span></button>
            <button className={`player-icon${player.repeat !== "off" ? " control-active" : ""}`} onClick={player.cycleRepeat} aria-label={`Repeat ${player.repeat}`} title={`Repeat ${player.repeat}`}><span className="material-symbols-outlined">{player.repeat === "one" ? "repeat_one" : "repeat"}</span></button>
          </div>
          <div className="progress-line"><span>{formatTime(player.currentTime)}</span><input type="range" min={0} max={player.duration || 0} step={0.1} value={Math.min(player.currentTime, player.duration || 0)} onChange={(event) => player.seek(Number(event.target.value))} aria-label="Track position" disabled={!player.currentTrack} /><span>{formatTime(player.duration)}</span></div>
          {player.error && <span className="player-error" role="status">{player.error}</span>}
        </div>
        <div className="player-tools">
          <button className="player-icon queue-toggle" onClick={() => setQueueOpen(true)} aria-label="Open queue" title="Queue"><span className="material-symbols-outlined">queue_music</span></button>
          <span className="material-symbols-outlined" aria-hidden="true">volume_up</span>
          <input type="range" min={0} max={1} step={0.01} value={player.volume} onChange={(event) => player.setVolume(Number(event.target.value))} aria-label="Volume" />
        </div>
      </footer>

      <nav className={`mobile-nav${isAdmin ? " is-admin" : ""}`} aria-label="Mobile navigation">
        <button className={view === "home" ? "mobile-nav-item selected" : "mobile-nav-item"} onClick={() => { setView("home"); setSelectedPlaylist(null); }}>
          <span className="material-symbols-outlined" aria-hidden="true">home</span><span>Home</span>
        </button>
        <button className={view === "search" ? "mobile-nav-item selected" : "mobile-nav-item"} onClick={() => { setView("search"); setSelectedPlaylist(null); }}>
          <span className="material-symbols-outlined" aria-hidden="true">search</span><span>Search</span>
        </button>
        <button className={view === "library" ? "mobile-nav-item selected" : "mobile-nav-item"} onClick={() => { setView("library"); setSelectedPlaylist(null); }}>
          <span className="material-symbols-outlined" aria-hidden="true">library_music</span><span>Library</span>
        </button>
        {isAdmin && <button className={view === "upload" ? "mobile-nav-item selected" : "mobile-nav-item"} onClick={() => setView("upload")}>
          <span className="material-symbols-outlined" aria-hidden="true">cloud_upload</span><span>Upload</span>
        </button>}
        <button className="mobile-nav-item" onClick={() => {
          if (user) showNotice(`Signed in as ${user.display_name || user.email}.`);
          else { setAuthMode("login"); setAuthOpen(true); }
        }}>
          <span className="material-symbols-outlined" aria-hidden="true">person</span><span>Profile</span>
        </button>
      </nav>

      {notice && <div className="toast" role="status">{notice}</div>}

      {trackContext && (
        <TrackContextMenu
          context={trackContext}
          playlists={playlists}
          canAddToPlaylist={Boolean(user)}
          isFavorite={favoriteIds.has(trackContext.track.id)}
          onClose={() => setTrackContext(null)}
          onPlay={playContextTrack}
          onPlayNext={() => {
            player.playNext(trackContext.track);
            showNotice(`Added "${trackContext.track.title}" to play next.`);
            setTrackContext(null);
          }}
          onEnqueue={() => {
            player.enqueueTrack(trackContext.track);
            showNotice(`Added "${trackContext.track.title}" to your queue.`);
            setTrackContext(null);
          }}
          onToggleFavorite={() => {
            toggleFavorite(trackContext.track);
            setTrackContext(null);
          }}
          onAddToPlaylist={(playlistId) => {
            void addTrackToPlaylist(playlistId, trackContext.track.id);
            setTrackContext(null);
          }}
          onOpenArtist={openContextArtist}
          onOpenAlbum={openContextAlbum}
          onSignIn={() => {
            setAuthMode("login");
            setAuthOpen(true);
            setTrackContext(null);
          }}
          onCreatePlaylist={() => {
            setCreateOpen(true);
            setTrackContext(null);
          }}
        />
      )}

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

      {queueOpen && !expandedPlayer && <div className="drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setQueueOpen(false); }}>
        <aside className="queue-drawer" aria-label="Playback queue">
          <div className="drawer-heading"><div><p className="eyebrow">UP NEXT</p><h2>Queue</h2></div><button className="modal-close" onClick={() => setQueueOpen(false)} aria-label="Close queue">×</button></div>
          {player.queue.map((track, index) => <div
            className={`queue-row${index === player.currentIndex ? " is-active" : ""}`}
            key={`${track.id}-${index}`}
            onContextMenu={(event) => showTrackContext(event, track, player.queue, index)}
          >
            <button className="queue-track" onClick={() => startPlayback(player.queue, index)}><span className="queue-position">{index === player.currentIndex ? "♫" : index + 1}</span><span><strong>{track.title}</strong><small>{track.artist_name}</small></span></button>
            <span className="queue-actions"><button className="text-button" aria-label="Move up" disabled={index === 0} onClick={() => player.reorderQueue(index, index - 1)}>↑</button><button className="text-button" aria-label="Move down" disabled={index === player.queue.length - 1} onClick={() => player.reorderQueue(index, index + 1)}>↓</button><button className="text-button danger-action" aria-label="Remove from queue" onClick={() => player.removeFromQueue(index)}>×</button></span>
          </div>)}
          {player.queue.length === 0 && <p className="state-message">Your queue is empty.</p>}
          <p className="drawer-footnote">Queue is stored on this device for now.</p>
        </aside>
      </div>}
      </div>
    </div>
  );
}

type ExpandedPlayerProps = {
  player: PlayerContextValue;
  tab: PlayerTab;
  onTabChange: (tab: PlayerTab) => void;
  queueOpen: boolean;
  onToggleQueue: () => void;
  onClose: () => void;
  onClearQueue: () => void;
  onPlayTrack: (index: number) => void;
  onOpenSignIn: () => void;
  onAddToPlaylist: (playlistId: string, trackId: string) => void;
  playlists: Playlist[];
  canAddToPlaylist: boolean;
  onCreatePlaylist: () => void;
  favoriteIds: ReadonlySet<string>;
  onToggleFavorite: (track: Track) => void;
  onOpenArtist: (track: Track) => void;
  onOpenAlbum: (track: Track) => void;
  onTrackContext: (event: MouseEvent<HTMLElement>, track: Track, tracks: Track[], index: number) => void;
};

function ExpandedPlayer({
  player,
  tab,
  onTabChange,
  queueOpen,
  onToggleQueue,
  onClose,
  onClearQueue,
  onPlayTrack,
  onOpenSignIn,
  onAddToPlaylist,
  playlists,
  canAddToPlaylist,
  onCreatePlaylist,
  favoriteIds,
  onToggleFavorite,
  onOpenArtist,
  onOpenAlbum,
  onTrackContext,
}: ExpandedPlayerProps) {
  const track = player.currentTrack;
  const fromLabel = track?.album_title ? `Playing from ${track.album_title}` : "Playing from your queue";
  const art = track?.cover_url
    ? <img src={track.cover_url} alt="" />
    : <span className="material-symbols-outlined" aria-hidden="true">graphic_eq</span>;

  return (
    <div className="expanded-player">
      <section className="expanded-desktop" aria-label="Now playing">
        <main className={`expanded-stage${queueOpen ? " has-queue" : ""}`}>
          <header className="expanded-stage-header">
            <div className="expanded-context">
              <span>{track ? "Now playing from" : "Your player"}</span>
              <strong>{track?.album_title || "Queue"}</strong>
            </div>
            <div className="expanded-header-actions">
              <button className="button button-outline" onClick={onClose} aria-label="Collapse player">
                <span className="material-symbols-outlined" aria-hidden="true">keyboard_arrow_down</span>
                Collapse
              </button>
              <button className={`button ${queueOpen ? "button-primary" : "button-outline"}`} onClick={onToggleQueue} aria-expanded={queueOpen}>
                <span className="material-symbols-outlined" aria-hidden="true">queue_music</span>
                Queue <span className="queue-count">{player.queue.length}</span>
              </button>
            </div>
          </header>

          {track ? (
            <div className="expanded-track-layout">
              <div className="expanded-art">{art}</div>
              <div className="expanded-track-details">
                <span className="now-playing-badge"><span className="material-symbols-outlined" aria-hidden="true">graphic_eq</span>Now playing</span>
                <div className="expanded-track-copy">
                  <h1>{track.title}</h1>
                  <p className="expanded-artist">{track.artist_name}</p>
                  <p className="expanded-album">{[track.album_title, formatTime(track.duration_sec)].filter(Boolean).join(" · ")}</p>
                </div>
                <CurrentTrackPlaylistAction
                  track={track}
                  playlists={playlists}
                  canAdd={canAddToPlaylist}
                  onAdd={onAddToPlaylist}
                  onOpenSignIn={onOpenSignIn}
                  onCreatePlaylist={onCreatePlaylist}
                />
                <div className="expanded-device-card">
                  <div className="expanded-device-copy">
                    <span className="material-symbols-outlined" aria-hidden="true">speaker_group</span>
                    <div><strong>Playing on this device</strong><span>Audio output</span></div>
                  </div>
                  <label className="expanded-volume">
                    <span>{Math.round(player.volume * 100)}%</span>
                    <input type="range" min={0} max={1} step={0.01} value={player.volume} onChange={(event) => player.setVolume(Number(event.target.value))} aria-label="Volume" />
                  </label>
                </div>
              </div>
            </div>
          ) : (
            <div className="expanded-empty">
              <span className="material-symbols-outlined" aria-hidden="true">music_note</span>
              <h1>Nothing playing yet</h1>
              <p>Choose a track from Discover or Search to start listening.</p>
              <button className="button button-primary" onClick={onClose}>Back to music</button>
            </div>
          )}
        </main>

        <aside className="expanded-queue-panel now-playing-sidebar" aria-label="Now playing details and queue">
          {track ? (
            <section className="now-playing-sidebar-content">
              <p className="eyebrow">NOW PLAYING</p>
              <div className="sidebar-current-track">
                {track.cover_url
                  ? <img src={track.cover_url} alt="" />
                  : <span className="material-symbols-outlined" aria-hidden="true">graphic_eq</span>}
                <div><strong>{track.title}</strong><button onClick={() => onOpenArtist(track)}>{track.artist_name}</button></div>
                <button
                  className={`icon-button favorite-button${favoriteIds.has(track.id) ? " is-favorite" : ""}`}
                  onClick={() => onToggleFavorite(track)}
                  aria-label={favoriteIds.has(track.id) ? "Remove from favorites" : "Add to favorites"}
                  aria-pressed={favoriteIds.has(track.id)}
                >
                  <span className="material-symbols-outlined" aria-hidden="true">{favoriteIds.has(track.id) ? "favorite" : "favorite_border"}</span>
                </button>
              </div>
              <TrackMetadata track={track} onOpenArtist={onOpenArtist} onOpenAlbum={onOpenAlbum} />
              <CurrentTrackPlaylistAction
                track={track}
                playlists={playlists}
                canAdd={canAddToPlaylist}
                onAdd={onAddToPlaylist}
                onOpenSignIn={onOpenSignIn}
                onCreatePlaylist={onCreatePlaylist}
              />
            </section>
          ) : (
            <div className="now-playing-sidebar-empty"><span className="material-symbols-outlined">music_note</span><p>Nothing playing yet.</p></div>
          )}
          {queueOpen && (
            <ExpandedQueue
              player={player}
              onClearQueue={onClearQueue}
              onPlayTrack={onPlayTrack}
              showCurrent={false}
              heading="Next in queue"
              onTrackContext={onTrackContext}
            />
          )}
        </aside>
      </section>

      <section className="expanded-mobile" aria-label="Now playing">
        <header className="expanded-mobile-header">
          <button type="button" className="mobile-player-icon" onClick={onClose} aria-label="Collapse player">
            <span className="material-symbols-outlined" aria-hidden="true">keyboard_arrow_down</span>
          </button>
          <div className="expanded-mobile-context">
            <span>{fromLabel}</span>
            <strong>{track?.album_title || (track ? "Now playing" : "Muphic")}</strong>
          </div>
          <button type="button" className="mobile-player-icon" onClick={() => onTabChange("queue")} aria-label="Open queue">
            <span className="material-symbols-outlined" aria-hidden="true">queue_music</span>
          </button>
        </header>

        <div className="player-tabs" role="tablist" aria-label="Player view">
          <button type="button" role="tab" aria-selected={tab === "playing"} aria-controls="expanded-panel-playing" className={tab === "playing" ? "selected" : ""} onClick={() => onTabChange("playing")}>Now Playing</button>
          <button type="button" role="tab" aria-selected={tab === "queue"} aria-controls="expanded-panel-queue" className={tab === "queue" ? "selected" : ""} onClick={() => onTabChange("queue")}>Queue</button>
        </div>

        <main id="expanded-panel-playing" role="tabpanel" hidden={tab !== "playing"} className="expanded-mobile-playing">
          {track ? (
            <>
              <div className="expanded-mobile-art">{art}</div>
              <div className="expanded-mobile-controls">
                <div className="expanded-mobile-title">
                  <div className="expanded-mobile-track-copy">
                    <h1>{track.title}</h1>
                    <p>{track.artist_name}</p>
                  </div>
                  <CurrentTrackPlaylistAction
                    track={track}
                    playlists={playlists}
                    canAdd={canAddToPlaylist}
                    onAdd={onAddToPlaylist}
                    onOpenSignIn={onOpenSignIn}
                    onCreatePlaylist={onCreatePlaylist}
                    compact
                  />
                </div>
                <div className="expanded-scrubber">
                  <input type="range" min={0} max={player.duration || 0} step={0.1} value={Math.min(player.currentTime, player.duration || 0)} onChange={(event) => player.seek(Number(event.target.value))} aria-label="Track position" disabled={!player.currentTrack} />
                  <div><span>{formatTime(player.currentTime)}</span><span>{formatTime(player.duration)}</span></div>
                </div>
                <div className="expanded-mobile-transport">
                  <button className={player.shuffle ? "control-active" : ""} onClick={player.toggleShuffle} aria-label="Toggle shuffle"><span className="material-symbols-outlined" aria-hidden="true">shuffle</span></button>
                  <button onClick={player.previous} disabled={!track} aria-label="Previous track"><span className="material-symbols-outlined" aria-hidden="true">skip_previous</span></button>
                  <button className="expanded-play-toggle" onClick={player.togglePlayPause} disabled={!track} aria-label={player.isPlaying ? "Pause" : "Play"}><span className="material-symbols-outlined" aria-hidden="true">{player.isPlaying ? "pause" : "play_arrow"}</span></button>
                  <button onClick={player.next} disabled={!track} aria-label="Next track"><span className="material-symbols-outlined" aria-hidden="true">skip_next</span></button>
                  <button className={player.repeat !== "off" ? "control-active" : ""} onClick={player.cycleRepeat} aria-label={`Repeat ${player.repeat}`}><span className="material-symbols-outlined" aria-hidden="true">{player.repeat === "one" ? "repeat_one" : "repeat"}</span></button>
                </div>
                <div className="expanded-mobile-device">
                  <div><span className="material-symbols-outlined" aria-hidden="true">speaker_group</span><span>Playing on this device</span></div>
                  <label><span className="material-symbols-outlined" aria-hidden="true">volume_up</span><input type="range" min={0} max={1} step={0.01} value={player.volume} onChange={(event) => player.setVolume(Number(event.target.value))} aria-label="Volume" /></label>
                </div>
                <TrackMetadata track={track} onOpenArtist={onOpenArtist} onOpenAlbum={onOpenAlbum} compact />
              </div>
            </>
          ) : (
            <div className="expanded-empty">
              <span className="material-symbols-outlined" aria-hidden="true">music_note</span>
              <h1>Nothing playing yet</h1>
              <p>Choose a track from Discover or Search.</p>
            </div>
          )}
        </main>

        <section id="expanded-panel-queue" role="tabpanel" hidden={tab !== "queue"} className="expanded-mobile-queue">
          <ExpandedQueue
            player={player}
            onClearQueue={onClearQueue}
            onPlayTrack={onPlayTrack}
            compact
            onTrackContext={onTrackContext}
          />
        </section>
      </section>
    </div>
  );
}

function CurrentTrackPlaylistAction({
  track,
  playlists,
  canAdd,
  onAdd,
  onOpenSignIn,
  onCreatePlaylist,
  compact = false,
}: {
  track: Track;
  playlists: Playlist[];
  canAdd: boolean;
  onAdd: (playlistId: string, trackId: string) => void;
  onOpenSignIn: () => void;
  onCreatePlaylist: () => void;
  compact?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  if (!canAdd) {
    return <button className={`expanded-action${compact ? " compact" : ""}`} onClick={onOpenSignIn}>
      <span className="material-symbols-outlined" aria-hidden="true">playlist_add</span>{compact ? "Save" : "Sign in to save"}
    </button>;
  }
  if (playlists.length === 0) {
    return <button className={`expanded-action${compact ? " compact" : ""}`} onClick={onCreatePlaylist}>
      <span className="material-symbols-outlined" aria-hidden="true">playlist_add</span>{compact ? "Add" : "Create a playlist"}
    </button>;
  }
  return adding ? (
    <select
      className="expanded-playlist-select"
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
  ) : (
    <button className={`expanded-action${compact ? " compact" : ""}`} onClick={() => setAdding(true)}>
      <span className="material-symbols-outlined" aria-hidden="true">playlist_add</span>{compact ? "Add" : "Add to playlist"}
    </button>
  );
}

function TrackMetadata({
  track,
  onOpenArtist,
  onOpenAlbum,
  compact = false,
}: {
  track: Track;
  onOpenArtist: (track: Track) => void;
  onOpenAlbum: (track: Track) => void;
  compact?: boolean;
}) {
  const credits = track.credits ?? [];
  return (
    <div className={`track-metadata${compact ? " compact" : ""}`}>
      <section>
        <h3>Description</h3>
        <p>{track.description?.trim() || "No track description is available."}</p>
      </section>
      <section>
        <h3>About the artist</h3>
        {track.artist_bio?.trim()
          ? <p>{track.artist_bio}</p>
          : <p className="metadata-empty">Artist biography has not been added.</p>}
      </section>
      <section>
        <h3>Credits</h3>
        {credits.length ? (
          <ul>
            {credits.map((credit, index) => <li key={`${credit.role}-${credit.name}-${index}`}><span>{credit.role}</span><strong>{credit.name}</strong></li>)}
          </ul>
        ) : (
          <ul>
            <li><span>Artist</span><button onClick={() => onOpenArtist(track)}>{track.artist_name}</button></li>
            {track.album_title && <li><span>Album</span><button onClick={() => onOpenAlbum(track)}>{track.album_title}</button></li>}
          </ul>
        )}
      </section>
    </div>
  );
}

function ExpandedQueue({
  player,
  onClearQueue,
  onPlayTrack,
  compact = false,
  showCurrent = true,
  heading = "Queue",
  onTrackContext,
}: {
  player: PlayerContextValue;
  onClearQueue: () => void;
  onPlayTrack: (index: number) => void;
  compact?: boolean;
  showCurrent?: boolean;
  heading?: string;
  onTrackContext?: (event: MouseEvent<HTMLElement>, track: Track, tracks: Track[], index: number) => void;
}) {
  const firstUpcomingIndex = player.currentIndex < 0 ? 0 : player.currentIndex + 1;
  const upcoming = player.queue.slice(firstUpcomingIndex);

  return (
    <div className={`expanded-queue${compact ? " compact" : ""}`}>
      {!compact && (
        <div className="expanded-queue-heading">
          <h2>{heading}</h2>
          <button className="text-button" onClick={onClearQueue} disabled={upcoming.length === 0}>Clear queue</button>
        </div>
      )}
      {showCurrent && player.currentTrack && (
        <section className="expanded-queue-current">
          <h3>Now playing</h3>
          <div
            className="expanded-queue-current-card"
            onContextMenu={(event) => onTrackContext?.(event, player.currentTrack!, player.queue, player.currentIndex)}
          >
            {player.currentTrack.cover_url
              ? <img src={player.currentTrack.cover_url} alt="" />
              : <span className="material-symbols-outlined" aria-hidden="true">graphic_eq</span>}
            <div><strong>{player.currentTrack.title}</strong><span>{player.currentTrack.artist_name}</span></div>
          </div>
        </section>
      )}
      <section className="expanded-queue-upcoming">
        <div className="expanded-queue-subheading">
          <h3>{player.currentTrack ? "Next up" : "In your queue"}</h3>
          {compact && <button className="text-button" onClick={onClearQueue} disabled={upcoming.length === 0}>Clear</button>}
        </div>
        {upcoming.length ? upcoming.map((track, offset) => {
          const index = firstUpcomingIndex + offset;
          return (
            <div
              className="expanded-queue-row"
              key={`${track.id}-${index}`}
              onContextMenu={(event) => onTrackContext?.(event, track, player.queue, index)}
            >
              <button className="expanded-queue-select" onClick={() => onPlayTrack(index)} aria-label={`Play ${track.title}`}>
                {track.cover_url
                  ? <img src={track.cover_url} alt="" />
                  : <span className="queue-cover-placeholder material-symbols-outlined" aria-hidden="true">graphic_eq</span>}
                <span className="expanded-queue-track-copy"><strong>{track.title}</strong><span>{track.artist_name}</span></span>
              </button>
              <span className="expanded-queue-duration">{formatTime(track.duration_sec)}</span>
              <div className="expanded-queue-actions">
                <button className="queue-action-button" onClick={() => player.reorderQueue(index, index - 1)} disabled={index === firstUpcomingIndex} aria-label={`Move ${track.title} up`}>
                  <span className="material-symbols-outlined" aria-hidden="true">keyboard_arrow_up</span>
                </button>
                <button className="queue-action-button" onClick={() => player.reorderQueue(index, index + 1)} disabled={index === player.queue.length - 1} aria-label={`Move ${track.title} down`}>
                  <span className="material-symbols-outlined" aria-hidden="true">keyboard_arrow_down</span>
                </button>
                <button className="queue-action-button danger-action" onClick={() => player.removeFromQueue(index)} aria-label={`Remove ${track.title} from queue`}>
                  <span className="material-symbols-outlined" aria-hidden="true">close</span>
                </button>
              </div>
            </div>
          );
        }) : <p className="expanded-queue-empty">{player.currentTrack ? "Nothing else is queued." : "Your queue is empty."}</p>}
      </section>
    </div>
  );
}

function TrackList({
  tracks, loading, error, currentId, onRetry, onPlay, playlists, onAdd, favoriteIds, onToggleFavorite, onTrackContext,
}: {
  tracks: Track[];
  loading: boolean;
  error: string | null;
  currentId?: string;
  onRetry: () => void;
  onPlay: (tracks: Track[], index: number) => void;
  playlists: Playlist[];
  onAdd?: (playlistId: string, trackId: string) => void;
  favoriteIds: ReadonlySet<string>;
  onToggleFavorite: (track: Track) => void;
  onTrackContext?: (event: MouseEvent<HTMLElement>, track: Track, tracks: Track[], index: number) => void;
}) {
  if (loading) return <p className="state-message">Loading tracks… The server may take a moment to wake up.</p>;
  if (error) return <div className="empty-panel compact-empty"><p className="state-error">{error}</p><button className="button button-outline" onClick={onRetry}>Try again</button></div>;
  if (tracks.length === 0) return <p className="state-message">No tracks found.</p>;
  return <div className="track-list">{tracks.map((track, index) => (
    <TrackRow key={track.id} track={track} tracks={tracks} index={index} active={currentId === track.id} onPlay={onPlay} playlists={playlists} onAdd={onAdd} isFavorite={favoriteIds.has(track.id)} onToggleFavorite={onToggleFavorite} onContextMenu={onTrackContext} />
  ))}</div>;
}

function ResultChips<T extends { id: string }>({
  title,
  items,
  getLabel,
  onSelect,
}: {
  title: string;
  items: T[];
  getLabel: (item: T) => string;
  onSelect: (item: T) => void;
}) {
  return (
    <div className="result-group">
      <h2>{title}</h2>
      <div className="result-chips">
        {items.map((item) => (
          <button className="result-chip" key={item.id} onClick={() => onSelect(item)}>{getLabel(item)}</button>
        ))}
      </div>
    </div>
  );
}

function TrackContextMenu({
  context,
  playlists,
  canAddToPlaylist,
  isFavorite,
  onClose,
  onPlay,
  onPlayNext,
  onEnqueue,
  onToggleFavorite,
  onAddToPlaylist,
  onOpenArtist,
  onOpenAlbum,
  onSignIn,
  onCreatePlaylist,
}: {
  context: TrackContext;
  playlists: Playlist[];
  canAddToPlaylist: boolean;
  isFavorite: boolean;
  onClose: () => void;
  onPlay: () => void;
  onPlayNext: () => void;
  onEnqueue: () => void;
  onToggleFavorite: () => void;
  onAddToPlaylist: (playlistId: string) => void;
  onOpenArtist: () => void;
  onOpenAlbum: () => void;
  onSignIn: () => void;
  onCreatePlaylist: () => void;
}) {
  const [showPlaylists, setShowPlaylists] = useState(false);
  const track = context.track;
  const contextX = Number.isFinite(context.x) ? context.x : 8;
  const contextY = Number.isFinite(context.y) ? context.y : 8;
  const estimatedHeight = Math.min(window.innerHeight * 0.8, showPlaylists ? 500 : 370);
  const menuStyle = {
    left: Math.max(8, Math.min(contextX, window.innerWidth - 260)),
    top: Math.max(8, Math.min(contextY, window.innerHeight - estimatedHeight - 8)),
  };
  const item = (icon: string, label: string, onClick: () => void, disabled = false) => (
    <button className="track-context-item" role="menuitem" type="button" onClick={onClick} disabled={disabled}>
      <span className="material-symbols-outlined" aria-hidden="true">{icon}</span>{label}
    </button>
  );

  return (
    <div
      className="track-context-menu"
      role="menu"
      aria-label={`Actions for ${track.title}`}
      style={menuStyle}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="track-context-heading"><strong>{track.title}</strong><span>{track.artist_name}</span></div>
      {item("play_arrow", "Play now", onPlay)}
      {item("playlist_play", "Play next", onPlayNext)}
      {item("queue_music", "Add to queue", onEnqueue)}
      {item(isFavorite ? "favorite" : "favorite_border", isFavorite ? "Remove from liked songs" : "Add to liked songs", onToggleFavorite)}
      {playlists.length > 0 && canAddToPlaylist && (
        <button
          className="track-context-item"
          role="menuitem"
          type="button"
          aria-haspopup="true"
          aria-expanded={showPlaylists}
          onClick={() => setShowPlaylists((open) => !open)}
        >
          <span className="material-symbols-outlined" aria-hidden="true">playlist_add</span>Add to playlist
          <span className="material-symbols-outlined context-chevron" aria-hidden="true">{showPlaylists ? "expand_less" : "chevron_right"}</span>
        </button>
      )}
      {!canAddToPlaylist && item("login", "Sign in to save to playlist", onSignIn)}
      {canAddToPlaylist && playlists.length === 0 && item("playlist_add", "Create a playlist", onCreatePlaylist)}
      {showPlaylists && playlists.length > 0 && (
        <div className="track-context-playlists" role="group" aria-label="Choose playlist">
          {playlists.map((playlist) => (
            <button
              className="track-context-item"
              role="menuitem"
              type="button"
              key={playlist.id}
              onClick={() => onAddToPlaylist(playlist.id)}
            >
              <span className="material-symbols-outlined" aria-hidden="true">queue_music</span>{playlist.name}
            </button>
          ))}
        </div>
      )}
      <div className="track-context-divider" />
      {item("person", "Go to artist", onOpenArtist)}
      {item("album", "Go to album", onOpenAlbum, !track.album_title)}
      <button className="track-context-close" type="button" onClick={onClose}>Close</button>
    </div>
  );
}
