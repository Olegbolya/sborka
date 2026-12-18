'use client';

import { useEffect, useRef } from 'react';
import { useRenderContext } from '../context.js';
import { loadDotLottie } from '../media/lottie.js';
import type { FillLayer } from '../style/style-to-css.js';
import { u } from '../units.js';
import { paintTile } from './paint-tile.js';

type Layer = Extract<FillLayer, { kind: 'lottie' }>;

export function LottieFill({ layer, autoplay = true, loop = true, speed = 1 }: {
  layer: Layer; autoplay?: boolean; loop?: boolean; speed?: number;
}) {
  const { mode } = useRenderContext();
  const canvas = useRef<HTMLCanvasElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const { src, fit, x, y, scale } = layer;
  useEffect(() => {
    const source = canvas.current;
    const target = surface.current;
    const ruler = measure.current;
    if (!source) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    void loadDotLottie().then((DotLottie) => {
      if (cancelled) return;
      const player = new DotLottie({
        canvas: source, src, autoplay: mode === 'player' && autoplay, loop, speed,
        layout: { fit: fit === 'tile' ? 'fill' : fit, align: [x, y] },
      });
      let observer: ResizeObserver | undefined;
      stop = () => { observer?.disconnect(); player.destroy(); };
      if (!target || !ruler) return;
      const context = target.getContext('2d');
      if (!context) return;
      const paint = () => paintTile(context, target, ruler, source, source.width, source.height, x, y);
      player.addEventListener('load', () => {
        const size = player.animationSize();
        if (size.width && size.height) source.style.height = u(100 * scale * size.height / size.width);
        player.resize();
        paint();
      });
      player.addEventListener('render', paint);
      observer = new ResizeObserver(paint);
      observer.observe(target);
      observer.observe(ruler);
    }).catch(() => undefined);
    return () => { cancelled = true; stop?.(); };
  }, [src, fit, x, y, scale, autoplay, loop, speed, mode]);
  const tiled = fit === 'tile';
  return (
    <div className="bk-fill" style={{ position: 'absolute', inset: 0, overflow: 'hidden', ...layer.style }}>
      <canvas key={src} ref={canvas} aria-hidden style={{ display: 'block', width: tiled ? u(100 * scale) : '100%', height: tiled ? u(100 * scale) : '100%', visibility: tiled ? 'hidden' : 'visible' }} />
      {tiled && <>
        <span ref={measure} style={{ position: 'absolute', width: u(100 * scale), visibility: 'hidden' }} />
        <canvas ref={surface} aria-hidden style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
      </>}
    </div>
  );
}
