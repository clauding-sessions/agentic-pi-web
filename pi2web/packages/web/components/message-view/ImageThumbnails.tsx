import type { CSSProperties } from "react";
import { ImagePreview } from "@/components/ImagePreview";
import { imageSource } from "@/lib/transcript/message-view";
import type { ImageContent } from "@/lib/types";

/** A message's images as small thumbnails, each opening its preview. */
export function ImageThumbnails({ images, border, style }: { images: ImageContent[]; border: string; style?: CSSProperties }) {
  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", ...style }}>
      {images.map((img, i) => {
        const src = imageSource(img);
        if (!src) return null;
        return (
          <ImagePreview key={i} src={src}>
            <img
              src={src}
              alt=""
              style={{ maxWidth: 240, maxHeight: 240, borderRadius: 6, objectFit: "contain", display: "block", border }}
            />
          </ImagePreview>
        );
      })}
    </div>
  );
}
