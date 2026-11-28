import { React, h, Dialog, DialogPortal, DialogContent, DialogTitle, DialogDescription, Button, Input, Select } from './axhub-native-ui.js';
import { applyFraming, normalizeFraming, frameGeometry } from './media-framing.js';
const { useState, useRef, useEffect } = React;
export function MediaFramingDialog({ value, tr, onSave, onClose }) {
  const [draft, setDraft] = useState(() => normalizeFraming(value)), [aspect, setAspect] = useState(() => `${window.innerWidth}/${window.innerHeight}`);
  const container = useRef(null), media = useRef(null), drag = useRef(null);
  const reframe = () => { if (media.current && container.current) applyFraming(media.current, container.current, draft); };
  useEffect(() => { reframe(); const observer = new ResizeObserver(reframe); if (container.current) observer.observe(container.current); return () => observer.disconnect(); }, [draft]);
  useEffect(() => { const resize = () => setAspect(`${window.innerWidth}/${window.innerHeight}`); window.addEventListener('resize',resize); return () => window.removeEventListener('resize',resize); }, []);
  const zoom = scale => setDraft(current => normalizeFraming({ ...current, scale }));
  return h(Dialog, { open: true, onOpenChange: open => { if (!open) onClose(); } },
    h(DialogPortal, { container: document.body }, h(DialogContent, { className: 'axhub-media-dialog', 'aria-describedby': undefined },
      h(DialogTitle, null, tr('framingTitle')),
      h(DialogDescription, null, tr('framingHint')),
      h('div', { ref: container, className: 'axhub-framing-preview', style: { aspectRatio: aspect },
        onWheel: event => { event.preventDefault(); zoom(draft.scale-event.deltaY*.001); },
        onPointerDown: event => { event.currentTarget.setPointerCapture(event.pointerId); drag.current = { x: event.clientX, y: event.clientY, ...draft }; },
        onPointerUp: () => { drag.current = null; }, onPointerCancel: () => { drag.current = null; },
        onPointerMove: event => {
          if (!drag.current || !media.current) return;
          const rect = event.currentTarget.getBoundingClientRect(), element = media.current;
          const geometry = frameGeometry(rect.width, rect.height, element.videoWidth || element.naturalWidth, element.videoHeight || element.naturalHeight, draft);
          if (!geometry) return;
          setDraft(current => normalizeFraming({ ...current,
            offsetX: drag.current.offsetX + 2*(event.clientX-drag.current.x)/Math.max(1,Math.abs(geometry.width-rect.width)),
            offsetY: drag.current.offsetY + 2*(event.clientY-drag.current.y)/Math.max(1,Math.abs(geometry.height-rect.height)) }));
        } },
        h(value.source_type === 'video' || /\.(mp4|webm|mov)$/i.test(value.source_path) ? 'video' : 'img', {
          ref: media, src: value.media_url, muted: true, autoPlay: true, loop: true, playsInline: true, draggable: false,
          onLoad: reframe, onLoadedMetadata: reframe, alt: '', style: { pointerEvents: 'none' } }),
        h('div', { className: 'axhub-framing-sidebar' })),
      h(Select, { value: draft.fit, options: [{ value: 'cover', label: tr('framingCover') },{ value: 'contain', label: tr('framingContain') }],
        renderLabel: value => tr(value === 'cover' ? 'framingCover' : 'framingContain'), onChange: fit => setDraft(current => ({ ...current, fit })) }),
      h(Input, { type: 'range', min: 100, max: 300, value: draft.scale*100, 'aria-label': tr('framingZoom'), onChange: event => zoom(Number(event.target.value)/100) }),
      h('span', null, `${Math.round(draft.scale*100)}%`),
      h('div', { className: 'flex gap-2' },
        h(Button, { onClick: () => setDraft(normalizeFraming()), color: 'secondary' }, tr('framingReset')),
        h(Button, { onClick: onClose, color: 'secondary' }, tr('cancel')),
        h(Button, { onClick: () => onSave(draft), color: 'primary' }, tr('save'))))));
}
