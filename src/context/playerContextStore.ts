import { createContext } from "react";
import type { Track } from "../lib/api";

export type RepeatMode = "off" | "all" | "one";

export interface PlayerContextValue {
  queue: Track[];
  currentIndex: number;
  currentTrack: Track | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  shuffle: boolean;
  repeat: RepeatMode;
  error: string | null;
  playQueue: (tracks: Track[], index?: number) => void;
  enqueueTrack: (track: Track) => void;
  playNext: (track: Track) => void;
  togglePlayPause: () => void;
  next: () => void;
  previous: () => void;
  seek: (time: number) => void;
  setVolume: (volume: number) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  reorderQueue: (from: number, to: number) => void;
  removeFromQueue: (index: number) => void;
  clearUpcoming: () => void;
}

export const PlayerContext = createContext<PlayerContextValue | null>(null);
