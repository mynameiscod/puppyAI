import type { AdRow } from '@puppy/shared';
import { useEffect, useState } from 'react';
import { Button, Modal } from 'react-bootstrap';
import { errorText, http } from '../lib/api';

type Preview = { url: string; width: number; height: number };

/** Meta's own preview of the ad, shown inside Puppy. It plays videos the way people see them in their feed. */
export function AdPreview({ ad, onClose }: { ad: AdRow | null; onClose: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!ad) return;
    let live = true;
    setPreview(null);
    setError('');
    // The link from Meta works for a short time only, so it is asked for on every open.
    http.get<Preview>('/ad-preview', { params: { ad: ad.key } })
      .then((r) => { if (live) setPreview(r.data); }, (e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [ad]);

  // Meta's suggested height cuts off tall phone videos, so the frame is made taller, within the screen.
  const width = preview ? Math.min(preview.width, window.innerWidth - 64) : 0;
  const height = preview ? Math.round(Math.min(window.innerHeight * 0.75, Math.max(preview.height, ad?.kind === 'video' ? 820 : 620))) : 0;
  return (
    <Modal show={!!ad} onHide={onClose} centered size="lg" contentClassName="preview-modal">
      <Modal.Header closeButton><Modal.Title as="h2" className="h5 mb-0">{ad?.name}</Modal.Title></Modal.Header>
      <Modal.Body>
        <div className="preview-box">
          {error ? <div className="text-center"><p role="alert">{error}</p><Button variant="outline-secondary" onClick={onClose}>Close</Button></div>
            : !preview ? <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading the preview</span></div>
            : <iframe title={`Preview of ${ad?.name}`} src={preview.url} width={width} height={height} sandbox="allow-scripts allow-same-origin allow-popups" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowFullScreen referrerPolicy="no-referrer" />}
        </div>
        <p className="note mb-0">This is Meta's own preview of your ad, shown inside Puppy. {ad?.kind === 'video' ? 'Press play in the preview to watch the video.' : ''}</p>
      </Modal.Body>
    </Modal>
  );
}
