"use client";
import { useEffect, useId, useRef, useState } from "react";
import Image from "next/image";
import {
  isValidPlayerProfile,
  prepareProfilePhoto,
  type PlayerProfileFields,
} from "../lib/player-profile";
import { ProfilePhotoFramer } from "./ProfilePhotoFramer";
import { Modal } from "./Modal";
import "./player-profile.css";

export function PlayerProfileEditor({
  player,
  onSave,
  onClose,
  onboarding = false,
}: {
  player: PlayerProfileFields & { id: string };
  onSave: (updates: PlayerProfileFields) => Promise<boolean>;
  onClose: () => void;
  onboarding?: boolean;
}) {
  const [name, setName] = useState(player.name);
  const [nickname, setNickname] = useState(player.nickname ?? "");
  const [framing, setFraming] = useState<File | null>(null);
  const [bio, setBio] = useState(player.bio ?? "");
  const [photo, setPhoto] = useState(player.photoDataUrl);
  const [error, setError] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const request = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  const mounted = useRef(true);
  const hint = useId();
  useEffect(() => {
    mounted.current = true;
    const pendingRequest = request;
    return () => {
      mounted.current = false;
      pendingRequest.current++;
      controller.current?.abort();
    };
  }, []);
  async function choose(file: File) {
    const version = ++request.current;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setProcessing(true);
    setError(null);
    try {
      await prepareProfilePhoto(file, abort.signal);
      if (mounted.current && version === request.current) setFraming(file);
    } catch (e) {
      if (mounted.current && version === request.current)
        setError(
          e instanceof Error ? e.message : "This photo could not be opened.",
        );
    } finally {
      if (mounted.current && version === request.current) {
        setProcessing(false);
        controller.current = null;
      }
    }
  }
  function removePhoto() {
    request.current++;
    controller.current?.abort();
    controller.current = null;
    setProcessing(false);
    setFraming(null);
    setPhoto(undefined);
    setError(null);
  }
  const updates: PlayerProfileFields = {
    name: name.trim(),
    ...(nickname.trim() ? { nickname: nickname.trim() } : {}),
    ...(bio.trim() ? { bio: bio.trim() } : {}),
    ...(photo ? { photoDataUrl: photo } : {}),
  };
  async function save() {
    if (
      savingRef.current ||
      processing ||
      framing ||
      !isValidPlayerProfile(updates)
    )
      return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const success = await onSave(updates);
      if (mounted.current) {
        if (success) {
          if (!onboarding) onClose();
        } else
          setError(
            "Your changes could not be saved. They are still here; please try again.",
          );
      }
    } catch (e) {
      if (mounted.current)
        setError(
          e instanceof Error
            ? e.message
            : "Your changes could not be saved. Please try again.",
        );
    } finally {
      savingRef.current = false;
      if (mounted.current) setSaving(false);
    }
  }
  if (framing)
    return (
      <Modal title="Edit player profile" onClose={() => setFraming(null)}>
        <ProfilePhotoFramer
          file={framing}
          onCancel={() => setFraming(null)}
          onApply={(result) => {
            setPhoto(result);
            setFraming(null);
          }}
        />
      </Modal>
    );
  const extras = (
    <>
      <div className="profile-photo-editor">
        {photo ? (
          <Image
            unoptimized
            className="profile-photo-preview"
            src={photo}
            alt="Selected profile photo"
            width={96}
            height={96}
          />
        ) : (
          <span
            className="profile-photo-placeholder"
            role="img"
            aria-label="No profile photo"
          >
            {name.trim().slice(0, 1).toUpperCase() || "?"}
          </span>
        )}
        <div>
          <label className="field">
            Profile photo
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              disabled={saving || !!framing}
              aria-describedby={hint}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void choose(file);
              }}
            />
          </label>
          <small id={hint}>
            JPEG, PNG or WebP · up to 8 MB. Resized for your player profile.
          </small>
          {(photo || processing) && (
            <button
              className="text-button"
              type="button"
              disabled={saving}
              onClick={removePhoto}
            >
              Remove photo
            </button>
          )}
        </div>
      </div>
      {photo && !framing && (
        <div>
          <button
            type="button"
            className="text-button"
            disabled={saving || processing}
            onClick={() => {
              const bytes = Uint8Array.from(
                atob(photo.slice(photo.indexOf(",") + 1)),
                (c) => c.charCodeAt(0),
              );
              setFraming(
                new File([bytes], "profile", {
                  type: photo.startsWith("data:image/png;")
                    ? "image/png"
                    : "image/jpeg",
                }),
              );
            }}
          >
            Adjust photo
          </button>
          <small className="muted profile-reframe-help">
            Adjust the saved crop with a crown preview. Choose the original
            photo again if you need a wider view.
          </small>
        </div>
      )}
      {processing && <p role="status">Preparing photo…</p>}
      <label className="field">
        About this player
        <textarea
          rows={3}
          maxLength={240}
          value={bio}
          disabled={saving}
          onChange={(e) => setBio(e.target.value)}
          placeholder="Favourite word, hobbies, or a little family trivia…"
        />
        <small>{bio.length}/240 characters</small>
      </label>
    </>
  );
  const form = (
    <form
      className="player-profile-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="field">
        Real name
        <input
          required
          maxLength={60}
          value={name}
          disabled={saving}
          onChange={(e) => setName(e.target.value)}
          autoComplete="off"
        />
      </label>
      <label className="field">
        Nickname (optional)
        <input
          maxLength={60}
          value={nickname}
          disabled={saving}
          onChange={(e) => setNickname(e.target.value)}
          autoComplete="off"
        />
        <small>Family members can still see your real name.</small>
      </label>
      {onboarding ? (
        <details className="profile-options">
          <summary>Photo &amp; bio (optional)</summary>
          {extras}
        </details>
      ) : (
        extras
      )}
      {!onboarding && (
        <p className="muted">
          Name changes apply to the player profile and future games. Names
          recorded in existing games stay as they were.
        </p>
      )}
      {error && (
        <p className="inline-message" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button
          type="button"
          className="button light"
          disabled={saving}
          onClick={onClose}
        >
          {onboarding ? "Sign out" : "Cancel"}
        </button>
        <button
          className="button primary"
          disabled={
            saving || processing || !!framing || !isValidPlayerProfile(updates)
          }
        >
          {saving
            ? "Saving…"
            : onboarding
              ? "Save & go to games"
              : "Save profile"}
        </button>
      </div>
    </form>
  );
  return onboarding ? (
    form
  ) : (
    <Modal
      title="Edit player profile"
      dismissible={!saving}
      onClose={() => {
        if (!savingRef.current) onClose();
      }}
    >
      {form}
    </Modal>
  );
}
