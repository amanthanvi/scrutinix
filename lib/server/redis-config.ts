/** Upstash REST credentials, with Vercel KV aliases accepted. */
export function getRedisRestConfig() {
  return {
    url:
      process.env.UPSTASH_REDIS_REST_URL?.trim() ||
      process.env.KV_REST_API_URL?.trim(),
    token:
      process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ||
      process.env.KV_REST_API_TOKEN?.trim(),
  };
}
