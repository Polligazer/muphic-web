import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, type Track } from "../lib/api";
import { announceTrackPlayed } from "../lib/libraryStore";
import { readQueueSnapshot, writeQueueSnapshot } from "../lib/queueStore";
import { PlayerContext, type PlayerContextValue, type RepeatMode } from "./playerContextStore";

function loadInitialQueue() {
  try {
    const snapshot = readQueueSnapshot();
    return {
      queue: snapshot?.queue ?? [],
      currentIndex: snapshot?.currentIndex ?? -1,
      skipAutoplay: snapshot !== null && snapshot.currentIndex >= 0,
      error: null,
    };
  } catch (restoreError) {
    return {
      queue: [],
      currentIndex: -1,
      skipAutoplay: false,
      error: restoreError instanceof Error ? restoreError.message : "Could not restore the saved queue.",
    };
  }
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [initialQueue] = useState(loadInitialQueue);
  const [queue, setQueue] = useState<Track[]>(initialQueue.queue);
  const [currentIndex, setCurrentIndex] = useState(initialQueue.currentIndex);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [queueStorageError, setQueueStorageError] = useState<string | null>(initialQueue.error);
  const [volume, setVolumeValue] = useState(0.8);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>("off");
  const [error, setError] = useState<string | null>(null);
  const skipRestoreAutoplayRef = useRef(initialQueue.skipAutoplay);
  const currentTrack = currentIndex >= 0 ? queue[currentIndex] ?? null : null;
  const currentTrackId = currentTrack?.id;
  const playerError = currentTrack && !currentTrack.audio_url
    ? "This track does not have a playable audio URL."
    : error ?? queueStorageError;

  const persistQueue = useCallback((nextQueue: Track[], nextIndex: number) => {
    try {
      writeQueueSnapshot({ queue: nextQueue, currentIndex: nextIndex });
      setQueueStorageError(null);
    } catch (saveError) {
      setQueueStorageError(
        saveError instanceof Error ? `Queue changes could not be saved: ${saveError.message}` : "Queue changes could not be saved.",
      );
    }
  }, []);

  const reportPlay = useCallback((trackId: string) => {
    void api.recordPlay(trackId).catch((playError: unknown) => {
      setError(
        playError instanceof Error
          ? `Playback started, but play history could not be saved: ${playError.message}`
          : "Playback started, but play history could not be saved.",
      );
    });
  }, [setError]);

  const playCurrent = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrackId) return;
    setError(null);
    void audio.play().then(() => {
      setIsPlaying(true);
      if (currentTrack) announceTrackPlayed(currentTrack);
      reportPlay(currentTrackId);
    }).catch((playError: unknown) => {
      setIsPlaying(false);
      setError(playError instanceof Error ? playError.message : "Unable to play this track.");
    });
  }, [currentTrack, currentTrackId, reportPlay]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    const skipAutoplay = skipRestoreAutoplayRef.current;
    skipRestoreAutoplayRef.current = false;
    if (!currentTrack.audio_url) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      return;
    }
    audio.src = currentTrack.audio_url;
    if (skipAutoplay) return;
    playCurrent();
  }, [currentTrackId, playCurrent, currentTrack]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onTimeUpdate = () => setCurrentTime(audio.currentTime);
    const onLoadStart = () => setCurrentTime(0);
    const onLoadedMetadata = () => setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onError = () => {
      setIsPlaying(false);
      setError("Audio could not be loaded. Check the stream URL and try again.");
    };
    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("loadstart", onLoadStart);
    audio.addEventListener("loadedmetadata", onLoadedMetadata);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("error", onError);
    return () => {
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("loadstart", onLoadStart);
      audio.removeEventListener("loadedmetadata", onLoadedMetadata);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("error", onError);
    };
  }, []);

  const next = useCallback(() => {
    if (queue.length < 1) return;
    if (shuffle && queue.length > 1) {
      const choices = queue.map((_, index) => index).filter((index) => index !== currentIndex);
      const nextIndex = choices[Math.floor(Math.random() * choices.length)];
      persistQueue(queue, nextIndex);
      setCurrentIndex(nextIndex);
      return;
    }
    const nextIndex = (currentIndex + 1) % queue.length;
    persistQueue(queue, nextIndex);
    setCurrentIndex(nextIndex);
  }, [currentIndex, persistQueue, queue, shuffle]);

  const previous = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    if (queue.length < 1) return;
    const previousIndex = (currentIndex - 1 + queue.length) % queue.length;
    persistQueue(queue, previousIndex);
    setCurrentIndex(previousIndex);
  }, [currentIndex, persistQueue, queue]);

  const onEnded = useCallback(() => {
    if (repeat === "one") {
      const audio = audioRef.current;
      if (audio) {
        audio.currentTime = 0;
        playCurrent();
      }
    } else if (currentIndex < queue.length - 1 || repeat === "all" || shuffle) {
      next();
    } else {
      setIsPlaying(false);
    }
  }, [currentIndex, next, playCurrent, queue.length, repeat, shuffle]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.addEventListener("ended", onEnded);
    return () => audio.removeEventListener("ended", onEnded);
  }, [onEnded]);

  const playQueue = useCallback((tracks: Track[], index = 0) => {
    if (tracks.length === 0) return;
    const nextIndex = Math.max(0, Math.min(index, tracks.length - 1));
    persistQueue(tracks, nextIndex);
    setQueue(tracks);
    setCurrentIndex(nextIndex);
  }, [persistQueue]);

  const enqueueTrack = useCallback((track: Track) => {
    const updatedQueue = [...queue, track];
    persistQueue(updatedQueue, currentIndex);
    setQueue(updatedQueue);
  }, [currentIndex, persistQueue, queue]);

  const playNext = useCallback((track: Track) => {
    const insertAt = currentIndex < 0 ? 0 : currentIndex + 1;
    const updatedQueue = [...queue];
    updatedQueue.splice(insertAt, 0, track);
    persistQueue(updatedQueue, currentIndex);
    setQueue(updatedQueue);
  }, [currentIndex, persistQueue, queue]);

  const togglePlayPause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    if (audio.paused) playCurrent();
    else audio.pause();
  }, [currentTrack, playCurrent]);

  const seek = useCallback((time: number) => {
    if (audioRef.current) audioRef.current.currentTime = time;
    setCurrentTime(time);
  }, []);

  const setVolume = useCallback((value: number) => {
    const clamped = Math.max(0, Math.min(1, value));
    setVolumeValue(clamped);
    if (audioRef.current) audioRef.current.volume = clamped;
  }, []);

  const reorderQueue = useCallback((from: number, to: number) => {
    if (from < 0 || from >= queue.length || to < 0 || to >= queue.length) return;
    const reordered = [...queue];
    const [moved] = reordered.splice(from, 1);
    reordered.splice(to, 0, moved);
    let nextIndex = currentIndex;
    if (currentIndex === from) nextIndex = to;
    else if (from < currentIndex && to >= currentIndex) nextIndex = currentIndex - 1;
    else if (from > currentIndex && to <= currentIndex) nextIndex = currentIndex + 1;
    persistQueue(reordered, nextIndex);
    setQueue(reordered);
    setCurrentIndex(nextIndex);
  }, [currentIndex, persistQueue, queue]);

  const removeFromQueue = useCallback((index: number) => {
    if (index < 0 || index >= queue.length) return;
    const remaining = queue.filter((_, itemIndex) => itemIndex !== index);
    let nextIndex = currentIndex;
    if (remaining.length === 0) nextIndex = -1;
    else if (index < currentIndex) nextIndex = currentIndex - 1;
    else if (index === currentIndex) nextIndex = Math.min(currentIndex, remaining.length - 1);
    persistQueue(remaining, nextIndex);
    setQueue(remaining);
    setCurrentIndex(nextIndex);
  }, [currentIndex, persistQueue, queue]);

  const clearUpcoming = useCallback(() => {
    const firstUpcomingIndex = currentIndex < 0 ? 0 : currentIndex + 1;
    if (firstUpcomingIndex >= queue.length) return;
    const remaining = queue.slice(0, firstUpcomingIndex);
    persistQueue(remaining, currentIndex);
    setQueue(remaining);
  }, [currentIndex, persistQueue, queue]);

  const value = useMemo<PlayerContextValue>(() => ({
    queue,
    currentIndex,
    currentTrack,
    isPlaying,
    currentTime,
    duration,
    volume,
    shuffle,
    repeat,
    error: playerError,
    playQueue,
    enqueueTrack,
    playNext,
    togglePlayPause,
    next,
    previous,
    seek,
    setVolume,
    toggleShuffle: () => setShuffle((enabled) => !enabled),
    cycleRepeat: () => setRepeat((mode) => mode === "off" ? "all" : mode === "all" ? "one" : "off"),
    reorderQueue,
    removeFromQueue,
    clearUpcoming,
  }), [
    queue, currentIndex, currentTrack, isPlaying, currentTime, duration, volume,
    shuffle, repeat, playerError, playQueue, enqueueTrack, playNext, togglePlayPause, next, previous, seek,
    setVolume, reorderQueue, removeFromQueue, clearUpcoming,
  ]);

  return (
    <PlayerContext.Provider value={value}>
      <audio ref={audioRef} preload="metadata" />
      {children}
    </PlayerContext.Provider>
  );
}
