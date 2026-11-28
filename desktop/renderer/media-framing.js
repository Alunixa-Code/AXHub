export function normalizeFraming(value = {}) {
  const finite = (v, fallback) => Number.isFinite(Number(v)) ? Number(v) : fallback;
  return { fit: value.fit === 'contain' ? 'contain' : 'cover', scale: Math.min(3, Math.max(1, finite(value.scale, 1))),
    offsetX: Math.min(1, Math.max(-1, finite(value.offsetX, 0))), offsetY: Math.min(1, Math.max(-1, finite(value.offsetY, 0))) };
}
// Both preview and full-window rendering use this exact viewport-relative geometry.
export function frameGeometry(width, height, mediaWidth, mediaHeight, value) {
  const framing = normalizeFraming(value);
  if (![width, height, mediaWidth, mediaHeight].every(v => Number.isFinite(v) && v > 0)) return null;
  const factor = (framing.fit === 'cover' ? Math.max : Math.min)(width / mediaWidth, height / mediaHeight) * framing.scale;
  const w = mediaWidth * factor, h = mediaHeight * factor;
  return { width: w, height: h, left: (width-w)/2 + framing.offsetX * Math.abs(w-width)/2,
    top: (height-h)/2 + framing.offsetY * Math.abs(h-height)/2 };
}
export function applyFraming(element, container, value) {
  const rect = container.getBoundingClientRect();
  const geometry = frameGeometry(rect.width, rect.height, element.videoWidth || element.naturalWidth, element.videoHeight || element.naturalHeight, value);
  if (geometry) Object.assign(element.style, { position: 'absolute', width: `${geometry.width}px`, height: `${geometry.height}px`,
    left: `${geometry.left}px`, top: `${geometry.top}px`, maxWidth: 'none' });
}
