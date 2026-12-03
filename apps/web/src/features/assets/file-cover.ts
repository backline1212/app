import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

import { cardThumbnail } from "./card-thumbnail";

async function imageCover(file: File): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return cardThumbnail(image);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function pdfCover(file: File): Promise<string | null> {
  const [pdfjs, data] = await Promise.all([import("pdfjs-dist"), file.arrayBuffer()]);
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = pdfjs.getDocument({ data: new Uint8Array(data) });
  try {
    const page = await (await task.promise).getPage(1);
    const viewport = page.getViewport({ scale: 800 / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const context = canvas.getContext("2d");
    if (!context) return null;
    await page.render({ canvasContext: context, viewport, canvas }).promise;
    return cardThumbnail(canvas);
  } finally {
    await task.destroy();
  }
}

/** The project card's picture, made in this browser from a file about to be reviewed
 * (TDR-0198): the image itself, or page 1 of a PDF. Null when it cannot be read. */
export function fileCover(type: "image" | "pdf", file: File): Promise<string | null> {
  return (type === "pdf" ? pdfCover(file) : imageCover(file)).catch(() => null);
}
