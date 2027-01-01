import { createWorker, PSM } from "tesseract.js";

export function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

export function isSupportedReceiptFile(file: File): boolean {
  return file.type.startsWith("image/") || isPdfFile(file);
}

async function preprocessReceiptImage(image: File | Blob): Promise<Blob | File> {
  if (typeof document === "undefined" || typeof createImageBitmap !== "function") {
    return image;
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(image);
    let width = bitmap.width;
    let height = bitmap.height;
    if (width < 1400) {
      const scale = Math.min(1600 / width, 3200 / height);
      width = Math.round(width * scale);
      height = Math.round(height * scale);
    } else if (width > 2200) {
      const scale = 2000 / width;
      width = Math.round(width * scale);
      height = Math.round(height * scale);
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return image;

    ctx.drawImage(bitmap, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    const total = width * height;
    const lum = new Uint8Array(total);
    for (let i = 0; i < total; i += 1) {
      const offset = i * 4;
      lum[i] = Math.round(0.299 * data[offset] + 0.587 * data[offset + 1] + 0.114 * data[offset + 2]);
    }

    const stride = width + 1;
    const integral = new Float64Array(stride * (height + 1));
    for (let y = 1; y <= height; y += 1) {
      let rowSum = 0;
      const rowOffset = (y - 1) * width;
      const intRow = y * stride;
      const prevIntRow = (y - 1) * stride;
      for (let x = 1; x <= width; x += 1) {
        rowSum += lum[rowOffset + x - 1];
        integral[intRow + x] = integral[prevIntRow + x] + rowSum;
      }
    }

    const radius = Math.max(15, Math.round(width * 0.02));
    for (let y = 0; y < height; y += 1) {
      const y1 = Math.max(0, y - radius);
      const y2 = Math.min(height - 1, y + radius);
      for (let x = 0; x < width; x += 1) {
        const x1 = Math.max(0, x - radius);
        const x2 = Math.min(width - 1, x + radius);
        const area = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum =
          integral[(y2 + 1) * stride + (x2 + 1)] -
          integral[y1 * stride + (x2 + 1)] -
          integral[(y2 + 1) * stride + x1] +
          integral[y1 * stride + x1];
        const mean = sum / area;
        const pixel = lum[y * width + x];
        const ratio = mean > 1 ? pixel / mean : 1;
        const stretched = Math.max(0, Math.min(255, Math.round(((ratio - 0.65) / 0.33) * 255)));
        const offset = (y * width + x) * 4;
        data[offset] = stretched;
        data[offset + 1] = stretched;
        data[offset + 2] = stretched;
        data[offset + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    return blob ?? image;
  } catch {
    return image;
  } finally {
    bitmap?.close();
  }
}

export async function recognizeImage(
  image: File | Blob,
  onProgress?: (progress: number) => void,
): Promise<string> {
  if (image instanceof File && !image.type.startsWith("image/")) {
    throw new Error("Selecione uma imagem válida.");
  }
  const processed = await preprocessReceiptImage(image);
  const worker = await createWorker("por", 1, {
    logger: (message) => {
      if (message.status === "recognizing text" && typeof message.progress === "number") {
        onProgress?.(message.progress);
      }
    },
  });
  try {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
      preserve_interword_spaces: "1",
      user_defined_dpi: "300",
    });
    const result = await worker.recognize(processed);
    return result.data.text;
  } finally {
    await worker.terminate();
  }
}

export async function recognizeDocument(
  file: File,
  onProgress?: (progress: number) => void,
): Promise<{ text: string; previewUrl: string | null }> {
  if (!isPdfFile(file)) {
    const text = await recognizeImage(file, onProgress);
    return { text, previewUrl: null };
  }

  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();

  const buffer = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
  const pageCount = Math.min(doc.numPages, 5);

  const pageTexts: string[] = [];
  let previewUrl: string | null = null;
  let firstPageBlob: Blob | null = null;

  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = await doc.getPage(pageNumber);
    const content = await page.getTextContent();
    let currentLine = "";
    const lines: string[] = [];
    for (const item of content.items) {
      if (!("str" in item)) continue;
      currentLine += item.str;
      if (item.hasEOL) {
        if (currentLine.trim()) lines.push(currentLine.trim());
        currentLine = "";
      } else if (item.str && !item.str.endsWith(" ")) {
        currentLine += " ";
      }
    }
    if (currentLine.trim()) lines.push(currentLine.trim());
    if (lines.length) pageTexts.push(lines.join("\n"));

    if (pageNumber === 1) {
      const viewport = page.getViewport({ scale: 2 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        previewUrl = canvas.toDataURL("image/png");
        firstPageBlob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/png"),
        );
      }
    }
  }

  const extractedText = pageTexts.join("\n\n").trim();
  if (extractedText.replace(/\s+/g, "").length >= 20) {
    onProgress?.(1);
    return { text: extractedText, previewUrl };
  }

  if (firstPageBlob) {
    const ocrText = await recognizeImage(firstPageBlob, onProgress);
    return { text: ocrText, previewUrl };
  }

  return { text: extractedText, previewUrl };
}

export function previewImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Não foi possível abrir a imagem."));
    };
    reader.onerror = () => reject(new Error("Não foi possível abrir a imagem."));
    reader.readAsDataURL(file);
  });
}
