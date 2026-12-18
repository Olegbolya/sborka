import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { TiledVideo } from '../src/components/TiledVideo.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('S-04 · один декодер, масштаб и фокус плитки, перерисовка и остановка', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const disconnect = vi.fn();
  const transform = vi.fn();
  const fillRect = vi.fn();
  const cancel = vi.fn();
  const pattern = { setTransform: transform };
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect = disconnect;
  });
  vi.stubGlobal('DOMMatrix', class {
    constructor(readonly values: number[]) {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(), fillRect, createPattern: () => pattern,
  } as unknown as CanvasRenderingContext2D);
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = (scale: number) => act(() => root.render(<TiledVideo src="video.webm" tile={{ scale, x: 0.5, y: 1 }} speed={1.5} style={{ opacity: 0.4 }} />));
  render(1);
  try {
    expect(host.querySelectorAll('video')).toHaveLength(1);
    const video = host.querySelector('video')!;
    const canvas = host.querySelector('canvas')!;
    const ruler = host.querySelector('span')!;
    expect(canvas.style.opacity).toBe('0.4');
    expect(video.playbackRate).toBe(1.5);
    Object.defineProperties(video, {
      readyState: { value: 3 }, videoWidth: { value: 200 }, videoHeight: { value: 100 },
      requestVideoFrameCallback: { value: () => 42 }, cancelVideoFrameCallback: { value: cancel },
    });
    Object.defineProperties(canvas, { clientWidth: { value: 300 }, clientHeight: { value: 120 } });
    Object.defineProperty(ruler, 'offsetWidth', { value: 100, configurable: true });
    video.dispatchEvent(new Event('loadeddata'));
    expect(transform).toHaveBeenCalledWith(expect.objectContaining({ values: [0.5, 0, 0, 0.5, 100, 70] }));
    expect(fillRect).toHaveBeenCalledWith(0, 0, 300, 120);
    Object.defineProperty(ruler, 'offsetWidth', { value: 200 });
    render(2);
    expect(transform).toHaveBeenLastCalledWith(expect.objectContaining({ values: [1, 0, 0, 1, 50, 20] }));
  } finally {
    act(() => root.unmount());
  }
  expect(disconnect).toHaveBeenCalledTimes(2);
  expect(cancel).toHaveBeenCalledWith(42);
});
