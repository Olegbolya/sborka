/** Repeat a decoded frame without adding a player per cell. Limit the backing store on large screens. */
export function paintTile(context: CanvasRenderingContext2D, canvas: HTMLCanvasElement, ruler: HTMLElement,
  source: HTMLVideoElement | HTMLCanvasElement, sourceWidth: number, sourceHeight: number, x: number, y: number): boolean {
  if (!sourceWidth || !sourceHeight || !canvas.clientWidth || !canvas.clientHeight) return false;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const ratio = Math.min(window.devicePixelRatio || 1, 2, 2048 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * ratio));
  const h = Math.max(1, Math.round(height * ratio));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const pattern = context.createPattern(source, 'repeat');
  if (!pattern) return false;
  const scale = ruler.offsetWidth * ratio / sourceWidth;
  if (!scale) return false;
  pattern.setTransform(new DOMMatrix([scale, 0, 0, scale, (w - sourceWidth * scale) * x, (h - sourceHeight * scale) * y]));
  context.clearRect(0, 0, w, h);
  context.fillStyle = pattern;
  context.fillRect(0, 0, w, h);
  return true;
}
