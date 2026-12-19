"use client";

import type { ChangeEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { Camera, Eye, Trash, UploadSimple } from "@phosphor-icons/react";
import { ErrorText, Sheet } from "@/components/product/Primitives";
import "@/components/product/photo.css";
import { Avatar } from "@/components/ui/Avatar";
import { AvatarCropModal } from "@/components/ui/AvatarCropModal";
import {
  getAvatarSourceValidationError,
  getAvatarUploadValidationError,
} from "@/lib/avatar";

function getErrorMessage(error: unknown) {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  return "Something went wrong while updating the avatar.";
}

export function AvatarUploader({
  name,
  avatarUrl,
  size = "xl",
  editable = true,
  helperText,
  presentation = "inline",
  onPreviewAvatar,
  previewAvatarLabel,
  onUpload,
  onRemove,
}: {
  name: string;
  avatarUrl?: string | null;
  size?: "lg" | "xl" | "hero";
  editable?: boolean;
  helperText?: string;
  presentation?: "inline" | "menu";
  onPreviewAvatar?: (avatarUrl: string) => void;
  previewAvatarLabel?: string;
  onUpload: (file: File) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [cropSourceFile, setCropSourceFile] = useState<File | null>(null);
  const [cropSourceUrl, setCropSourceUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const currentAvatarUrl = previewUrl ?? avatarUrl ?? null;
  const canPreviewAvatar = !!currentAvatarUrl && !!onPreviewAvatar;

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  useEffect(() => {
    return () => {
      if (cropSourceUrl) {
        URL.revokeObjectURL(cropSourceUrl);
      }
    };
  }, [cropSourceUrl]);

  const handleChooseFile = () => {
    if (!editable || uploading || removing) {
      return;
    }

    setMenuOpen(false);
    inputRef.current?.click();
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";

    if (!file) {
      return;
    }

    const validationError = getAvatarSourceValidationError({
      mimeType: file.type,
      size: file.size,
    });
    if (validationError) {
      setError(validationError);
      return;
    }

    if (cropSourceUrl) {
      URL.revokeObjectURL(cropSourceUrl);
    }

    const nextCropSourceUrl = URL.createObjectURL(file);
    setCropSourceFile(file);
    setCropSourceUrl(nextCropSourceUrl);
    setError("");
  };

  const handleCloseCropModal = () => {
    if (cropSourceUrl) {
      URL.revokeObjectURL(cropSourceUrl);
    }

    setCropSourceFile(null);
    setCropSourceUrl(null);
  };

  const handleConfirmCrop = async (file: File) => {
    const validationError = getAvatarUploadValidationError({
      mimeType: file.type,
      size: file.size,
    });
    if (validationError) {
      setError(validationError);
      return;
    }

    const nextPreviewUrl = URL.createObjectURL(file);
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
    }

    setPreviewUrl(nextPreviewUrl);
    setError("");
    setUploading(true);

    try {
      await onUpload(file);
      URL.revokeObjectURL(nextPreviewUrl);
      setPreviewUrl(null);
    } catch (uploadError) {
      URL.revokeObjectURL(nextPreviewUrl);
      setPreviewUrl(null);
      setError(getErrorMessage(uploadError));
    } finally {
      setUploading(false);
    }
  };

  const handleRemove = async () => {
    setError("");
    setRemoving(true);
    setMenuOpen(false);

    try {
      await onRemove();
    } catch (removeError) {
      setError(getErrorMessage(removeError));
    } finally {
      setRemoving(false);
    }
  };

  const handlePreview = () => {
    if (!currentAvatarUrl || !onPreviewAvatar) {
      return;
    }

    setMenuOpen(false);
    onPreviewAvatar(currentAvatarUrl);
  };

  const busy = uploading || removing;
  const avatar = <Avatar name={name} avatarUrl={currentAvatarUrl} size={size} />;

  return (
    <div className="photo-uploader">
      {editable && <input ref={inputRef} type="file" hidden accept="image/jpeg,image/png,image/webp"
        onChange={event => void handleFileChange(event)} />}
      {presentation === "menu" && editable ? (
        <>
          <button type="button" className="photo-trigger" aria-haspopup="dialog" aria-expanded={menuOpen}
            aria-label={`${avatarUrl ? "Change" : "Add"} profile photo for ${name}`}
            disabled={busy} onClick={() => setMenuOpen(true)}>
            {avatar}
            <span className="photo-badge"><Camera size={16} weight="bold" aria-hidden="true" /></span>
          </button>
          {menuOpen && <Sheet title="Profile photo" onClose={() => setMenuOpen(false)}>
            <div className="photo-options">
              {canPreviewAvatar && <button type="button" onClick={handlePreview}>
                <Eye size={21} aria-hidden="true" />View photo
              </button>}
              <button type="button" onClick={handleChooseFile}>
                <Camera size={21} aria-hidden="true" />{avatarUrl ? "Change photo" : "Add photo"}
              </button>
              {avatarUrl && <button type="button" className="danger" onClick={() => void handleRemove()}>
                <Trash size={21} aria-hidden="true" />Remove photo
              </button>}
            </div>
          </Sheet>}
        </>
      ) : (
        <>
          {canPreviewAvatar ? (
            <button type="button" className="photo-trigger" onClick={handlePreview}
              aria-label={previewAvatarLabel ?? `View profile photo of ${name}`}>
              {avatar}
            </button>
          ) : avatar}
          {editable && <div className="photo-actions">
            <button type="button" className="secondary" onClick={handleChooseFile} disabled={busy}>
              <UploadSimple size={18} aria-hidden="true" />{avatarUrl ? "Replace photo" : "Upload photo"}
            </button>
            {avatarUrl && <button type="button" className="secondary danger-outline"
              onClick={() => void handleRemove()} disabled={busy}>Remove photo</button>}
          </div>}
        </>
      )}
      {busy && <p role="status">{uploading ? "Uploading…" : "Removing…"}</p>}
      {helperText && <p className="muted">{helperText}</p>}
      <ErrorText error={error} />
      <AvatarCropModal file={cropSourceFile} imageUrl={cropSourceUrl}
        onClose={handleCloseCropModal} onConfirm={handleConfirmCrop} />
    </div>
  );
}
