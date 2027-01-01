import { useEffect, useRef, useState } from "react";
import { Camera, X } from "lucide-react";

interface CameraCaptureModalProps {
  open: boolean;
  onClose: () => void;
  onCapture: (file: File) => void;
}

export function isDesktopDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

export function CameraCaptureModal({ open, onClose, onCapture }: CameraCaptureModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError("");
    setReady(false);

    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Este navegador não suporta acesso direto à câmera.");
      return;
    }

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false })
      .then((stream) => {
        if (!active) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => undefined);
        }
        setReady(true);
      })
      .catch(() => {
        if (active) setError("Não foi possível acessar a câmera. Verifique as permissões do navegador.");
      });

    return () => {
      active = false;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, [open]);

  if (!open) return null;

  function takePhoto() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], `foto-${Date.now()}.jpg`, { type: "image/jpeg" });
        onCapture(file);
        onClose();
      },
      "image/jpeg",
      0.92,
    );
  }

  return (
    <div className="camera-modal-backdrop" role="dialog" aria-modal="true" aria-label="Tirar foto com a câmera">
      <div className="camera-modal">
        <div className="camera-modal-header">
          <strong>Tirar foto</strong>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Fechar câmera">
            <X size={17} />
          </button>
        </div>
        {error ? (
          <div className="notice error-notice">{error}</div>
        ) : (
          <div className="camera-preview-box">
            <video ref={videoRef} autoPlay playsInline muted />
          </div>
        )}
        <div className="camera-modal-actions">
          <button type="button" className="secondary-button small-button" onClick={onClose}>
            Cancelar
          </button>
          {!error && (
            <button type="button" className="primary-button" onClick={takePhoto} disabled={!ready}>
              <Camera size={16} /> Capturar foto
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
