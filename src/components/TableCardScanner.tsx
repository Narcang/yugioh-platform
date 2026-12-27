'use client';
import { useEffect, useRef, useState } from 'react';
import { useLocale } from '@/context/LocaleContext';
import { scannerMessages, type ScannerMessages } from '@/lib/scannerMessages';
import { scannerImageUrl, type ScannerCandidate, type ScannerGame, type ScannerVideoSource } from '@/lib/scannerGames';
import type { CardSearchResult } from './CardSearchInput';
import RecognizedCardPreview from './RecognizedCardPreview';
import styles from './TableCardScanner.module.css';

type Phase = 'loading' | 'ready' | 'verifying' | 'confirming' | 'recognized' | 'unavailable' | 'error';

/** Observes a stream owned by the table. It never requests a camera or stops its tracks. */
function RecognitionSession({ game, source, messages, onDeclare }: {
 game: ScannerGame;
 source: ScannerVideoSource & { stream: MediaStream };
 messages: ScannerMessages;
 onDeclare: (card: CardSearchResult) => void;
}) {
 const video = useRef<HTMLVideoElement>(null);
 const [phase, setPhase] = useState<Phase>('loading');
 const [confirmed, setConfirmed] = useState<ScannerCandidate | null>(null);

 useEffect(() => {
  const element = video.current;
  const track = source.stream.getVideoTracks()[0];
  if (!element || !track) return;
  let disposed = false, busy = false, ready = false;
  let pending = { identity: '', count: 0 };
  const worker = new Worker('/scanner/worker.js');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const available = () => track.readyState === 'live' && track.enabled && !track.muted;
  const reset = () => { pending = { identity: '', count: 0 }; setConfirmed(null); };
  const mediaChanged = () => {
   reset();
   setPhase(available() ? (ready ? 'ready' : 'loading') : 'unavailable');
  };
  const visibilityChanged = () => { reset(); };
  element.srcObject = source.stream;
  void element.play().catch(() => { if (!disposed) setPhase('unavailable'); });
  track.addEventListener('ended', mediaChanged);
  track.addEventListener('mute', mediaChanged);
  track.addEventListener('unmute', mediaChanged);
  document.addEventListener('visibilitychange', visibilityChanged);

  worker.onmessage = ({ data }) => {
   if (disposed) return;
   if (data.type === 'ready') { ready = true; setPhase(available() ? 'ready' : 'unavailable'); return; }
   if (data.type === 'progress') { if (available()) setPhase('verifying'); return; }
   busy = false;
   if (data.type === 'error') { reset(); setPhase('error'); return; }
   if (data.type !== 'result') return;
   if (!available() || document.visibilityState === 'hidden') { reset(); setPhase('unavailable'); return; }
   if (!data.match || !data.candidate) { reset(); setPhase('ready'); return; }
   const candidate: ScannerCandidate = data.candidate;
   const identity = candidate.identity || candidate.id;
   pending = { identity, count: pending.identity === identity ? pending.count + 1 : 1 };
   if (pending.count < 2) { setConfirmed(null); setPhase('confirming'); return; }
   setConfirmed(candidate); setPhase('recognized');
  };
  worker.onerror = () => { if (disposed) return; ready = false; busy = false; reset(); setPhase('error'); };
  worker.postMessage({ type: 'init', game });

  const timer = window.setInterval(() => {
   if (!ready || busy || disposed || document.visibilityState === 'hidden') return;
   if (!available()) { reset(); setPhase('unavailable'); return; }
   if (!context || element.readyState < 2 || !element.videoWidth || !element.videoHeight) return;
   const angle = ((source.rotation % 360) + 360) % 360;
   const width = Math.min(800, element.videoWidth);
   const height = Math.round(element.videoHeight * width / element.videoWidth);
   const sideways = angle === 90 || angle === 270;
   canvas.width = sideways ? height : width; canvas.height = sideways ? width : height;
   try {
    context.save(); context.translate(canvas.width / 2, canvas.height / 2); context.rotate(angle * Math.PI / 180);
    context.drawImage(element, -width / 2, -height / 2, width, height); context.restore();
    busy = true;
    worker.postMessage({ type: 'scan', image: context.getImageData(0, 0, canvas.width, canvas.height) });
   } catch { busy = false; reset(); setPhase('unavailable'); }
  }, 400);

  return () => {
   disposed = true; window.clearInterval(timer); worker.terminate();
   track.removeEventListener('ended', mediaChanged); track.removeEventListener('mute', mediaChanged); track.removeEventListener('unmute', mediaChanged);
   document.removeEventListener('visibilitychange', visibilityChanged);
   element.srcObject = null;
  };
 }, [game, source.stream, source.rotation, messages]);

 const status = phase === 'unavailable' ? messages.noVideo : messages[phase];
 const imageId = confirmed && (game === 'yugioh' ? confirmed.artId : confirmed.id);
 return <>
  <video ref={video} autoPlay muted playsInline hidden />
  <p role="status" aria-live="polite" className={styles.status}>{status}</p>
  {confirmed && imageId && <div className={styles.result}>
   <h4>{confirmed.name}</h4>
   <RecognizedCardPreview key={`${game}:${imageId}`} game={game} artId={imageId} name={confirmed.name} messages={messages} />
   <p className={styles.note}>{messages.note}</p>
   <button type="button" className={styles.declare} onClick={() => onDeclare({
    id: confirmed.id, name: confirmed.name, image_url: scannerImageUrl(game, imageId), desc: messages.details,
   })}>{messages.declare}</button>
  </div>}
 </>;
}

export default function TableCardScanner({ game, sources, onDeclare }: {
 game: ScannerGame;
 sources: ScannerVideoSource[];
 onDeclare: (card: CardSearchResult) => void;
}) {
 const { locale } = useLocale();
 const messages = scannerMessages[locale];
 const [enabled, setEnabled] = useState(false);
 const [sourceId, setSourceId] = useState('self');
 const source = sources.find(item => item.id === sourceId);
 const hasVideo = !!source?.stream?.getVideoTracks().some(track => track.readyState === 'live');
 return <section className={styles.root} aria-label={messages.title}>
  <div className={styles.header}><h3>{messages.title}</h3>
   <button type="button" aria-pressed={enabled} onClick={() => setEnabled(value => !value)}>{enabled ? messages.stop : messages.start}</button>
  </div>
  {enabled && <>
   <label className={styles.source}>{messages.source}
    <select value={sourceId} onChange={event => setSourceId(event.target.value)}>
     {!source && <option value={sourceId}>{messages.unavailable}</option>}
     {sources.map(item => <option key={item.id} value={item.id}>{item.id === 'self' ? messages.self : item.name}</option>)}
    </select>
   </label>
   <p className={styles.note}>{messages.hint}</p>
   {source?.stream && hasVideo ? <RecognitionSession
    key={`${game}:${source.id}:${source.stream.id}:${source.rotation}:${locale}`}
    game={game} source={{ ...source, stream: source.stream }} messages={messages} onDeclare={onDeclare}
   /> : <p role="status" className={styles.status}>{messages.noVideo}</p>}
  </>}
 </section>;
}
