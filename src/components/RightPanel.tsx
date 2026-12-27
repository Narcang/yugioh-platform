import React, { useState, useEffect, useRef } from 'react';
import { useLayout } from '@/context/LayoutContext';
import { useLocale } from '@/context/LocaleContext';
import CardSearchInput, { CardSearchResult } from './CardSearchInput';
import TableCardScanner from './TableCardScanner';
import { scannerGameForRoom, type ScannerVideoSource } from '@/lib/scannerGames';
import { scannerMessages } from '@/lib/scannerMessages';

interface RightPanelProps {
    remoteStream?: MediaStream | null;
    scannerSources?: ScannerVideoSource[];
    onDeclareCard?: (card: CardData) => void;
    lastReceivedCard?: CardData | null;
    dataChannelState?: string;
    iceConnectionState?: string;
    connectionLogs?: string[];
    sendPing?: () => void;
    reconnect?: () => void;
}

interface CardData {
    id: string; // unique scan id
    name: string;
    desc: string;
    image_url: string;
    image_url_small: string;
    timestamp: number;
    // Optional extras for other games
    gameType?: string;
    cardId?: string;
    roomId?: string | null;
}

const RightPanel: React.FC<RightPanelProps> = ({ remoteStream, scannerSources = [], onDeclareCard, lastReceivedCard, dataChannelState, iceConnectionState, connectionLogs, sendPing }) => {
    const { gameType, currentRoomId, isCardPanelOpen, setIsCardPanelOpen, inspectedCard, setInspectedCard } = useLayout();
    const { t, locale } = useLocale();
    const scannerGame = scannerGameForRoom(gameType);
    const messages = scannerMessages[locale];
    const scope = `${currentRoomId}:${gameType}`;
    const declarationScope = useRef<string | null>(scope);
    useEffect(() => {
        declarationScope.current = scope;
        return () => { declarationScope.current = null; };
    }, [scope]);

    // DEBUG: Log gameType on mount and changes
    useEffect(() => {
        console.log('[RightPanel] Current gameType:', gameType);
    }, [gameType]);

    const [activeTab, setActiveTab] = useState<'cards' | 'log'>('cards');
    const [scannedCards, setScannedCards] = useState<CardData[]>([]);
    const [zoomedCard, setZoomedCard] = useState<CardData | null>(null);

    const displayedTab = inspectedCard ? 'cards' : activeTab;

    const featuredCard = inspectedCard
        ? {
              id: inspectedCard.instanceId,
              name: inspectedCard.name,
              desc: '',
              image_url: inspectedCard.imageUrl,
              image_url_small: inspectedCard.imageUrl,
          }
        : scannedCards[0] ?? null;

    // Sync: Listen for incoming cards
    /* eslint-disable react-hooks/set-state-in-effect -- Each discrete WebRTC receipt appends to the local play history. */
    useEffect(() => {
        if (lastReceivedCard) {
            if (lastReceivedCard.roomId && lastReceivedCard.roomId !== currentRoomId) return;
            if (lastReceivedCard.gameType && scannerGameForRoom(lastReceivedCard.gameType) !== scannerGame) return;
            setInspectedCard(null);
            setScannedCards(prev => {
                if (prev.length > 0 && prev[0].timestamp === lastReceivedCard.timestamp && prev[0].name === lastReceivedCard.name) {
                    return prev;
                }
                return [lastReceivedCard, ...prev];
            });
            setActiveTab('cards');
        }
    }, [lastReceivedCard, setInspectedCard, currentRoomId, scannerGame]);
    /* eslint-enable react-hooks/set-state-in-effect */

    // Handle "Declare" (Clicking a result)
    const handleDeclareCard = async (result: CardSearchResult) => {
        const requestScope = scope;
        setInspectedCard(null);
        setActiveTab('cards');
        const newCard: CardData = {
            id: crypto.randomUUID(), cardId: String(result.id), roomId: currentRoomId,
            gameType: gameType || 'Yugioh', name: result.name,
            desc: result.desc || result.oracle_text || result.text || messages.details,
            image_url: result.image_large || result.image_url,
            image_url_small: result.image_url, timestamp: Date.now(),
        };
        setScannedCards(prev => [newCard, ...prev]);
        let declaredCard = newCard;

        // Only legacy Yu-Gi-Oh search rows may need an effects lookup. Other games
        // and visual matches already have an image and must not query that API.
        if (scannerGame === 'yugioh' && !result.desc) {
            const fetchDetails = async (language?: string) => {
                const url = new URL('https://db.ygoprodeck.com/api/v7/cardinfo.php');
                url.searchParams.set('id', String(result.id));
                if (language) url.searchParams.set('language', language);
                const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
                if (!response.ok) throw Error('Card details unavailable');
                return response.json();
            };
            try {
                let data;
                if (locale !== 'en') {
                    try { data = await fetchDetails(locale); } catch { /* Use the default language. */ }
                }
                if (!data?.data?.length) data = await fetchDetails();
                declaredCard = { ...newCard, desc: data?.data?.[0]?.desc || messages.details };
            } catch { /* Recognition/search remains usable when details are unavailable. */ }
            if (declarationScope.current !== requestScope) return;
            setScannedCards(prev => prev.map(card => card.id === newCard.id ? declaredCard : card));
        }
        if (declarationScope.current === requestScope) onDeclareCard?.(declaredCard);
    };

    return (
        <aside className={`right-panel ${isCardPanelOpen ? 'open' : ''}`}>
            {/* Grab bar: only rendered as a sheet handle on mobile */}
            <button
                className="sheet-handle"
                onClick={() => setIsCardPanelOpen(false)}
                aria-label="Chiudi il pannello carte"
            />

            {/* Tab Header */}
            <div className="panel-tabs">
                <button
                    className={`panel-tab ${displayedTab === 'cards' ? 'active' : ''}`}
                    onClick={() => setActiveTab('cards')}
                >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M2 17l10 5 10-5M2 12l10 5 10-5M2 7l10 5 10-5" /></svg>
                    Carte
                </button>
                <button
                    className={`panel-tab ${displayedTab === 'log' ? 'active' : ''}`}
                    onClick={() => { setInspectedCard(null); setActiveTab('log'); }}
                >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>
                    Logs
                </button>
            </div>

            {/* SEARCH / DECLARE SECTION */}
            <div className="search-section">
                <CardSearchInput
                    gameType={gameType || 'Yugioh'}
                    onSelect={handleDeclareCard}
                    autoFocus
                />
            </div>

            {/* Content Area */}
            <div className="panel-content">
                {displayedTab === 'cards' ? (
                    <div className="cards-view">

                        {scannerGame && <TableCardScanner game={scannerGame} sources={scannerSources} onDeclare={handleDeclareCard} />}

                        {/* Latest Card */}
                        {featuredCard && (
                            <div className="latest-card-section">
                                <h4 className="section-title">{inspectedCard ? t.play.inView : 'IN GIOCO (ULTIMA)'}</h4>
                                <div
                                    className="card-display-large"
                                    onClick={() => setZoomedCard({
                                        ...featuredCard,
                                        timestamp: Date.now(),
                                    })}
                                >
                                    <img src={featuredCard.image_url} alt={featuredCard.name} />
                                    <div className="card-name-overlay">{featuredCard.name}</div>
                                </div>

                                {featuredCard.desc ? (
                                    <div className="active-card-desc">
                                        {featuredCard.desc}
                                    </div>
                                ) : null}
                            </div>
                        )}

                        <div className="separator-line"></div>

                        {/* History */}
                        <div className="history-section">
                            <h4 className="section-title">STORICO GIOCATE</h4>
                            <div className="history-list">
                                {(inspectedCard ? scannedCards : scannedCards.slice(1)).map(card => (
                                    <div
                                        key={card.id}
                                        className="history-item"
                                        onClick={() => setZoomedCard(card)}
                                    >
                                        <img src={card.image_url_small} alt={card.name} className="history-thumb" />
                                        <div className="history-info">
                                            <div className="history-name">{card.name}</div>
                                            <div className="history-time">{new Date(card.timestamp).toLocaleTimeString()}</div>
                                        </div>
                                    </div>
                                ))}
                                {(inspectedCard ? scannedCards.length === 0 : scannedCards.length <= 1) && (
                                    <div className="empty-history">Nessuna carta giocata</div>
                                )}
                            </div>
                        </div>

                    </div>
                ) : (
                    <div className="log-view">
                        <div className="debug-log-container" style={{ padding: '10px', fontSize: '11px', fontFamily: 'monospace', color: '#888', height: '100%', overflowY: 'auto' }}>
                            <div style={{ marginBottom: '10px', color: '#FCD34D' }}>DEBUG STATUS</div>
                            <div style={{ wordBreak: 'break-all', fontSize: '10px', marginBottom: '5px' }}>
                                Room: <span style={{ color: '#fff' }}>{currentRoomId}</span>
                            </div>
                            <button
                                onClick={sendPing}
                                style={{ background: '#333', color: 'white', border: '1px solid #555', padding: '2px 6px', fontSize: '10px', cursor: 'pointer', marginBottom: '5px' }}
                            >
                                SEND SIGNAL PING
                            </button>
                            <div>Stream: {remoteStream ? "ACTIVE" : "NO STREAM"}</div>
                            <div>ICE State: {iceConnectionState || "unknown"}</div>
                            <div>DataChannel: {dataChannelState || "CLOSED"}</div>
                            <div style={{ marginTop: '10px', borderTop: '1px solid #333', paddingTop: '5px' }}>CONNECTION LOG:</div>
                            {connectionLogs && connectionLogs.map((log, i) => (
                                <div key={i} style={{ marginBottom: '2px', color: log.includes('Error') ? '#EF4444' : '#ccc' }}>{log}</div>
                            ))}
                            <div style={{ marginTop: '10px', borderTop: '1px solid #333', paddingTop: '5px' }}>GAME LOG:</div>
                            {scannedCards.map(c => (
                                <div key={c.id + "-log"}>[{new Date(c.timestamp).toLocaleTimeString()}] Rx: {c.name}</div>
                            ))}
                        </div>
                    </div>
                )}
            </div>

            {/* Zoom Modal */}
            {zoomedCard && (
                <div className="card-zoom-modal" onClick={() => setZoomedCard(null)}>
                    <div className="modal-content" onClick={e => e.stopPropagation()}>
                        <button className="close-btn" onClick={() => setZoomedCard(null)}>✕</button>
                        <div className="modal-body">
                            <img src={zoomedCard.image_url} alt={zoomedCard.name} className="zoomed-image" />
                            <div className="zoomed-details">
                                <h2>{zoomedCard.name}</h2>
                                <p className="card-desc">{zoomedCard.desc || "Caricamento effetto..."}</p>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            <style jsx>{`
                .active-card-desc {
                    padding: 10px;
                    font-size: 13px;
                    color: #ddd;
                    background: #222;
                    border: 1px solid #333;
                    border-radius: 4px;
                    max-height: 200px;
                    overflow-y: auto;
                    white-space: pre-wrap;
                    margin-top: 10px;
                    line-height: 1.4;
                    box-shadow: inset 0 0 5px rgba(0,0,0,0.5);
                }
                .search-section {
                    padding: 10px;
                    border-bottom: 1px solid var(--border-color);
                    display: flex;
                    flex-direction: column;
                    gap: 10px;
                    position: relative;
                }
                .cards-view { overflow-y: auto; min-height: 0; }
                .latest-card-section, .history-section { flex-shrink: 0; }
                .section-title {
                    font-size: 11px;
                    color: var(--text-muted);
                    margin: 10px 0 5px 0;
                    letter-spacing: 1px;
                    font-weight: bold;
                }
                .card-display-large {
                    width: 100%;
                    max-width: 180px; /* STRICT LIMIT */
                    margin: 0 auto;
                    aspect-ratio: 0.65;
                    border-radius: 6px;
                    overflow: hidden;
                    position: relative;
                    cursor: pointer;
                    border: 2px solid #FCD34D;
                    box-shadow: 0 0 10px rgba(252, 211, 77, 0.2);
                    background: #222;
                }
                .card-display-large img {
                    width: 100%;
                    height: 100%;
                    object-fit: contain; /* Ensure full art visible */
                }
                .card-name-overlay {
                    position: absolute;
                    bottom: 0;
                    left: 0;
                    right: 0;
                    background: rgba(0,0,0,0.85);
                    color: white;
                    padding: 8px;
                    font-size: 14px;
                    text-align: center;
                    font-weight: bold;
                    border-top: 1px solid #444;
                }
                .separator-line {
                    height: 1px;
                    background: var(--border-color);
                    margin: 20px 0;
                }
                .history-list {
                    display: flex;
                    flex-direction: column;
                    gap: 8px;
                }
                .history-item {
                    display: flex;
                    gap: 10px;
                    padding: 8px;
                    background: var(--bg-secondary);
                    border-radius: 6px;
                    cursor: pointer;
                    transition: background 0.2s;
                    border: 1px solid transparent;
                }
                .history-item:hover {
                    background: var(--bg-hover);
                    border-color: #555;
                }
                .history-thumb {
                    width: 40px;
                    height: 58px;
                    object-fit: cover;
                    border-radius: 4px;
                }
                .history-info {
                    display: flex;
                    flex-direction: column;
                    justify-content: center;
                }
                .history-name {
                    font-weight: bold;
                    font-size: 13px;
                }
                .history-time {
                    font-size: 11px;
                    color: var(--text-muted);
                }
                .empty-history {
                    font-size: 12px;
                    color: var(--text-muted);
                    font-style: italic;
                    text-align: center;
                    padding: 10px;
                }

                /* Modal Styles */
                .card-zoom-modal {
                    position: fixed;
                    top: 0;
                    left: 0;
                    width: 100vw;
                    height: 100vh;
                    background: rgba(0,0,0,0.85);
                    z-index: 9999;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    backdrop-filter: blur(5px);
                }
                .modal-content {
                    background: #1a1a1a;
                    width: 90%;
                    max-width: 800px;
                    height: 80vh;
                    border-radius: 12px;
                    position: relative;
                    display: flex;
                    overflow: hidden;
                    box-shadow: 0 20px 50px rgba(0,0,0,0.5);
                    border: 1px solid #333;
                }
                .close-btn {
                    position: absolute;
                    top: 10px;
                    right: 15px;
                    background: none;
                    border: none;
                    color: white;
                    font-size: 24px;
                    cursor: pointer;
                    z-index: 10;
                }
                .modal-body {
                    display: flex;
                    width: 100%;
                    height: 100%;
                }
                .zoomed-image {
                    height: 100%;
                    width: auto;
                    max-width: 55%;
                    object-fit: contain;
                    background: #0d0d0d;
                }
                .zoomed-details {
                    padding: 30px;
                    flex: 1;
                    overflow-y: auto;
                    display: flex;
                    flex-direction: column;
                    background: #1a1a1a;
                }
                .zoomed-details h2 {
                    margin-top: 0;
                    color: #ffd700;
                    font-family: 'Times New Roman', serif;
                    font-size: 32px;
                    border-bottom: 2px solid #333;
                    padding-bottom: 15px;
                    margin-bottom: 20px;
                }
                .card-desc {
                    font-size: 16px;
                    line-height: 1.6;
                    color: #e0e0e0;
                    white-space: pre-wrap;
                }

                @media (max-width: 768px) {
                    .modal-content {
                        flex-direction: column;
                        height: 90vh;
                    }
                    .zoomed-image {
                        max-width: 100%;
                        height: 50%;
                    }
                    .zoomed-details {
                        height: 50%;
                        padding: 20px;
                    }
                }
            `}</style>
        </aside>
    );
};

export default RightPanel;
