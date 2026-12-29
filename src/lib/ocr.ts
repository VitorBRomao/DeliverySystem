import { createWorker } from "tesseract.js";

export async function recognizeImage(
  image: File,
  onProgress?: (progress: number) => void,
): Promise<string> {
  if (!image.type.startsWith("image/")) {
    throw new Error("Selecione uma imagem válida.");
  }
  const worker = await createWorker("por", 1, {
    logger: (message) => {
      if (message.status === "recognizing text" && typeof message.progress === "number") {
        onProgress?.(message.progress);
      }
    },
  });
  try {
    const result = await worker.recognize(image);
    return result.data.text;
  } finally {
    await worker.terminate();
  }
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
