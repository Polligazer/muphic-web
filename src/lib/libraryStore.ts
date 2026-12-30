import type { Track } from "./api";

export interface RecentlyPlayedEntry {
  track: Track;
  playedAt: number;
}

export interface LibraryData {
  favorites: Track[];
  recentlyPlayed: RecentlyPlayedEntry[];
}

export const TRACK_PLAYED_EVENT = "muphic:track-played";

const STORAGE_KEY = "muphic.library.v1";
const RECENTLY_PLAYED_LIMIT = 50;

function isTrack(value: unknown): value is Track {
  if (typeof value !== "object" || value === null) return false;
  const track = value as Record<string, unknown>;
  return typeof track.id === "string" &&
    typeof track.title === "string" &&
    typeof track.duration_sec === "number" &&
    typeof track.artist_name === "string" &&
    (typeof track.album_title === "string" || track.album_title === null) &&
    typeof track.play_count === "number" &&
    (typeof track.audio_url === "string" || track.audio_url === null) &&
    (typeof track.cover_url === "string" || track.cover_url === null);
}

function isLibraryData(value: unknown): value is LibraryData {
  if (typeof value !== "object" || value === null) return false;
  const data = value as Record<string, unknown>;
  return Array.isArray(data.favorites) &&
    data.favorites.every(isTrack) &&
    Array.isArray(data.recentlyPlayed) &&
    data.recentlyPlayed.every((entry: unknown) =>
      typeof entry === "object" &&
      entry !== null &&
      "track" in entry &&
      isTrack(entry.track) &&
      "playedAt" in entry &&
      typeof entry.playedAt === "number" &&
      Number.isFinite(entry.playedAt),
    );
}

export function readLibraryData(): LibraryData {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) return { favorites: [], recentlyPlayed: [] };

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("Saved library data could not be read. Clear this site's saved data and try again.");
  }
  if (!isLibraryData(value)) {
    throw new Error("Saved library data has an unexpected format. Clear this site's saved data and try again.");
  }
  return value;
}

function writeLibraryData(data: LibraryData): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

export function saveFavorites(favorites: Track[]): void {
  writeLibraryData({ ...readLibraryData(), favorites });
}

export function recordRecentlyPlayed(track: Track): RecentlyPlayedEntry[] {
  const data = readLibraryData();
  const recentlyPlayed = [
    { track, playedAt: Date.now() },
    ...data.recentlyPlayed.filter((entry) => entry.track.id !== track.id),
  ].slice(0, RECENTLY_PLAYED_LIMIT);
  writeLibraryData({ ...data, recentlyPlayed });
  return recentlyPlayed;
}

export function announceTrackPlayed(track: Track): void {
  window.dispatchEvent(new CustomEvent<Track>(TRACK_PLAYED_EVENT, { detail: track }));
}
