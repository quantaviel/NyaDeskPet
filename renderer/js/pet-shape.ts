// Read a single cursor pixel after Pixi renders, before WebGL discards the frame.
const HIT_ALPHA = 12;
const SAMPLE_INTERVAL_MS = 24;

export function followPetOutline(canvas: HTMLCanvasElement) {
  const pixel = new Uint8Array(4);
  let nextFrame = 0;
  let reading = false;
  let cursor: { x: number; y: number } | undefined;
  let ignoring = true;

  return () => {
    if (!document.body.classList.contains('pet-only')) {
      cursor = undefined;
      ignoring = true;
      return;
    }
    if (document.hidden || canvas.classList.contains('pet-grabbed')) return;
    const now = performance.now();
    if (!reading && now >= nextFrame) {
      nextFrame = now + SAMPLE_INTERVAL_MS;
      reading = true;
      const api = window.electronAPI;
      Promise.all([api.getCursorScreenPoint(), api.getWindowPosition()])
        .then(([p, b]) => {
          cursor = { x: p.x - b.x, y: p.y - b.y };
        })
        .catch(() => {
          cursor = undefined;
        })
        .finally(() => {
          reading = false;
        });
    }
    if (!cursor) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor(((cursor.x - rect.left) * canvas.width) / rect.width);
    const y = Math.floor(((cursor.y - rect.top) * canvas.height) / rect.height);
    cursor = undefined;
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    let hit = false;
    if (gl && x >= 0 && x < canvas.width && y >= 0 && y < canvas.height) {
      gl.readPixels(x, canvas.height - y - 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      hit = pixel[3] >= HIT_ALPHA;
    }
    if (ignoring === hit) {
      ignoring = !hit;
      void window.electronAPI.setIgnoreMouseEvents(ignoring);
    }
  };
}
