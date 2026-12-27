'use client';
import Image from 'next/image';
import { useState } from 'react';
import styles from './RecognizedCardPreview.module.css';
import { scannerImageUrl, type ScannerGame } from '@/lib/scannerGames';
import { scannerMessages, type ScannerMessages } from '@/lib/scannerMessages';

/** Mount with key={artId} so loading/error state resets when the artwork changes. */
export default function RecognizedCardPreview({ artId, name, game='yugioh', messages=scannerMessages.it }: { artId: string; name: string; game?: ScannerGame; messages?: ScannerMessages }) {
 const [loaded, setLoaded] = useState(false);
 const [failed, setFailed] = useState(false);
 const [aspectRatio, setAspectRatio] = useState(421 / 614);
 const src = scannerImageUrl(game, artId);
 return <figure className={styles.figure}>
  <div className={styles.frame} style={{ aspectRatio }}>
   {!loaded && !failed && <p className={styles.message} role="status">{messages.previewLoading}</p>}
   {failed ? <p className={styles.message}>{messages.previewFailed}</p> :
    <a href={src} target="_blank" rel="noopener noreferrer" aria-label={`${messages.previewOpen} ${name}`}>
     <Image src={src} alt={`${messages.previewAlt} ${name}`} width={421} height={614} unoptimized
      className={loaded ? styles.image : styles.loading} onLoad={event => { const image=event.currentTarget; if(image.naturalHeight)setAspectRatio(image.naturalWidth/image.naturalHeight);setLoaded(true); }} onError={() => setFailed(true)} />
    </a>}
  </div>
  <figcaption>{messages.previewCaption}</figcaption>
 </figure>;
}
