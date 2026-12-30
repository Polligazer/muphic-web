import type { Track } from "./api";

export interface QueueSnapshot {
  queue: Track[];
  currentIndex: number;
}

const STORAGE_KEY = "muphic.queue.v1";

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

function isQueueSnapshot(value: unknown): value is QueueSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const snapshot = value as Record<string, unknown>;
  return Array.isArray(snapshot.queue) &&
    snapshot.queue.every(isTrack) &&
    typeof snapshot.currentIndex === "number" &&
    Number.isInteger(snapshot.currentIndex) &&
    snapshot.currentIndex >= -1 &&
    snapshot.currentIndex < snapshot.queue.length;
}

export function readQueueSnapshot(): QueueSnapshot | null {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("Saved queue could not be read. Clear this site's saved data and try again.");
  }
  if (!isQueueSnapshot(value)) {
    throw new Error("Saved queue has an unexpected format. Clear this site's saved data and try again.");
  }
  return value;
}

export function writeQueueSnapshot(snapshot: QueueSnapshot): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
}
