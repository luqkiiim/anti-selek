"use client";

import { useEffect, useRef, useState } from "react";
import { DownloadSimple } from "@phosphor-icons/react";
import { Sheet } from "@/components/product/Primitives";
import { downloadSessionStandingsImageBlob } from "@/lib/sessionShareImageClient";
import styles from "./SessionRecapSavePanel.module.css";

function RecapPreview({ blob, index, count }: { blob: Blob; index: number; count: number }) {
  const imageRef = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    const image = imageRef.current;
    if (image) image.src = url;
    return () => {
      image?.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [blob]);

  // The prepared PNG is local; release its preview URL when this panel closes.
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={imageRef} className={styles.preview} alt={`Recap image ${index + 1} of ${count}`} width={1080} height={1920} />;
}

export function SessionRecapSavePanel({ images, fileName, onClose }: {
  images: readonly Blob[];
  fileName: string;
  onClose: () => void;
}) {
  const [downloading, setDownloading] = useState(false);
  const download = (index: number) => downloadSessionStandingsImageBlob(images[index], fileName, index, images.length);
  async function downloadAll() {
    setDownloading(true);
    try {
      for (let index = 0; index < images.length; index++) {
        // WebKit can discard all but the last download when links fire together.
        if (index > 0) await new Promise(resolve => setTimeout(resolve, 150));
        download(index);
      }
    } finally {
      setDownloading(false);
    }
  }
  return (
    <Sheet title="Save recap" onClose={onClose}
      footer={images.length > 1 ? <button type="button" className="primary full"
        disabled={downloading} onClick={downloadAll}>
        <DownloadSimple size={18} aria-hidden="true" />Download all
      </button> : undefined}>
      <div className={styles.pages}>
        {images.map((blob, index) => <figure className={styles.page} key={index}>
          <figcaption>{index + 1} of {images.length}</figcaption>
          <RecapPreview blob={blob} index={index} count={images.length} />
          <button type="button" className="secondary full" onClick={() => download(index)}>
            <DownloadSimple size={17} aria-hidden="true" />Save image {index + 1}
          </button>
        </figure>)}
      </div>
    </Sheet>
  );
}
