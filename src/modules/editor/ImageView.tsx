import { useCallback, useEffect, useRef, useState, type WheelEvent } from 'react';
import { fsService } from '../../services/fs';
import { toIpcError } from '../../services/ipc';
import { imageMime, imageType } from './imageFiles';
import { useEditorStore } from './editorStore';

const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5, 8, 10, 15, 20];

type Zoom = 'fit' | number;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Image viewer for an editor tab (VS Code's image preview): the image centred on a checkerboard,
 * shown to fit (never upscaled); click or ⌘-scroll to zoom, controls and file details below.
 */
export function ImageView({ path }: { path: string }) {
  const revision = useEditorStore((s) => s.meta[path]?.revision ?? 0);
  const [url, setUrl] = useState<string | null>(null);
  const [bytes, setBytes] = useState(0);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<Zoom>('fit');
  const [fitScale, setFitScale] = useState(1);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    setError(null);
    fsService.readImage(path).then(
      (data) => {
        if (!alive) return;
        made = URL.createObjectURL(new Blob([data], { type: imageMime(path) }));
        setBytes(data.byteLength);
        setUrl(made);
      },
      (e: unknown) => alive && setError(toIpcError(e).message),
    );
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path, revision]);

  // Scale that fits the image in the view (at most 100%: small images stay sharp at their size).
  const measure = useCallback(() => {
    const el = box.current;
    if (!el || !size) return;
    const pad = 48;
    setFitScale(Math.min(1, (el.clientWidth - pad) / size.w, (el.clientHeight - pad) / size.h));
  }, [size]);
  useEffect(() => {
    measure();
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  const scale = zoom === 'fit' ? fitScale : zoom;
  const step = (dir: 1 | -1): void => {
    const next = dir > 0 ? ZOOM_STEPS.find((z) => z > scale + 1e-6) : [...ZOOM_STEPS].reverse().find((z) => z < scale - 1e-6);
    setZoom(next ?? (dir > 0 ? ZOOM_STEPS[ZOOM_STEPS.length - 1]! : ZOOM_STEPS[0]!));
  };
  const onWheel = (e: WheelEvent<HTMLDivElement>): void => {
    if (!e.metaKey && !e.ctrlKey) return;
    e.preventDefault();
    step(e.deltaY < 0 ? 1 : -1);
  };

  if (error) {
    return (
      <div className="image-view image-view--error">
        <p>
          <strong>Cannot show this image.</strong>
          <span className="muted">{error}</span>
        </p>
      </div>
    );
  }

  const w = size ? Math.max(1, Math.round(size.w * scale)) : undefined;
  const h = size ? Math.max(1, Math.round(size.h * scale)) : undefined;
  return (
    <div className="image-view" role="region" aria-label={`Image ${path.slice(path.lastIndexOf('/') + 1)}`}>
      <div className={`image-view__stage ${zoom === 'fit' ? 'is-fit' : ''}`} ref={box} onWheel={onWheel}>
        {url ? (
          <img
            className={`image-view__img ${scale >= 3 ? 'is-pixelated' : ''}`}
            src={url}
            alt=""
            draggable={false}
            width={w}
            height={h}
            style={size ? undefined : { visibility: 'hidden' }}
            onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setError('The file is not an image this viewer can show.')}
            onClick={(e) => (e.altKey ? step(-1) : zoom === 'fit' && fitScale < 1 ? setZoom(1) : step(1))}
          />
        ) : null}
      </div>
      <div className="image-view__bar">
        <span className="image-view__info">
          {imageType(path)}
          {size ? <span>{`${size.w} × ${size.h}`}</span> : null}
          {bytes ? <span>{formatBytes(bytes)}</span> : null}
        </span>
        <span className="image-view__zoom">
          <button type="button" className="image-view__btn image-view__btn--out" title="Zoom Out (⌘-scroll)" aria-label="Zoom out" onClick={() => step(-1)} />
          <span className="image-view__pct" aria-live="polite">
            {Math.round(scale * 100)}%
          </span>
          <button type="button" className="image-view__btn image-view__btn--in" title="Zoom In (⌘-scroll)" aria-label="Zoom in" onClick={() => step(1)} />
          <button type="button" className={`image-view__text-btn ${zoom === 'fit' ? 'is-on' : ''}`} title="Fit to the view" onClick={() => setZoom('fit')}>
            Fit
          </button>
          <button type="button" className={`image-view__text-btn ${zoom === 1 ? 'is-on' : ''}`} title="Actual size" onClick={() => setZoom(1)}>
            1:1
          </button>
        </span>
      </div>
    </div>
  );
}
