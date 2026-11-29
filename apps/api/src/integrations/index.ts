/**
 * Integration adapters. ALL THREE PROVIDERS ARE MOCKS (config *_PROVIDER=mock). No real third-party
 * service is called. The interfaces are the seam where a real provider (e.g. a maps API, an email
 * API, a carrier API) would be plugged in; real adapters would be wrapped with httpJson()
 * (timeout + retry + 429 handling) exactly like the tracking/route service clients.
 */
import { createHash } from 'node:crypto';
import { config } from '../config.js';
import { UpstreamError } from '../lib/http.js';

// ---- Maps / geocoding -------------------------------------------------------
export interface GeoResult { lat: number; lng: number; confidence: number; provider: string; mock: true }
export interface MapsProvider { geocode(address: string): Promise<GeoResult> }

const KNOWN: Record<string, [number, number]> = {
  'mg road': [12.9756, 77.6068], 'indiranagar': [12.9784, 77.6408], 'koramangala': [12.9352, 77.6245],
  'whitefield': [12.9698, 77.75], 'electronic city': [12.8452, 77.6602], 'hebbal': [13.0358, 77.597],
  'jayanagar': [12.9308, 77.5838], 'yelahanka': [13.1007, 77.5963],
};
export const mockMapsState = { callsInWindow: 0, windowStart: Date.now(), limitPerMin: 60, forceOutage: false };

export const mockMaps: MapsProvider = {
  async geocode(address) {
    const now = Date.now();
    if (now - mockMapsState.windowStart > 60_000) { mockMapsState.windowStart = now; mockMapsState.callsInWindow = 0; }
    if (mockMapsState.forceOutage) throw new UpstreamError('maps', 503, 'maps provider unavailable (simulated)');
    if (++mockMapsState.callsInWindow > mockMapsState.limitPerMin) throw new UpstreamError('maps', 429, 'maps provider rate limit exceeded (simulated)');
    const key = address.toLowerCase();
    const hit = Object.entries(KNOWN).find(([k]) => key.includes(k));
    if (hit) return { lat: hit[1][0], lng: hit[1][1], confidence: 0.9, provider: 'mock-maps', mock: true };
    // Deterministic pseudo-location within ~15 km of the city centre so the same address maps to the same point.
    const h = createHash('sha256').update(key).digest();
    const lat = 12.97 + ((h[0] / 255) - 0.5) * 0.27;
    const lng = 77.59 + ((h[1] / 255) - 0.5) * 0.27;
    return { lat: +lat.toFixed(5), lng: +lng.toFixed(5), confidence: 0.4, provider: 'mock-maps', mock: true };
  },
};

const geoCache = new Map<string, { at: number; v: GeoResult }>();
export async function geocode(address: string) {
  const k = address.trim().toLowerCase();
  const c = geoCache.get(k);
  if (c && Date.now() - c.at < 3_600_000) return c.v;
  const v = await mockMaps.geocode(address);
  geoCache.set(k, { at: Date.now(), v });
  if (geoCache.size > 500) geoCache.delete(geoCache.keys().next().value!);
  return v;
}

// ---- Notifications ----------------------------------------------------------
export interface Mail { to: string; subject: string; body: string; idempotencyKey: string }
export interface NotifyProvider { send(m: Mail): Promise<{ providerId: string }> }
export const mockNotifyState = { outage: false, failNext: 0, sent: [] as Mail[] };

export const mockNotify: NotifyProvider = {
  async send(m) {
    if (mockNotifyState.outage) throw new UpstreamError('notify', 503, 'notification provider outage (simulated)');
    if (mockNotifyState.failNext > 0) { mockNotifyState.failNext--; throw new UpstreamError('notify', 500, 'transient provider failure (simulated)'); }
    // Providers deduplicate on idempotency key: sending the same key twice has no extra effect.
    if (!mockNotifyState.sent.some((s) => s.idempotencyKey === m.idempotencyKey)) mockNotifyState.sent.push(m);
    return { providerId: 'mock-' + createHash('sha1').update(m.idempotencyKey).digest('hex').slice(0, 10) };
  },
};
export const notifier: NotifyProvider = mockNotify;

// ---- Shipping label ---------------------------------------------------------
export interface LabelProvider { createLabel(i: { trackingNumber: string; idempotencyKey: string }): Promise<{ carrierRef: string; labelUrl: string }> }
export const mockLabels: LabelProvider = {
  async createLabel({ trackingNumber, idempotencyKey }) {
    const ref = 'MOCK-' + createHash('sha1').update(idempotencyKey).digest('hex').slice(0, 8).toUpperCase();
    return { carrierRef: ref, labelUrl: `mock://labels/${ref}/${trackingNumber}.pdf` };
  },
};

export const providerInfo = () => ({
  maps: { provider: config.mapsProvider, real: false },
  notifications: { provider: config.notifyProvider, real: false },
  shippingLabels: { provider: config.labelProvider, real: false },
  note: 'All integrations are mocks. No external service is contacted.',
});
