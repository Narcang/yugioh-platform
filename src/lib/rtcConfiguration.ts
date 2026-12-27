export const FALLBACK_RTC_CONFIGURATION: RTCConfiguration = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
        { urls: 'stun:stun3.l.google.com:19302' },
        { urls: 'stun:stun4.l.google.com:19302' },
        { urls: 'stun:global.stun.twilio.com:3478' },
    ],
};

/** Copy only supported browser ICE fields from the deployment configuration. */
export function readRtcConfiguration(value: unknown): RTCConfiguration {
    if (!Array.isArray(value)) return FALLBACK_RTC_CONFIGURATION;
    const iceServers: RTCIceServer[] = [];
    for (const entry of value.slice(0, 20)) {
        if (!entry || typeof entry !== 'object') continue;
        const urls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
        if (!urls.length || !urls.every((url: unknown) => typeof url === 'string' && /^(stun|stuns|turn|turns):[^\s]+$/.test(url))) continue;
        iceServers.push({
            urls,
            ...(typeof entry.username === 'string' ? { username: entry.username } : {}),
            ...(typeof entry.credential === 'string' ? { credential: entry.credential } : {}),
        });
    }
    return iceServers.length ? { iceServers } : FALLBACK_RTC_CONFIGURATION;
}
