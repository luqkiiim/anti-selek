"use client";

import { Sheet } from "@/components/product/Primitives";
import "@/components/product/photo.css";

export function AvatarPreviewModal({
  name,
  avatarUrl,
  onClose,
}: {
  name: string;
  avatarUrl: string | null;
  onClose: () => void;
}) {
  if (!avatarUrl) {
    return null;
  }

  return (
    <Sheet title={`${name} photo`} onClose={onClose}>
      <div className="photo-viewer">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={avatarUrl} alt={`${name} profile photo`} />
      </div>
    </Sheet>
  );
}
