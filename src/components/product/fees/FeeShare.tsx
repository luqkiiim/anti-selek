"use client";

import Image from "next/image";
import { useState } from "react";
import { type Bill, type PaymentDetails, calculateFees, rm } from "@/lib/sessionFees";
import { api, useResource, useAction } from "../api";
import styles from "./fees.module.css";

const endpoint = "/api/session-fees/preferences";
async function prepareQR(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 12_000_000)
    throw new Error("Choose a PNG, JPEG or WebP under 12 MB.");
  const image = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 900 / Math.max(image.width, image.height));
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const jpeg = canvas.toDataURL("image/jpeg", 0.9);
  if (jpeg.length > 500000) throw new Error("Crop the image to the QR code and try again.");
  return jpeg;
}

function message(name: string, bill: Bill, instructions: string) {
  const { fixed, estimated, shuttles, total, count, share } = calculateFees(bill);
  const breakdown = fixed
    ? []
    : [
        "Court rental: " + rm(bill.costs.court),
        "Shuttles × " + bill.costs.used + ": " + rm(shuttles),
        ...bill.costs.extras.map((item) => item.label + ": " + rm(item.amount)),
        "Total expenses: " + rm(total),
        "Players: " + count,
        "",
      ];
  return [
    name,
    "",
    ...breakdown,
    (estimated ? "Estimated " : "") + rm(share) + " per person",
    "",
    instructions,
    "Thank you everyone!",
  ].join("\n");
}

export function FeeShare({ name, bill }: { name: string; bill: Bill }) {
  const resource = useResource<PaymentDetails>(endpoint);
  const [edit, setEdit] = useState<PaymentDetails | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const action = useAction();
  const details = edit ?? resource.data;
  if (!details) return <p role="status">{resource.error || "Loading payment details…"}</p>;
  const preview = text ?? message(name, bill, details.instructions);
  const qr = details.qrImage;
  async function share() {
    const payload: ShareData = { text: preview };
    if (qr) {
      const file = new File([Uint8Array.from(atob(qr.split(",")[1]), (c) => c.charCodeAt(0))], "DuitNow.jpg", {
        type: "image/jpeg",
      });
      if (!navigator.canShare?.({ files: [file] }))
        throw new Error("File sharing is unavailable. Download the QR and copy the message.");
      payload.files = [file];
    }
    try {
      await navigator.share(payload);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
    }
  }
  return (
    <fieldset className={styles.fields} disabled={action.busy}>
      {action.error && (
        <div className={styles.error} role="alert">
          {action.error}
        </div>
      )}
      {edit ? (
        <>
          <label>
            Payment instructions
            <textarea
              maxLength={500}
              rows={4}
              value={edit.instructions}
              placeholder="DuitNow number and recipient"
              onChange={(e) => setEdit({ ...edit, instructions: e.target.value })}
            />
          </label>
          <label>
            DuitNow QR
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void action.run(async () => setEdit({ ...edit, qrImage: await prepareQR(file) }));
              }}
            />
          </label>
          {qr && (
            <button className="text-button" onClick={() => setEdit({ ...edit, qrImage: null })}>
              Remove QR
            </button>
          )}
          <button
            className="primary full"
            onClick={() =>
              void action.run(async () => {
                const saved = await api<PaymentDetails>(endpoint, "PATCH", edit);
                resource.update(() => saved);
                setText(null);
                setEdit(null);
                setCopied(false);
              })
            }
          >
            Save payment details
          </button>
          <button
            className="text-button"
            onClick={() => {
              setEdit(null);
              action.setError("");
            }}
          >
            Cancel
          </button>
        </>
      ) : (
        <>
          <label>
            Message
            <textarea
              rows={11}
              value={preview}
              onChange={(e) => {
                setText(e.target.value);
                setCopied(false);
              }}
            />
          </label>
          <button className="text-button" onClick={() => setEdit(details)}>
            {details.instructions || qr ? "Edit" : "Add"} payment instructions & QR
          </button>
          {typeof navigator.share === "function" && (
            <button className="primary full" onClick={() => void action.run(share)}>
              {qr ? "Share message and QR" : "Share message"}
            </button>
          )}
          <button
            className="secondary full"
            onClick={() =>
              void action.run(async () => {
                await navigator.clipboard.writeText(preview);
                setCopied(true);
              })
            }
          >
            {copied ? "Copied" : "Copy message"}
          </button>
        </>
      )}
      {qr && (
        <>
          <Image className={styles.qr} unoptimized src={qr} width={300} height={300} alt="DuitNow QR" />
          <a className="text-button" download="DuitNow.jpg" href={qr}>
            Download QR
          </a>
        </>
      )}
    </fieldset>
  );
}
