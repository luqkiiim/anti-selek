"use client";

import Image from "next/image";
import { useState, useSyncExternalStore } from "react";
import { ArrowRight, CaretRight, DotsThreeVertical, Export, X } from "@phosphor-icons/react";
import { Sheet } from "./Primitives";
import { confirmHomeScreenAdded, dismissInstallBanner, installPlatform, requestNativeInstall, subscribeToInstall } from "./installPrompt";
import "./home-screen-install.css";

const title = "Add to Home Screen";

export function HomeScreenInstall({ placement }: { placement: "banner" | "settings" }) {
  const platform = useSyncExternalStore(subscribeToInstall, () => installPlatform(placement), () => null);
  const [guideOpen, setGuideOpen] = useState(false);
  if (!platform) return null;

  async function install() {
    if (platform === "android" && await requestNativeInstall()) return;
    setGuideOpen(true);
  }

  const banner = placement === "banner";
  const size = banner ? 44 : 28;
  return <>
    <div className={banner ? "install-banner" : "install-settings"}>
      <button type="button" className="install-action" aria-label={title} onClick={install}>
        <Image src="/shuttle-192.png" alt="" width={size} height={size} unoptimized />
        {banner ? <span>
          <strong>Get Anti-Selek on your phone</strong>
          <span>{title} <ArrowRight size={16} weight="bold" /></span>
        </span> : <><strong>{title}</strong><CaretRight size={17} /></>}
      </button>
      {banner && <button type="button" className="install-dismiss" aria-label="Dismiss home screen suggestion" onClick={dismissInstallBanner}>
        <X size={17} weight="bold" />
      </button>}
    </div>
    <Sheet open={guideOpen} title={title} onClose={() => setGuideOpen(false)}>
      <ol className="install-steps">
        {platform === "ios" ? <>
          <li>In Safari, tap <Export size={19} /> <strong>Share</strong> in the toolbar or the More menu.</li>
          <li>Choose <strong>Add to Home Screen</strong>. Tap <strong>View More</strong> if needed.</li>
          <li>Turn on <strong>Open as Web App</strong> if shown, then tap <strong>Add</strong>.</li>
        </> : <>
          <li>In Chrome, tap <DotsThreeVertical size={19} weight="bold" /> <strong>More</strong>.</li>
          <li>Choose <strong>Install and create shortcut</strong> or <strong>Add to Home screen</strong>.</li>
          <li>Tap <strong>Install</strong> or <strong>Add</strong> to confirm.</li>
        </>}
      </ol>
      {banner && <button type="button" className="text-button" onClick={confirmHomeScreenAdded}>
        I’ve already added it
      </button>}
    </Sheet>
  </>;
}
