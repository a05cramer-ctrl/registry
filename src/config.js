// Configuration: everything comes from the environment. No key, seed or secret lives in a file.

import { CRANK_BUDGET_MS, JUP_BASE, JUP_KEYED_BASE } from './constants.js';
import { upstashHost } from './hosts.js';

const BASE58_32 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const env = (e, k) => {
  const v = e[k];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
};

const heliusUrl = (key) => `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}`;

export function loadConfig({ env: e = process.env } = {}) {
  const heliusKey = env(e, 'HELIUS_API_KEY');
  const mint = env(e, 'REGISTRY_MINT');
  const jupApiKey = env(e, 'JUP_API_KEY');
  const redisUrl = upstashHost(e) ? env(e, 'UPSTASH_REDIS_REST_URL').replace(/\/+$/, '') : null;
  const redisToken = env(e, 'UPSTASH_REDIS_REST_TOKEN');
  const pbKey = env(e, 'PORKBUN_API_KEY');
  const pbSecret = env(e, 'PORKBUN_SECRET_KEY');
  const quoteSecret = env(e, 'QUOTE_SECRET');
  return {
    rpcUrl: heliusKey ? heliusUrl(heliusKey) : null,
    rpcConfigured: !!heliusKey,
    seed: env(e, 'MASTER_SEED'),
    cronSecret: env(e, 'CRON_SECRET'),
    quoteSecret: quoteSecret && quoteSecret.length >= 16 ? quoteSecret : null,
    porkbun: pbKey && pbSecret ? { key: pbKey, secret: pbSecret } : null,
    vercel: env(e, 'VERCEL_TOKEN')
      ? { token: env(e, 'VERCEL_TOKEN'), teamId: env(e, 'VERCEL_TEAM_ID'), project: env(e, 'VERCEL_PROJECT') || 'useregistry' }
      : null,
    redis: redisUrl && redisToken ? { url: redisUrl, token: redisToken } : null,
    mint: mint && BASE58_32.test(mint) ? mint : null,
    jupBase: jupApiKey ? JUP_KEYED_BASE : JUP_BASE,
    jupApiKey,
    budgetMs: CRANK_BUDGET_MS,
  };
}

/** Can the shop take an order right now? (search, quote and order all need these) */
export const shopReady = (c) => !!(c.porkbun && c.quoteSecret && c.seed && c.rpcConfigured && c.redis && c.vercel);

/** Values that must never show up in an answer or a log line. */
export const secretsOf = (cfg) =>
  [cfg.seed, cfg.cronSecret, cfg.rpcUrl, cfg.jupApiKey, cfg.quoteSecret, cfg.porkbun && cfg.porkbun.key, cfg.porkbun && cfg.porkbun.secret,
    cfg.vercel && cfg.vercel.token, cfg.redis && cfg.redis.token].filter(Boolean);
