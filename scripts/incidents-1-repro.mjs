// Incident 1 drill: device with a lat/lng swap bug. Runs against the live stack (synthetic data).
import { loadEnv, login, newVehicle, trkGet, trkPost } from './lib-env.mjs';

const KEY = loadEnv().INTERNAL_SERVICE_KEY;
const veh = await newVehicle(await login('fleet@routesphere.test'));
// Correct position is Bengaluru (12.97, 77.59). The faulty device sends (lat=77.59, lng=12.97): each value is individually valid.
const bad = await trkPost(KEY, { vehicle_id: veh.id, source: 'device', speed_kph: 30, event_id: 'swap-1', lat: 77.59, lng: 12.97, recorded_at: new Date().toISOString() });
console.log('first fix with swapped coordinates ->', bad.status, JSON.stringify(bad.body));
const latest = await trkGet(KEY, '/v1/latest/' + veh.id);
console.log('latest-position projection ->', latest.status, JSON.stringify({ lat: latest.body.lat, lng: latest.body.lng }), '(expected near 12.97, 77.59)');
