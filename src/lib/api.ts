import { auth } from "./firebase";

export interface Track {
  id: string;
  artist_id?: string;
  album_id?: string | null;
  title: string;
  description?: string | null;
  duration_sec: number;
  artist_name: string;
  artists?: Array<{ id: string; name: string }>;
  artist_bio?: string | null;
  album_title: string | null;
  album_release_date?: string | null;
  credits?: TrackCredit[];
  play_count: number;
  audio_url: string | null;
  cover_url: string | null;
}

export interface TrackCredit {
  role: string;
  name: string;
}

export interface User {
  id: string;
  firebase_uid?: string;
  email: string;
  display_name: string;
  avatar_url?: string | null;
}

export interface NeonProfile extends User {
  firebase_uid: string;
  is_admin?: boolean;
}

export interface Playlist {
  id: string;
  name: string;
  description?: string | null;
  tracks?: Track[];
}

export interface Artist {
  id: string;
  name: string;
  bio?: string | null;
  avatar_url?: string | null;
}

export interface Album {
  id: string;
  artist_id?: string;
  title: string;
  artist_name?: string;
  cover_url?: string | null;
}

export interface SearchResults {
  tracks: Track[];
  artists: Artist[];
  albums: Album[];
}

export interface ApiFetchOptions extends RequestInit {
  onSlow?: () => void;
  timeoutMs?: number;
  requireAuth?: boolean;
}

const API_URL = import.meta.env.VITE_API_URL?.replace(/\/+$/, "");

export class ApiError extends Error {
  status?: number;
  wakingUp: boolean;

  constructor(message: string, options: { status?: number; wakingUp?: boolean } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = options.status;
    this.wakingUp = options.wakingUp ?? false;
  }
}

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  if (!API_URL) {
    throw new ApiError("The API address is not configured. Set VITE_API_URL and rebuild the app.");
  }

  const { timeoutMs = 60_000, onSlow, requireAuth = false, headers, signal, ...init } = options;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  const slowTimer = window.setTimeout(() => {
    try {
      onSlow?.();
    } catch (error) {
      console.error("API slow-request callback failed:", error);
    }
  }, 3_000);
  const abortFromCaller = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", abortFromCaller, { once: true });

  const requestHeaders = new Headers(headers);
  if (typeof init.body === "string" && !requestHeaders.has("Content-Type")) {
    requestHeaders.set("Content-Type", "application/json");
  }

  try {
    if (requireAuth) {
      const token = await auth?.currentUser?.getIdToken();
      if (token) requestHeaders.set("Authorization", `Bearer ${token}`);
    }
    const response = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: requestHeaders,
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text();
      let payload: unknown = null;
      try {
        payload = body ? JSON.parse(body) : null;
      } catch {
        payload = null;
      }
      const responseMessage =
        typeof payload === "object" && payload !== null && "error" in payload &&
        typeof payload.error === "string"
          ? payload.error
          : typeof payload === "object" && payload !== null && "message" in payload &&
            typeof payload.message === "string"
            ? payload.message
          : `The request failed (${response.status}).`;
      const message = response.status === 401
        ? `Sign in is required for this action. ${responseMessage}`
        : responseMessage;
      const wakingUp = response.status >= 500;
      throw new ApiError(
        wakingUp ? `Waking up server... ${message}` : message,
        { status: response.status, wakingUp },
      );
    }
    if (response.status === 204) return undefined as T;
    const body = await response.text();
    if (!body) return undefined as T;
    try {
      return JSON.parse(body) as T;
    } catch {
      throw new ApiError("The server returned an invalid response.");
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted) {
      throw new ApiError("Waking up server... The request took too long. Please try again.", {
        wakingUp: true,
      });
    }
    throw new ApiError(
      error instanceof Error ? error.message : "Could not connect to the server.",
      { wakingUp: true },
    );
  } finally {
    window.clearTimeout(timeout);
    window.clearTimeout(slowTimer);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}

function jsonBody(value: unknown): string {
  return JSON.stringify(value);
}

const request = apiFetch;

export const api = {
  tracks: async (options?: Pick<ApiFetchOptions, "signal">) => {
    const result = await request<{ tracks?: Track[] } | Track[]>("/tracks", options);
    return Array.isArray(result) ? result : result.tracks ?? [];
  },
  artists: async (query = "", options?: Pick<ApiFetchOptions, "signal">) => {
    const suffix = query ? `?q=${encodeURIComponent(query)}` : "";
    const result = await request<{ artists?: Artist[] } | Artist[]>(`/artists${suffix}`, options);
    return Array.isArray(result) ? result : result.artists ?? [];
  },
  presignUpload: (input: {
    kind: "audio" | "cover";
    filename: string;
    contentType: string;
    artistSlug?: string;
    titleSlug?: string;
  }) =>
    request<{ uploadUrl: string; objectKey: string; publicUrl: string }>("/admin/uploads/presign", {
      requireAuth: true,
      method: "POST",
      body: jsonBody(input),
    }),
  createTrack: (input: {
    title: string;
    artists: string[];
    duration_sec: number;
    audio_key: string;
    cover_key: string;
    album_title?: string;
    release_date?: string;
  }) =>
    request<{ track: Track }>("/admin/tracks", {
      requireAuth: true,
      method: "POST",
      body: jsonBody(input),
    }),
  search: async (query: string, options?: Pick<ApiFetchOptions, "signal">) => {
    const result = await request<Partial<SearchResults>>(
      `/search?q=${encodeURIComponent(query)}`,
      options,
    );
    return {
      tracks: result.tracks ?? [],
      artists: result.artists ?? [],
      albums: result.albums ?? [],
    };
  },
  syncProfile: async (
    input: { firebase_uid: string; email: string; display_name: string; avatar_url: string | null },
    options?: Pick<ApiFetchOptions, "onSlow" | "signal">,
  ): Promise<NeonProfile> => {
    const result = await request<NeonProfile | { profile: NeonProfile } | { user: NeonProfile }>(
      "/auth/sync",
      {
        ...options,
        requireAuth: true,
        method: "POST",
        body: jsonBody(input),
      },
    );
    if ("profile" in result) return result.profile;
    if ("user" in result) return result.user;
    return result;
  },
  playlists: async (options?: Pick<ApiFetchOptions, "signal">) => {
    const result = await request<{ playlists?: Playlist[] } | Playlist[]>("/playlists", {
      ...options,
      requireAuth: true,
    });
    return Array.isArray(result) ? result : result.playlists ?? [];
  },
  playlistTracks: async (playlistId: string) => {
    const result = await request<{ tracks?: Track[] } | Track[]>(
      `/playlists/${encodeURIComponent(playlistId)}/tracks`,
      { requireAuth: true },
    );
    return Array.isArray(result) ? result : result.tracks ?? [];
  },
  createPlaylist: (input: { name: string; description: string }) =>
    request<{ playlist: Playlist }>("/playlists", {
      requireAuth: true,
      method: "POST",
      body: jsonBody(input),
    }),
  addToPlaylist: (playlistId: string, trackId: string): Promise<void> =>
    request<void>(`/playlists/${encodeURIComponent(playlistId)}/tracks`, {
      requireAuth: true,
      method: "POST",
      body: jsonBody({ track_id: trackId }),
    }),
  removeFromPlaylist: (playlistId: string, trackId: string): Promise<void> =>
    request<void>(
      `/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(trackId)}`,
      { requireAuth: true, method: "DELETE" },
    ),
  recordPlay: (trackId: string) =>
    request<{ track_id: string; play_count: number }>(
      `/tracks/${encodeURIComponent(trackId)}/play`,
      { requireAuth: true, method: "POST" },
    ),
};
