import { useEffect, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, api, type Artist, type Track } from "../lib/api";
import "./UploadPage.css";

type UploadStep = "idle" | "presigning" | "audio" | "cover" | "saving";

const AUDIO_TYPES: Record<string, string> = {
  mp4: "audio/mp4",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  flac: "audio/flac",
  ogg: "audio/ogg",
  wav: "audio/wav",
};
const COVER_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function fileContentType(file: File, types: Record<string, string>): string | null {
  const fromExtension = types[file.name.split(".").pop()?.toLowerCase() ?? ""];
  const contentType = Object.values(types).includes(file.type) ? file.type : fromExtension;
  return Object.values(types).includes(contentType) ? contentType : null;
}

function slug(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function formatStep(step: UploadStep): string {
  switch (step) {
    case "presigning": return "Preparing secure uploads…";
    case "audio": return "Uploading audio to R2…";
    case "cover": return "Uploading cover art to R2…";
    case "saving": return "Saving track details…";
    default: return "";
  }
}

export default function UploadPage({
  isAdmin,
  signedIn,
  onPlay,
}: {
  isAdmin: boolean;
  signedIn: boolean;
  onPlay: (track: Track) => void;
}) {
  const [title, setTitle] = useState("");
  const [albumTitle, setAlbumTitle] = useState("");
  const [releaseDate, setReleaseDate] = useState("");
  const [duration, setDuration] = useState("");
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioPreview, setAudioPreview] = useState("");
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState("");
  const [artistText, setArtistText] = useState("");
  const [artists, setArtists] = useState<string[]>([]);
  const [artistSuggestions, setArtistSuggestions] = useState<{ query: string; items: Artist[] } | null>(null);
  const [step, setStep] = useState<UploadStep>("idle");
  const [error, setError] = useState<string | null>(null);
  const [createdTrack, setCreatedTrack] = useState<Track | null>(null);
  const uploading = step !== "idle";
  const durationValue = Number(duration);
  const valid = Boolean(
    isAdmin && title.trim() && artists.length && audioFile && coverFile &&
    Number.isInteger(durationValue) && durationValue > 0 && !uploading,
  );

  const artistQuery = artistText.trim();
  const suggestions = artistSuggestions?.query === artistQuery ? artistSuggestions.items : [];
  useEffect(() => {
    if (!isAdmin || !artistQuery) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void api.artists(artistQuery, { signal: controller.signal }).then((results) => {
        if (!controller.signal.aborted) {
          const selected = new Set(artists.map((name) => name.toLocaleLowerCase()));
          setArtistSuggestions({
            query: artistQuery,
            items: results.filter((artist) => !selected.has(artist.name.toLocaleLowerCase())),
          });
        }
      }).catch((requestError: unknown) => {
        if (!controller.signal.aborted) {
          setError(requestError instanceof Error ? requestError.message : "Could not search existing artists.");
        }
      });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [artistQuery, artists, isAdmin]);

  useEffect(() => () => {
    if (coverPreview) URL.revokeObjectURL(coverPreview);
  }, [coverPreview]);
  useEffect(() => {
    if (audioPreview) return () => URL.revokeObjectURL(audioPreview);
  }, [audioPreview]);

  function addArtist(value: string) {
    const name = value.trim();
    if (!name || artists.some((artist) => artist.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setArtistText("");
      return;
    }
    setArtists((current) => [...current, name]);
    setArtistText("");
    setArtistSuggestions(null);
  }

  function onArtistKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      const match = suggestions.find((artist) => artist.name.toLocaleLowerCase() === artistText.trim().toLocaleLowerCase());
      addArtist(match?.name ?? artistText);
    } else if (event.key === "Backspace" && !artistText && artists.length) {
      setArtists((current) => current.slice(0, -1));
    }
  }

  function onAudioChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    setError(null);
    setCreatedTrack(null);
    if (!file) {
      setAudioFile(null);
      setAudioPreview("");
      setDuration("");
      return;
    }
    if (!fileContentType(file, AUDIO_TYPES)) {
      setAudioFile(null);
      setAudioPreview("");
      setDuration("");
      setError("Choose an MP4, MP3, FLAC, OGG, or WAV audio file.");
      event.target.value = "";
      return;
    }
    setAudioFile(file);
    setAudioPreview(URL.createObjectURL(file));
    setDuration("");
  }

  function onCoverChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    setError(null);
    setCreatedTrack(null);
    if (coverPreview) URL.revokeObjectURL(coverPreview);
    if (!file) {
      setCoverFile(null);
      setCoverPreview("");
      return;
    }
    if (!fileContentType(file, COVER_TYPES)) {
      setCoverFile(null);
      setCoverPreview("");
      setError("Choose a JPG, PNG, or WebP image.");
      event.target.value = "";
      return;
    }
    setCoverFile(file);
    setCoverPreview(URL.createObjectURL(file));
  }

  async function putFile(uploadUrl: string, file: File, contentType: string) {
    const response = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: file,
    });
    if (!response.ok) throw new Error(`File upload failed (${response.status}).`);
  }

  async function uploadTrack(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || !audioFile || !coverFile) return;
    setError(null);
    setCreatedTrack(null);
    try {
      setStep("presigning");
      const artistSlug = slug(artists[0]);
      const titleSlug = slug(title);
      const [audio, cover] = await Promise.all([
        api.presignUpload({
          kind: "audio",
          filename: audioFile.name,
          contentType: fileContentType(audioFile, AUDIO_TYPES)!,
          artistSlug,
          titleSlug,
        }),
        api.presignUpload({
          kind: "cover",
          filename: coverFile.name,
          contentType: fileContentType(coverFile, COVER_TYPES)!,
          artistSlug,
          titleSlug,
        }),
      ]);
      setStep("audio");
      await putFile(audio.uploadUrl, audioFile, fileContentType(audioFile, AUDIO_TYPES)!);
      setStep("cover");
      await putFile(cover.uploadUrl, coverFile, fileContentType(coverFile, COVER_TYPES)!);
      setStep("saving");
      const result = await api.createTrack({
        title: title.trim(),
        artists,
        duration_sec: Math.round(durationValue),
        audio_key: audio.objectKey,
        cover_key: cover.objectKey,
        ...(albumTitle.trim() ? { album_title: albumTitle.trim() } : {}),
        ...(releaseDate ? { release_date: releaseDate } : {}),
      });
      setCreatedTrack(result.track);
    } catch (uploadError) {
      const message = uploadError instanceof ApiError && uploadError.status === 403
        ? "Your account does not have permission to upload music."
        : uploadError instanceof Error ? uploadError.message : "The track could not be uploaded.";
      setError(message);
    } finally {
      setStep("idle");
    }
  }

  if (!isAdmin) {
    return (
      <section className="page-content upload-denied">
        <div className="upload-access-card">
          <span className="material-symbols-outlined" aria-hidden="true">lock</span>
          <p className="eyebrow">ADMIN ACCESS</p>
          <h1 className="page-title">{signedIn ? "403 · Access denied" : "Sign in required"}</h1>
          <p>{signedIn
            ? "This account is not authorized to upload music."
            : "Sign in with an authorized Muphic owner account to upload music."}</p>
        </div>
      </section>
    );
  }

  return (
    <section className="page-content upload-page">
      <header className="upload-heading">
        <div>
          <p className="eyebrow">CATALOG MANAGEMENT</p>
          <h1 className="page-title">Upload a track</h1>
          <p className="welcome-note">Add audio, cover art, and artist credits to Muphic.</p>
        </div>
        <span className="upload-owner-badge"><span className="material-symbols-outlined">verified_user</span>Owner upload</span>
      </header>

      <form className="upload-layout" onSubmit={(event) => void uploadTrack(event)}>
        <div className="upload-form-column">
          <section className="upload-card">
            <div className="upload-card-heading"><span className="upload-step-number">1</span><div><h2>Track details</h2><p>Required fields are marked with *</p></div></div>
            <label className="upload-field">
              <span>Track title <b>*</b></span>
              <input value={title} onChange={(event) => { setTitle(event.target.value); setCreatedTrack(null); }} maxLength={200} placeholder="Give this track a name" required />
              {!title.trim() && <small className="upload-field-hint">A title is required.</small>}
            </label>

            <div className="upload-field artist-field">
              <label htmlFor="artist-input">Artists <b>*</b></label>
              <div className="artist-editor">
                <div className="artist-chips">
                  {artists.map((artist, index) => (
                    <span className={`artist-chip${index === 0 ? " is-primary" : ""}`} key={`${artist.toLowerCase()}-${index}`}>
                      {index === 0 && <span className="artist-primary-label">Primary</span>}
                      {artist}
                      <button type="button" aria-label={`Remove ${artist}`} onClick={() => setArtists((current) => current.filter((_, artistIndex) => artistIndex !== index))}>×</button>
                      <span className="artist-reorder">
                        <button type="button" aria-label={`Move ${artist} up`} disabled={index === 0} onClick={() => setArtists((current) => {
                          const next = [...current]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next;
                        })}>↑</button>
                        <button type="button" aria-label={`Move ${artist} down`} disabled={index === artists.length - 1} onClick={() => setArtists((current) => {
                          const next = [...current]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; return next;
                        })}>↓</button>
                      </span>
                    </span>
                  ))}
                  <input
                    id="artist-input"
                    value={artistText}
                    onChange={(event) => setArtistText(event.target.value)}
                    onKeyDown={onArtistKeyDown}
                    placeholder={artists.length ? "Add another artist…" : "Search or add an artist"}
                    aria-label="Search or add artists"
                    autoComplete="off"
                  />
                </div>
                {suggestions.length > 0 && artistText.trim() && (
                  <ul className="artist-suggestions" role="listbox" aria-label="Existing artists">
                    {suggestions.slice(0, 6).map((artist) => (
                      <li key={artist.id}>
                        <button type="button" role="option" onClick={() => addArtist(artist.name)}>{artist.name}<span>Existing artist</span></button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {!artists.length && <small className="upload-field-hint">Add at least one artist. Press Enter to add a new name.</small>}
              <small className="upload-field-hint">The first artist is primary. Use the arrows to reorder credits.</small>
            </div>

            <div className="upload-two-fields">
              <label className="upload-field">
                <span>Album <small>Optional</small></span>
                <input value={albumTitle} onChange={(event) => {
                  setAlbumTitle(event.target.value);
                  if (!event.target.value.trim()) setReleaseDate("");
                }} maxLength={200} placeholder="Single or album name" />
              </label>
              <label className="upload-field">
                <span>Release date <small>Optional</small></span>
                <input type="date" value={releaseDate} onChange={(event) => setReleaseDate(event.target.value)} disabled={!albumTitle.trim()} />
              </label>
            </div>
          </section>

          <section className="upload-card">
            <div className="upload-card-heading"><span className="upload-step-number">2</span><div><h2>Audio</h2><p>MP4, MP3, FLAC, OGG, or WAV</p></div></div>
            <label className="upload-file-picker">
              <input type="file" accept="audio/mp4,audio/mpeg,audio/flac,audio/ogg,audio/wav,.m4a,.mp3,.flac,.ogg,.wav" onChange={onAudioChange} />
              <span className="material-symbols-outlined" aria-hidden="true">audio_file</span>
              <strong>{audioFile?.name ?? "Choose an audio file"}</strong>
              <small>{audioFile ? `${(audioFile.size / (1024 * 1024)).toFixed(1)} MB` : "Select a file to detect its duration"}</small>
            </label>
            {!audioFile && <small className="upload-field-hint">An audio file is required.</small>}
            {audioFile && (
              <audio
                src={audioPreview}
                preload="metadata"
                onLoadedMetadata={(event) => {
                  const seconds = event.currentTarget.duration;
                  if (Number.isFinite(seconds) && seconds > 0) setDuration(String(Math.max(1, Math.round(seconds))));
                }}
              />
            )}
            <label className="upload-field duration-field">
              <span>Duration in seconds <b>*</b></span>
              <input type="number" min="1" step="1" value={duration} onChange={(event) => setDuration(event.target.value)} placeholder="Auto-detected; editable" required />
              <small className="upload-field-hint">Detected from audio metadata when available. You can edit this value.</small>
            </label>
          </section>
        </div>

        <aside className="upload-side-column">
          <section className="upload-card cover-card">
            <div className="upload-card-heading"><span className="upload-step-number">3</span><div><h2>Track cover</h2><p>Square artwork · JPG, PNG, WebP</p></div></div>
            <label className="cover-picker">
              <input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" onChange={onCoverChange} />
              {coverPreview
                ? <img src={coverPreview} alt="Selected track cover preview" />
                : <span><span className="material-symbols-outlined" aria-hidden="true">add_photo_alternate</span><strong>Choose cover art</strong><small>Required · square image recommended</small></span>}
            </label>
            {coverFile && <p className="cover-file-name">{coverFile.name}</p>}
            {!coverFile && <small className="upload-field-hint">A track cover is required.</small>}
          </section>

          <section className="upload-submit-card">
            <p className="eyebrow">READY TO PUBLISH?</p>
            <p className="upload-summary">{title.trim() || "Untitled track"}{artists.length ? ` · ${artists.join(", ")}` : ""}</p>
            {error && <p className="upload-error" role="alert">{error}</p>}
            {uploading && <div className="upload-progress" role="status"><span className="upload-spinner" />{formatStep(step)}</div>}
            <button className="button button-primary upload-submit" type="submit" disabled={!valid}>
              <span className="material-symbols-outlined" aria-hidden="true">{error ? "refresh" : "cloud_upload"}</span>{error ? "Retry upload" : "Upload track"}
            </button>
            <small>Audio and artwork upload directly to private R2 upload URLs.</small>
          </section>
        </aside>
      </form>

      {createdTrack && (
        <section className="upload-success-card" role="status">
          {createdTrack.cover_url && <img src={createdTrack.cover_url} alt="" />}
          <div><p className="eyebrow">TRACK PUBLISHED</p><h2>{createdTrack.title}</h2><p>{createdTrack.artist_name}</p></div>
          <button className="button button-primary" type="button" onClick={() => onPlay(createdTrack)}>
            <span className="material-symbols-outlined" aria-hidden="true">play_arrow</span>Play now
          </button>
        </section>
      )}
    </section>
  );
}
