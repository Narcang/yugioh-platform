import { NextRequest, NextResponse } from 'next/server';
import { FALLBACK_RTC_CONFIGURATION, readRtcConfiguration } from '@/lib/rtcConfiguration';

export async function POST(request: NextRequest) {
    const origin = request.headers.get('origin');
    if ((origin && origin !== request.nextUrl.origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
        return new NextResponse(null, { status: 403 });
    }
    let configuration = FALLBACK_RTC_CONFIGURATION;
    try {
        const configured = process.env.WEBRTC_ICE_SERVERS_JSON;
        if (configured) configuration = readRtcConfiguration(JSON.parse(configured));
    } catch {
        console.warn('Invalid RTC configuration; using STUN fallback.');
    }
    // ICE credentials are required by the calling browser. Keep them out of
    // source, static bundles, shared caches and application logs. This endpoint
    // also supports guest tables, as the existing video implementation does.
    return NextResponse.json(configuration, {
        headers: { 'Cache-Control': 'private, no-store', 'Vary': 'Origin' },
    });
}
