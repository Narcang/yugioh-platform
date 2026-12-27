"use client";
import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { RealtimeChannel } from '@supabase/supabase-js';
import { MatchMode, PlayMode, TeamId, autoTeamFor, buildTurnOrder } from '@/lib/gameConfig';
import type { BoardCard, PublicBoardView } from '@/lib/digitalBoard';
import type { TableToken } from '@/lib/tokens';
import type { DiceRoll } from '@/lib/dice';
import { FALLBACK_RTC_CONFIGURATION, readRtcConfiguration } from '@/lib/rtcConfiguration';



export interface RemotePeer {
    id: string;
    username: string;
    stream: MediaStream | null;
    lifePoints: number | null;
    team: TeamId | null;
    /** Quarter turns this peer applied to their own camera */
    rotation: number;
    playMode: PlayMode;
    field: BoardCard[];
    graveyard: BoardCard[];
    exile: BoardCard[];
    libraryCount: number;
    handCount: number;
    tokens: TableToken[];
}

interface PeerMeta {
    username: string;
    /** True when this client is responsible for creating offers to that peer */
    isOfferer: boolean;
}

interface PresencePayload {
    username: string;
    team?: TeamId;
    rotation?: number;
    playMode?: PlayMode;
    revision?: number;
}

/**
 * Full-mesh WebRTC for 2-4 players.
 *
 * Each client keeps one RTCPeerConnection per remote peer. Supabase Realtime
 * provides presence (who is in the room) and signaling. Every signaling message
 * carries `from`/`to` so peers ignore traffic that is not addressed to them.
 * For each pair the client with the lexicographically smaller id is the offerer,
 * which avoids glare without needing perfect negotiation.
 */
export const useWebRTC = (
    roomId: string | null,
    localStream: MediaStream | null,
    username: string = 'User',
    matchMode: MatchMode = 'ffa',
    videoRotation: number = 0,
    playMode: PlayMode = 'physical',
) => {
    const [peers, setPeers] = useState<RemotePeer[]>([]);
    const [isConnected, setIsConnected] = useState(false);
    const [rtcConfiguration, setRtcConfiguration] = useState<RTCConfiguration | null>(null);

    useEffect(() => {
        if (!roomId || rtcConfiguration) return;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        let disposed = false;
        void fetch('/api/rtc-config', { method: 'POST', signal: controller.signal, cache: 'no-store' })
            .then(response => {
                if (!response.ok) throw new Error('RTC configuration unavailable');
                return response.json();
            })
            .then(value => {
                if (!disposed) setRtcConfiguration(readRtcConfiguration(value.iceServers));
            })
            .catch(() => {
                if (!disposed) setRtcConfiguration(FALLBACK_RTC_CONFIGURATION);
            })
            .finally(() => clearTimeout(timeout));
        return () => { disposed = true; clearTimeout(timeout); controller.abort(); };
    }, [roomId, rtcConfiguration]);

    const clientId = useRef(Math.random().toString(36).substring(2, 10));
    const channel = useRef<RealtimeChannel | null>(null);
    const isSubscribed = useRef(false);
    const publishMetadata = useRef<(() => void) | null>(null);

    const peerConnections = useRef<Map<string, RTCPeerConnection>>(new Map());
    const dataChannels = useRef<Map<string, RTCDataChannel>>(new Map());
    const peerMeta = useRef<Map<string, PeerMeta>>(new Map());
    const iceQueues = useRef<Map<string, RTCIceCandidate[]>>(new Map());
    const offersInProgress = useRef(new WeakSet<RTCPeerConnection>());

    const localStreamRef = useRef<MediaStream | null>(null);
    const usernameRef = useRef(username);
    usernameRef.current = username;
    /** Kept in refs so presence tracking on subscribe sees the current values */
    const teamRef = useRef<TeamId>('A');
    const rotationRef = useRef(videoRotation);
    rotationRef.current = videoRotation;
    const playModeRef = useRef(playMode);
    playModeRef.current = playMode;

    const [latestReceivedCard, setLatestReceivedCard] = useState<any | null>(null);
    const [latestReceivedPhase, setLatestReceivedPhase] = useState<string | null>(null);
    const [latestReceivedRoll, setLatestReceivedRoll] = useState<DiceRoll | null>(null);

    /** Player whose turn it is, kept in sync across the mesh */
    const [activePlayerId, setActivePlayerId] = useState<string | null>(null);
    /** null = follow the balanced default, otherwise the team the player picked */
    const [teamChoice, setTeamChoice] = useState<TeamId | null>(null);

    // DEBUG STATE
    const [dataChannelState, setDataChannelState] = useState<string>('closed');
    const [iceConnectionState, setIceConnectionState] = useState<string>('new');
    const [connectionLogs, setConnectionLogs] = useState<string[]>([]);

    const addLog = useCallback((msg: string) => {
        const log = `[${new Date().toLocaleTimeString()}] ${msg}`;
        console.log(log);
        setConnectionLogs(prev => [log, ...prev].slice(0, 50));
    }, []);

    // ─────────────────────────────────────────────────────────────────
    // Peer list helpers
    // ─────────────────────────────────────────────────────────────────
    const upsertPeer = useCallback((id: string, patch: Partial<RemotePeer>) => {
        setPeers(prev => {
            const idx = prev.findIndex(p => p.id === id);
            if (idx === -1) {
                return [...prev, {
                    id,
                    username: patch.username ?? 'Duelist',
                    stream: patch.stream ?? null,
                    lifePoints: patch.lifePoints ?? null,
                    team: patch.team ?? null,
                    rotation: patch.rotation ?? 0,
                    playMode: patch.playMode ?? 'physical',
                    field: patch.field ?? [],
                    graveyard: patch.graveyard ?? [],
                    exile: patch.exile ?? [],
                    libraryCount: patch.libraryCount ?? 0,
                    handCount: patch.handCount ?? 0,
                    tokens: patch.tokens ?? [],
                }];
            }
            const next = [...prev];
            next[idx] = { ...next[idx], ...patch };
            return next;
        });
    }, []);

    const removePeer = useCallback((id: string) => {
        peerConnections.current.get(id)?.close();
        peerConnections.current.delete(id);
        dataChannels.current.delete(id);
        peerMeta.current.delete(id);
        iceQueues.current.delete(id);
        setPeers(prev => prev.filter(p => p.id !== id));
    }, []);

    const signal = useCallback((event: string, payload: Record<string, unknown>) => {
        channel.current?.send({
            type: 'broadcast',
            event,
            payload: { ...payload, from: clientId.current },
        });
    }, []);

    // ─────────────────────────────────────────────────────────────────
    // Data channel handlers (per peer)
    // ─────────────────────────────────────────────────────────────────
    const setupDataChannel = useCallback((peerId: string, dc: RTCDataChannel) => {
        let keepalive: ReturnType<typeof setInterval> | null = null;

        dc.onopen = () => {
            addLog(`DataChannel open with ${peerId}`);
            setDataChannelState('open');
            keepalive = setInterval(() => {
                if (dc.readyState === 'open') {
                    try { dc.send(JSON.stringify({ type: 'ping', data: Date.now() })); } catch { }
                }
            }, 10000);
        };

        dc.onclose = () => {
            addLog(`DataChannel closed with ${peerId}`);
            if (keepalive) clearInterval(keepalive);
            const anyOpen = Array.from(dataChannels.current.values()).some(c => c.readyState === 'open');
            setDataChannelState(anyOpen ? 'open' : 'closed');
        };

        dc.onmessage = (msg) => {
            try {
                const parsed = JSON.parse(msg.data);
                switch (parsed.type) {
                    case 'ping':
                        return;
                    case 'card-declared':
                        setLatestReceivedCard(parsed.data);
                        break;
                    case 'lp-update':
                        upsertPeer(peerId, { lifePoints: parsed.data });
                        break;
                    case 'phase-update':
                        setLatestReceivedPhase(parsed.data);
                        break;
                    case 'turn-change':
                        setActivePlayerId(parsed.data);
                        break;
                    case 'board-update': {
                        const view = parsed.data as PublicBoardView;
                        upsertPeer(peerId, {
                            playMode: 'digital',
                            field: view.field ?? [],
                            graveyard: view.graveyard ?? [],
                            exile: view.exile ?? [],
                            libraryCount: view.libraryCount ?? 0,
                            handCount: view.handCount ?? 0,
                        });
                        break;
                    }
                    case 'tokens-update': {
                        upsertPeer(peerId, { tokens: Array.isArray(parsed.data) ? parsed.data : [] });
                        break;
                    }
                    case 'dice-roll': {
                        setLatestReceivedRoll(parsed.data as DiceRoll);
                        break;
                    }
                }
            } catch { }
        };

        dataChannels.current.set(peerId, dc);
    }, [addLog, upsertPeer]);

    // ─────────────────────────────────────────────────────────────────
    // Create / fetch a peer connection
    // ─────────────────────────────────────────────────────────────────
    const createOffer = useCallback(async (peerId: string, pc: RTCPeerConnection) => {
        // Presence, negotiationneeded and an explicit offer request can arrive
        // together. A second asynchronous createOffer can otherwise reorder SDP
        // media sections while the first offer is being installed.
        if (pc.signalingState !== 'stable' || offersInProgress.current.has(pc)) return;
        offersInProgress.current.add(pc);
        try {
            const offer = await pc.createOffer();
            if (peerConnections.current.get(peerId) !== pc || pc.signalingState !== 'stable') return;
            await pc.setLocalDescription(offer);
            addLog(`Sending OFFER to ${peerId}`);
            signal('mesh-offer', { to: peerId, offer, username: usernameRef.current });
        } catch (e) {
            addLog(`Error creating OFFER for ${peerId}: ${e}`);
        } finally {
            offersInProgress.current.delete(pc);
        }
    }, [addLog, signal]);

    const ensurePeerConnection = useCallback((
        peerId: string,
        peerUsername: string,
        isOfferer: boolean
    ): RTCPeerConnection => {
        const existing = peerConnections.current.get(peerId);
        if (existing) return existing;

        addLog(`Creating PeerConnection with ${peerId} (${isOfferer ? 'offerer' : 'answerer'})`);
        const pc = new RTCPeerConnection(rtcConfiguration ?? FALLBACK_RTC_CONFIGURATION);
        peerConnections.current.set(peerId, pc);
        peerMeta.current.set(peerId, { username: peerUsername, isOfferer });
        iceQueues.current.set(peerId, []);
        upsertPeer(peerId, { username: peerUsername });

        // Attach local media right away if we already have it
        const stream = localStreamRef.current;
        if (stream) {
            stream.getTracks().forEach(track => pc.addTrack(track, stream));
        }

        pc.ontrack = (event) => {
            addLog(`Track from ${peerId}: ${event.track.kind}`);
            upsertPeer(peerId, { stream: event.streams[0] });
            setIsConnected(true);
        };

        pc.onicecandidate = (event) => {
            if (event.candidate) {
                signal('mesh-ice', { to: peerId, candidate: event.candidate });
            }
        };

        pc.oniceconnectionstatechange = () => {
            const state = pc.iceConnectionState;
            addLog(`ICE ${peerId}: ${state}`);
            setIceConnectionState(state);
            if (state === 'failed') {
                pc.restartIce();
            } else if (state === 'disconnected') {
                setTimeout(() => {
                    if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') {
                        pc.restartIce();
                    }
                }, 2000);
            }
        };

        pc.onconnectionstatechange = () => {
            addLog(`Connection ${peerId}: ${pc.connectionState}`);
            const states = Array.from(peerConnections.current.values()).map(c => c.connectionState);
            setIsConnected(states.some(s => s === 'connected'));
        };

        pc.onnegotiationneeded = async () => {
            const meta = peerMeta.current.get(peerId);
            if (!meta?.isOfferer || !isSubscribed.current) return;
            addLog(`Renegotiating with ${peerId}`);
            await createOffer(peerId, pc);
        };

        if (isOfferer) {
            const dc = pc.createDataChannel('game-events');
            setupDataChannel(peerId, dc);
        } else {
            pc.ondatachannel = (event) => {
                addLog(`DataChannel received from ${peerId}`);
                setupDataChannel(peerId, event.channel);
            };
        }

        return pc;
    }, [addLog, createOffer, setupDataChannel, signal, upsertPeer, rtcConfiguration]);

    // ─────────────────────────────────────────────────────────────────
    // Signaling + presence
    // ─────────────────────────────────────────────────────────────────
    useEffect(() => {
        if (!roomId || !rtcConfiguration) return;

        const myId = clientId.current;
        isSubscribed.current = false;
        addLog(`Joining mesh room ${roomId} as ${myId}`);

        const signaling = supabase.channel(`webrtc:${roomId}`, {
            config: { presence: { key: myId } },
        });
        channel.current = signaling;
        const departureTimers = new Map<string, ReturnType<typeof setTimeout>>();
        const metadataByPeer = new Map<string, PresencePayload>();
        let metadataRevision = 0;
        let metadataValue = '';
        let snapshot: PresencePayload;
        let lastTrackedValue = '';
        let lastTrackedAt = -Infinity;
        let presenceTimer: ReturnType<typeof setTimeout> | null = null;
        let disposed = false;

        const trackSnapshot = () => {
            presenceTimer = null;
            if (disposed || !isSubscribed.current || lastTrackedValue === metadataValue) return;
            lastTrackedAt = Date.now();
            lastTrackedValue = metadataValue;
            void signaling.track(snapshot).then(result => {
                if (result !== 'ok') addLog(`Presence update: ${result}`);
            }).catch(error => addLog(`Presence update failed: ${error}`));
        };
        const publish = () => {
            if (disposed || !isSubscribed.current) return;
            const value = {
                username: usernameRef.current, team: teamRef.current,
                rotation: rotationRef.current, playMode: playModeRef.current,
            };
            const serialized = JSON.stringify(value);
            if (serialized !== metadataValue) {
                metadataValue = serialized;
                snapshot = { ...value, revision: ++metadataRevision };
                signal('mesh-metadata', snapshot as unknown as Record<string, unknown>);
            }
            // Presence permits five updates per thirty seconds. Broadcast gives
            // existing players immediate framing/team updates; the coalesced
            // snapshot keeps late joiners current without closing the channel.
            if (lastTrackedValue !== metadataValue && presenceTimer === null) {
                const delay = Math.max(0, 6500 - (Date.now() - lastTrackedAt));
                if (delay === 0) trackSnapshot();
                else presenceTimer = setTimeout(trackSnapshot, delay);
            }
        };
        publishMetadata.current = publish;

        const flushIce = async (peerId: string, pc: RTCPeerConnection) => {
            const queue = iceQueues.current.get(peerId) ?? [];
            while (queue.length > 0) {
                const candidate = queue.shift();
                if (candidate) {
                    await pc.addIceCandidate(candidate).catch(e => addLog(`addIceCandidate: ${e}`));
                }
            }
        };

        signaling
            .on('presence', { event: 'sync' }, () => {
                const state = signaling.presenceState<PresencePayload>();
                const presentIds = Object.keys(state).filter(id => id !== myId);
                addLog(`Presence sync — peers: ${presentIds.join(', ') || 'none'}`);

                // New peers: the lower id initiates the offer
                presentIds.forEach(peerId => {
                    clearTimeout(departureTimers.get(peerId));
                    departureTimers.delete(peerId);
                    const presenceEntry = state[peerId]?.[0];
                    const cached = metadataByPeer.get(peerId);
                    const entry = cached && (cached.revision ?? 0) > (presenceEntry?.revision ?? 0)
                        ? cached : presenceEntry;
                    if (entry) metadataByPeer.set(peerId, entry);
                    const peerUsername = entry?.username ?? 'Duelist';
                    const peerTeam = entry?.team ?? null;
                    const peerRotation = entry?.rotation ?? 0;
                    const peerPlayMode = entry?.playMode ?? 'physical';
                    if (peerConnections.current.has(peerId)) {
                        peerMeta.current.set(peerId, {
                            username: peerUsername,
                            isOfferer: peerMeta.current.get(peerId)?.isOfferer ?? false,
                        });
                        upsertPeer(peerId, { username: peerUsername, team: peerTeam, rotation: peerRotation, playMode: peerPlayMode });
                        return;
                    }
                    const iAmOfferer = myId < peerId;
                    const pc = ensurePeerConnection(peerId, peerUsername, iAmOfferer);
                    upsertPeer(peerId, { team: peerTeam, rotation: peerRotation, playMode: peerPlayMode });
                    if (iAmOfferer) {
                        createOffer(peerId, pc);
                    } else {
                        // Ask for an offer explicitly: a broadcast sent the moment we
                        // subscribed may not have reached us yet.
                        signal('mesh-renegotiate', { to: peerId });
                    }
                });

                // Peers that left
                Array.from(peerConnections.current.keys())
                    .filter(id => !presentIds.includes(id))
                    .forEach(id => {
                        if (departureTimers.has(id)) return;
                        // Presence can briefly omit a member while its metadata
                        // changes. Keep the existing call through that sync burst.
                        departureTimers.set(id, setTimeout(() => {
                            departureTimers.delete(id);
                            if (signaling.presenceState()[id]) return;
                            addLog(`Peer left: ${id}`);
                            metadataByPeer.delete(id);
                            removePeer(id);
                        }, 5000));
                    });
            })
            .on('broadcast', { event: 'mesh-metadata' }, ({ payload }) => {
                const peerId = payload.from as string;
                if (peerId === myId) return;
                const incoming = payload as PresencePayload;
                if ((incoming.revision ?? 0) < (metadataByPeer.get(peerId)?.revision ?? 0)) return;
                metadataByPeer.set(peerId, incoming);
                if (peerConnections.current.has(peerId)) {
                    upsertPeer(peerId, {
                        username: incoming.username, team: incoming.team,
                        rotation: incoming.rotation, playMode: incoming.playMode,
                    });
                }
            })
            .on('broadcast', { event: 'mesh-offer' }, async ({ payload }) => {
                if (payload.to !== myId) return;
                const peerId = payload.from as string;
                try {
                    addLog(`OFFER from ${peerId}`);
                    const pc = ensurePeerConnection(peerId, payload.username ?? 'Duelist', false);
                    await pc.setRemoteDescription(new RTCSessionDescription(payload.offer));
                    await flushIce(peerId, pc);
                    const answer = await pc.createAnswer();
                    await pc.setLocalDescription(answer);
                    signal('mesh-answer', { to: peerId, answer, username: usernameRef.current });
                } catch (e) {
                    addLog(`Error handling OFFER from ${peerId}: ${e}`);
                }
            })
            .on('broadcast', { event: 'mesh-answer' }, async ({ payload }) => {
                if (payload.to !== myId) return;
                const peerId = payload.from as string;
                try {
                    addLog(`ANSWER from ${peerId}`);
                    const pc = peerConnections.current.get(peerId);
                    if (!pc || pc.signalingState === 'stable') return;
                    await pc.setRemoteDescription(new RTCSessionDescription(payload.answer));
                    await flushIce(peerId, pc);
                    upsertPeer(peerId, { username: payload.username ?? 'Duelist' });
                } catch (e) {
                    addLog(`Error handling ANSWER from ${peerId}: ${e}`);
                }
            })
            .on('broadcast', { event: 'mesh-ice' }, async ({ payload }) => {
                if (payload.to !== myId) return;
                const peerId = payload.from as string;
                const pc = peerConnections.current.get(peerId);
                const candidate = new RTCIceCandidate(payload.candidate);
                if (pc?.remoteDescription?.type) {
                    await pc.addIceCandidate(candidate).catch(e => addLog(`addIceCandidate: ${e}`));
                } else {
                    const queue = iceQueues.current.get(peerId) ?? [];
                    queue.push(candidate);
                    iceQueues.current.set(peerId, queue);
                }
            })
            // Offer request: used both when an answerer adds tracks later (it cannot
            // renegotiate itself) and when it joins and needs the first offer.
            .on('broadcast', { event: 'mesh-renegotiate' }, async ({ payload }) => {
                if (payload.to !== myId) return;
                const peerId = payload.from as string;
                if (myId >= peerId) return; // not the offerer for this pair

                const pc = ensurePeerConnection(
                    peerId,
                    peerMeta.current.get(peerId)?.username ?? 'Duelist',
                    true
                );
                // Avoid piling up offers while one is already in flight
                if (pc.signalingState === 'have-local-offer') return;
                await createOffer(peerId, pc);
            })
            // Supabase fallback for game state when a DataChannel is not ready
            .on('broadcast', { event: 'card-declared' }, ({ payload }) => {
                if (payload.from === myId) return;
                setLatestReceivedCard(payload.data);
            })
            .on('broadcast', { event: 'lp-update' }, ({ payload }) => {
                if (payload.from === myId) return;
                upsertPeer(payload.from, { lifePoints: payload.data });
            })
            .on('broadcast', { event: 'phase-update' }, ({ payload }) => {
                if (payload.from === myId) return;
                setLatestReceivedPhase(payload.data);
            })
            .on('broadcast', { event: 'turn-change' }, ({ payload }) => {
                if (payload.from === myId) return;
                setActivePlayerId(payload.data);
            })
            .on('broadcast', { event: 'board-update' }, ({ payload }) => {
                if (payload.from === myId) return;
                const view = payload.data as PublicBoardView;
                upsertPeer(payload.from, {
                    playMode: 'digital',
                    field: view.field ?? [],
                    graveyard: view.graveyard ?? [],
                    exile: view.exile ?? [],
                    libraryCount: view.libraryCount ?? 0,
                    handCount: view.handCount ?? 0,
                });
            })
            .on('broadcast', { event: 'tokens-update' }, ({ payload }) => {
                if (payload.from === myId) return;
                upsertPeer(payload.from, { tokens: Array.isArray(payload.data) ? payload.data : [] });
            })
            .on('broadcast', { event: 'dice-roll' }, ({ payload }) => {
                if (payload.from === myId) return;
                setLatestReceivedRoll(payload.data as DiceRoll);
            })
            .subscribe(async (status) => {
                if (disposed) return;
                addLog(`Supabase: ${status}`);
                if (status === 'SUBSCRIBED') {
                    isSubscribed.current = true;
                    lastTrackedValue = '';
                    publish();
                } else {
                    isSubscribed.current = false;
                }
            });

        return () => {
            addLog('Cleaning up mesh...');
            disposed = true;
            publishMetadata.current = null;
            if (presenceTimer !== null) clearTimeout(presenceTimer);
            departureTimers.forEach(timer => clearTimeout(timer));
            isSubscribed.current = false;
            peerConnections.current.forEach(pc => pc.close());
            peerConnections.current.clear();
            dataChannels.current.clear();
            peerMeta.current.clear();
            iceQueues.current.clear();
            setPeers([]);
            setIsConnected(false);
            supabase.removeChannel(signaling);
            channel.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [roomId, rtcConfiguration]);

    // ─────────────────────────────────────────────────────────────────
    // Attach local tracks to every peer when the stream becomes available
    // ─────────────────────────────────────────────────────────────────
    useEffect(() => {
        localStreamRef.current = localStream;
        if (!localStream) return;

        const tracks = localStream.getTracks();
        addLog(`LocalStream ready — syncing ${tracks.length} track(s) to ${peerConnections.current.size} peer(s)`);

        peerConnections.current.forEach((pc, peerId) => {
            const senders = pc.getSenders();
            let added = false;

            tracks.forEach(track => {
                const sender = senders.find(s => s.track?.kind === track.kind);
                if (sender) {
                    sender.replaceTrack(track).catch(e => addLog(`replaceTrack: ${e}`));
                } else {
                    pc.addTrack(track, localStream);
                    added = true;
                }
            });

            // Answerers must ask the offerer to renegotiate for the new tracks
            if (added && !peerMeta.current.get(peerId)?.isOfferer) {
                signal('mesh-renegotiate', { to: peerId });
            }
        });
    }, [localStream, addLog, signal]);

    // ─────────────────────────────────────────────────────────────────
    // Game state broadcast (data channels, Supabase as fallback)
    // ─────────────────────────────────────────────────────────────────
    const broadcast = useCallback((type: string, data: unknown) => {
        const message = JSON.stringify({ type, data });
        let deliveredToAll = dataChannels.current.size > 0;

        dataChannels.current.forEach(dc => {
            if (dc.readyState === 'open') {
                try { dc.send(message); } catch { deliveredToAll = false; }
            } else {
                deliveredToAll = false;
            }
        });

        if (!deliveredToAll) {
            channel.current?.send({
                type: 'broadcast',
                event: type,
                payload: { from: clientId.current, data },
            }).catch(e => console.error(`Supabase send error (${type}):`, e));
        }
    }, []);

    const sendCard = useCallback((cardData: any) => broadcast('card-declared', cardData), [broadcast]);
    const sendLP = useCallback((lp: number) => broadcast('lp-update', lp), [broadcast]);
    const sendPhase = useCallback((phase: string) => broadcast('phase-update', phase), [broadcast]);
    const sendBoard = useCallback((board: PublicBoardView) => broadcast('board-update', board), [broadcast]);
    const sendTokens = useCallback((tokens: TableToken[]) => broadcast('tokens-update', tokens), [broadcast]);
    const sendRoll = useCallback((roll: DiceRoll) => {
        broadcast('dice-roll', roll);
        // One-shot event: also send on Realtime so a closed data channel cannot drop it.
        channel.current?.send({
            type: 'broadcast',
            event: 'dice-roll',
            payload: { from: clientId.current, data: roll },
        }).catch((e) => console.error('Supabase send error (dice-roll):', e));
    }, [broadcast]);

    const sendPing = useCallback(() => broadcast('ping', Date.now()), [broadcast]);

    // ─────────────────────────────────────────────────────────────────
    // Seating, teams and turn rotation
    // ─────────────────────────────────────────────────────────────────
    const myId = clientId.current;

    // Sorted ids are the backbone of both team defaults and seating: every
    // client derives the same values from the same presence list.
    const sortedIds = useMemo(
        () => [myId, ...peers.map(p => p.id)].sort((a, b) => a.localeCompare(b)),
        [myId, peers]
    );

    const myTeam: TeamId = teamChoice ?? autoTeamFor(sortedIds, myId);
    teamRef.current = myTeam;

    // Publish seat and framing metadata. Presence rather than a data channel
    // message, so a player joining later still sees the current values.
    useEffect(() => {
        publishMetadata.current?.();
    }, [myTeam, username, videoRotation, playMode]);

    const resolvedPeers = useMemo<RemotePeer[]>(
        () => peers.map(p => ({ ...p, team: p.team ?? autoTeamFor(sortedIds, p.id) })),
        [peers, sortedIds]
    );

    const turnOrder = useMemo(() => {
        const roster = [
            { id: myId, team: myTeam },
            ...resolvedPeers.map(p => ({ id: p.id, team: p.team as TeamId })),
        ];
        return buildTurnOrder(roster, matchMode);
    }, [myId, myTeam, resolvedPeers, matchMode]);

    const turnOrderRef = useRef<string[]>(turnOrder);
    turnOrderRef.current = turnOrder;
    const activePlayerRef = useRef<string | null>(activePlayerId);
    activePlayerRef.current = activePlayerId;

    // First seat starts, and if the active player disconnects the turn falls
    // back to the top of the order instead of stalling the match.
    useEffect(() => {
        if (turnOrder.length === 0) return;
        if (!activePlayerId || !turnOrder.includes(activePlayerId)) {
            setActivePlayerId(turnOrder[0]);
        }
    }, [turnOrder, activePlayerId]);

    const passTurn = useCallback(() => {
        const order = turnOrderRef.current;
        if (order.length === 0) return;
        const currentIndex = order.indexOf(activePlayerRef.current ?? '');
        const next = order[(currentIndex + 1) % order.length];
        setActivePlayerId(next);
        broadcast('turn-change', next);
    }, [broadcast]);

    const setMyTeam = useCallback((team: TeamId) => setTeamChoice(team), []);

    const isMyTurn = activePlayerId === myId;
    const activePlayerName = activePlayerId === myId
        ? username
        : resolvedPeers.find(p => p.id === activePlayerId)?.username ?? null;

    const reconnect = useCallback(() => {
        addLog('Manual reconnect: restarting ICE on all peers...');
        peerConnections.current.forEach(pc => pc.restartIce());
    }, [addLog]);

    // Backwards-compatible single-opponent view (first remote peer)
    const primaryPeer = resolvedPeers[0] ?? null;

    return {
        peers: resolvedPeers,
        isConnected,
        remoteStream: primaryPeer?.stream ?? null,
        remoteUsername: primaryPeer?.username ?? null,
        latestReceivedLP: primaryPeer?.lifePoints ?? null,
        sendCard,
        latestReceivedCard,
        dataChannelState,
        sendLP,
        sendPhase,
        sendBoard,
        sendTokens,
        sendRoll,
        latestReceivedRoll,
        latestReceivedPhase,
        myId,
        myTeam,
        setMyTeam,
        turnOrder,
        activePlayerId,
        activePlayerName,
        isMyTurn,
        passTurn,
        iceConnectionState,
        connectionLogs,
        sendPing,
        reconnect,
    };
};
