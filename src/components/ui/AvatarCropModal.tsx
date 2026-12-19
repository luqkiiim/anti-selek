"use client";

import { useEffect, useState } from "react";
import Cropper, { type Area } from "react-easy-crop";
import { Minus, Plus } from "@phosphor-icons/react";
import {
  createCroppedAvatarFile,
  loadAvatarCropImage,
} from "@/lib/avatarCrop";
import { ErrorText, Sheet } from "@/components/product/Primitives";
import "@/components/product/photo.css";

function getErrorMessage(error: unknown) {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  return "Something went wrong while preparing the avatar.";
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.01;
const ZOOM_BUTTON_STEP = 0.2;

export function AvatarCropModal({
  file,
  imageUrl,
  onClose,
  onConfirm,
}: {
  file: File | null;
  imageUrl: string | null;
  onClose: () => void;
  onConfirm: (file: File) => void;
}) {
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<Area | null>(null);
  const [guideSize, setGuideSize] = useState(0);
  const [imageAspect, setImageAspect] = useState(1);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!file || !imageUrl) {
      return;
    }

    setCrop({ x: 0, y: 0 });
    setZoom(1);
    setCroppedAreaPixels(null);
    setImageAspect(1);
    setProcessing(false);
    setError("");
  }, [file, imageUrl]);

  useEffect(() => {
    if (!imageUrl) {
      return;
    }

    let cancelled = false;

    void loadAvatarCropImage(imageUrl)
      .then((image) => {
        if (cancelled) {
          return;
        }

        if (image.naturalWidth > 0 && image.naturalHeight > 0) {
          setImageAspect(image.naturalWidth / image.naturalHeight);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setImageAspect(1);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [imageUrl]);

  if (!file || !imageUrl) {
    return null;
  }

  const handleZoomButton = (direction: "in" | "out") => {
    setZoom((currentZoom) => {
      const delta = direction === "in" ? ZOOM_BUTTON_STEP : -ZOOM_BUTTON_STEP;
      return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, currentZoom + delta));
    });
  };

  const handleConfirm = async () => {
    if (!croppedAreaPixels) {
      return;
    }

    setProcessing(true);
    setError("");

    try {
      const croppedFile = await createCroppedAvatarFile({
        src: imageUrl,
        crop: croppedAreaPixels,
        fileName: file.name,
      });
      onConfirm(croppedFile);
      onClose();
    } catch (cropError) {
      setError(getErrorMessage(cropError));
    } finally {
      setProcessing(false);
    }
  };

  return (
    <Sheet title="Crop photo" onClose={onClose} busy={processing}
      footer={<div className="photo-crop-actions">
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="primary" disabled={processing || !croppedAreaPixels}
          onClick={() => void handleConfirm()}>
          {processing ? "Preparing…" : "Use this crop"}
        </button>
      </div>}>
      <div className="photo-crop">
        <div className="photo-stage">
          <Cropper image={imageUrl} crop={crop} zoom={zoom} aspect={imageAspect}
            cropShape="rect" showGrid={false} objectFit="contain"
            onCropChange={setCrop} onZoomChange={setZoom}
            onCropSizeChange={({ width, height }) => setGuideSize(Math.min(width, height))}
            onCropComplete={(_, pixels) => setCroppedAreaPixels(pixels)} />
          <div data-testid="avatar-circle-guide" aria-hidden="true" className="photo-guide"
            style={{ width: guideSize, height: guideSize }} />
        </div>
        <div className="photo-zoom">
          <button className="icon-button" type="button" aria-label="Zoom out"
            onClick={() => handleZoomButton("out")} disabled={processing || zoom <= MIN_ZOOM}>
            <Minus aria-hidden="true" size={20} />
          </button>
          <input type="range" aria-label="Zoom crop" min={MIN_ZOOM} max={MAX_ZOOM}
            step={ZOOM_STEP} value={zoom} aria-valuetext={`${Math.round(zoom * 100)}%`}
            onChange={event => setZoom(Number(event.target.value))} disabled={processing} />
          <button className="icon-button" type="button" aria-label="Zoom in"
            onClick={() => handleZoomButton("in")} disabled={processing || zoom >= MAX_ZOOM}>
            <Plus aria-hidden="true" size={20} />
          </button>
          <span>{Math.round(zoom * 100)}%</span>
        </div>
        <p className="muted">The circle previews your avatar. The saved photo keeps its original shape.</p>
        <ErrorText error={error} />
      </div>
    </Sheet>
  );
}
