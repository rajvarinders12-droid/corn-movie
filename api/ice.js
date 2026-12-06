// Vercel serverless function: GET /api/ice -> { iceServers, relay, sources }
// Credentials come from environment variables (see lib/ice-providers.js), never from the repo.
import { resolveIceServers } from '../lib/ice-providers.js';

export default async function handler(_req, res) {
  try {
    const result = await resolveIceServers(process.env);
    // Short-lived shared credentials: let the CDN cache them briefly.
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=60');
    res.status(200).json(result);
  } catch (err) {
    res.status(200).json({ iceServers: [], relay: false, sources: [], error: String(err?.message || err) });
  }
}
