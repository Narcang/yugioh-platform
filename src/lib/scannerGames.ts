import games from './scanner-games.json';

export type ScannerGame = keyof typeof games;
export const scannerGames = games;
export function isScannerGame(value: string): value is ScannerGame {
 return Object.hasOwn(games, value);
}

export function scannerGameForRoom(gameType: string): ScannerGame | null {
 const aliases: Record<string, ScannerGame> = {
  Yugioh: 'yugioh', Pokemon: 'pokemon', Magic: 'magic', 'Magic: The Gathering': 'magic',
  'One Piece': 'onepiece', OnePiece: 'onepiece', 'Dragon Ball': 'dragonball', Riftbound: 'riftbound',
 };
 return aliases[gameType] ?? null;
}

export function scannerImageUrl(game: ScannerGame, imageId: string): string {
 const id = encodeURIComponent(imageId);
 if (game === 'yugioh') return `/api/scanner/image/${id}`;
 if (game === 'pokemon') return `/api/scanner/pokemon-image/${id}`;
 return `/api/scanner/catalog-image/${game}/${id}`;
}

export interface ScannerCandidate {
 id: string;
 artId: string;
 identity?: string;
 name: string;
 inliers: number;
 ratio: number;
 setName?: string;
 number?: string;
}

export interface ScannerVideoSource {
 id: string;
 name: string;
 stream: MediaStream | null;
 rotation: number;
}
