"use client";

import Image, { type ImageProps } from "next/image";
import { useState } from "react";

// Ảnh có ô màu nhạt chạy hiệu ứng sáng trong lúc chờ tải (xem `.image-loading` trong globals.css).
// Ảnh không bị ẩn đi, nên vẫn hiện ngay khi tải xong kể cả trước khi JavaScript chạy.
export function LoadingImage({ className, onLoad, onError, alt, ...props }: ImageProps) {
  const [loaded, setLoaded] = useState(false);
  const classes = [className, loaded ? undefined : "image-loading"].filter(Boolean).join(" ") || undefined;

  return (
    <Image
      {...props}
      alt={alt}
      className={classes}
      onLoad={(event) => {
        setLoaded(true);
        onLoad?.(event);
      }}
      onError={(event) => {
        setLoaded(true);
        onError?.(event);
      }}
    />
  );
}
