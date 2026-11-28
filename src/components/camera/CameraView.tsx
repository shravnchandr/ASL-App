import { useRef, useEffect } from 'react';
import type { RefObject } from 'react';
import type { FacingMode } from '../../hooks/useCamera';
import type { NormalizedLandmark } from '../../hooks/useHandDetection';
import { HAND_CONNECTIONS, coverPoint } from '../../utils/handLandmarks';
import './CameraView.css';

interface CameraViewProps {
  videoRef: RefObject<HTMLVideoElement>;
  isLoading: boolean;
  facingMode: FacingMode;
  landmarks: NormalizedLandmark[] | null;
}

const LANDMARK_COLOR = '#6aafc0';
const CONNECTION_COLOR = 'rgba(0, 255, 136, 0.6)';
const LANDMARK_RADIUS = 5;
const CONNECTION_WIDTH = 2;

export function CameraView({ videoRef, isLoading, facingMode, landmarks }: CameraViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // The video's displayed size, kept by a ResizeObserver: reading layout on
  // every frame forces a reflow, and setting canvas.width reallocates its buffer
  const sizeRef = useRef<{ width: number; height: number } | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      sizeRef.current = { width: Math.round(entry.contentRect.width), height: Math.round(entry.contentRect.height) };
    });
    observer.observe(video);
    return () => observer.disconnect();
  }, [videoRef]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Resize only when the video's box changed (first frame: measure it once)
    const size = sizeRef.current ?? (sizeRef.current = {
      width: Math.round(video.clientWidth), height: Math.round(video.clientHeight),
    });
    if (canvas.width !== size.width || canvas.height !== size.height) {
      canvas.width = size.width;
      canvas.height = size.height;
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!landmarks || landmarks.length === 0) return;

    const mirror = facingMode === 'user';
    // The video is shown with object-fit: cover, so part of the frame is cropped
    const toCanvas = (lm: NormalizedLandmark) =>
      coverPoint(lm, video.videoWidth, video.videoHeight, canvas.width, canvas.height, mirror);

    // draw connections first so landmark points render on top
    ctx.strokeStyle = CONNECTION_COLOR;
    ctx.lineWidth = CONNECTION_WIDTH;
    ctx.lineCap = 'round';

    const points = landmarks.map(toCanvas);

    // One path per style: a single stroke and a single (glowing) fill per frame,
    // instead of 21 of each with a shadow blur on every dot
    ctx.beginPath();
    for (const [start, end] of HAND_CONNECTIONS) {
      const from = points[start];
      const to = points[end];
      if (!from || !to) continue;
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
    }
    ctx.stroke();

    ctx.fillStyle = LANDMARK_COLOR;
    ctx.shadowColor = LANDMARK_COLOR;
    ctx.shadowBlur = 8;
    ctx.beginPath();
    for (const { x, y } of points) {
      ctx.moveTo(x + LANDMARK_RADIUS, y);
      ctx.arc(x, y, LANDMARK_RADIUS, 0, 2 * Math.PI);
    }
    ctx.fill();
    ctx.shadowBlur = 0;
  }, [landmarks, facingMode, videoRef]);

  return (
    <div className="camera-view">
      <video
        ref={videoRef}
        className={`camera-view__video ${facingMode === 'user' ? 'camera-view__video--mirrored' : ''}`}
        autoPlay
        playsInline
        muted
      />

      <canvas
        ref={canvasRef}
        className="camera-view__canvas"
      />

      {isLoading && (
        <div className="camera-view__loading">
          <div className="camera-view__spinner" />
        </div>
      )}

      <div className="camera-view__viewfinder">
        <div className="camera-view__corner camera-view__corner--tl" />
        <div className="camera-view__corner camera-view__corner--tr" />
        <div className="camera-view__corner camera-view__corner--bl" />
        <div className="camera-view__corner camera-view__corner--br" />
      </div>
    </div>
  );
}
