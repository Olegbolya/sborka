'use client';

import { useEffect, useRef, type VideoHTMLAttributes } from 'react';
import { u } from '../units.js';

export interface Tile {
  scale: number;
  x: number;
  y: number;
}

/** One decoder per fill. Repeat each decoded frame, keeping native controls on the video above it. */
export function TiledVideo({ tile, speed = 1, ...props }: VideoHTMLAttributes<HTMLVideoElement> & { tile: Tile; speed?: number }) {
  const video = useRef<HTMLVideoElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const source = video.current;
    const canvas = surface.current;
    const ruler = measure.current;
    if (!source || !canvas || !ruler) return;
    source.playbackRate = speed;
    const context = canvas.getContext('2d');
    if (!context) return;
    const paint = () => {
      if (source.readyState < 2 || !source.videoWidth || !canvas.clientWidth || !canvas.clientHeight) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 2, 2048 / Math.max(width, height));
      const w = Math.max(1, Math.round(width * ratio));
      const h = Math.max(1, Math.round(height * ratio));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      const pattern = context.createPattern(source, 'repeat');
      if (!pattern) return;
      const scale = ruler.offsetWidth * ratio / source.videoWidth;
      if (!scale) return;
      pattern.setTransform(new DOMMatrix([scale, 0, 0, scale, (w - source.videoWidth * scale) * tile.x, (h - source.videoHeight * scale) * tile.y]));
      context.clearRect(0, 0, w, h);
      context.fillStyle = pattern;
      context.fillRect(0, 0, w, h);
      source.style.objectPosition = '-100000px -100000px';
    };
    let frame: number | undefined;
    const next = () => {
      paint();
      frame = source.requestVideoFrameCallback(next);
    };
    if (typeof source.requestVideoFrameCallback === 'function') frame = source.requestVideoFrameCallback(next);
    else source.addEventListener('timeupdate', paint);
    source.addEventListener('loadeddata', paint);
    source.addEventListener('seeked', paint);
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    observer.observe(ruler);
    paint();
    return () => {
      if (frame !== undefined) source.cancelVideoFrameCallback(frame);
      observer.disconnect();
      source.removeEventListener('loadeddata', paint);
      source.removeEventListener('seeked', paint);
      source.removeEventListener('timeupdate', paint);
      source.style.objectPosition = '';
    };
  }, [props.src, speed, tile.scale, tile.x, tile.y]);
  return (
    <>
      <span ref={measure} aria-hidden style={{ position: 'absolute', width: u(100 * tile.scale), visibility: 'hidden' }} />
      <canvas ref={surface} aria-hidden style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', opacity: props.style?.opacity }} />
      <video {...props} ref={video} />
    </>
  );
}
