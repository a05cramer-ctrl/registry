// Every number REGISTRY runs on, in one place. Lamports and token units are BigInt.

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';
export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA1knL';
export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const JUPITER_PROGRAM = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUJoi5QNyVTaV4';
// the only programs a payment transaction may touch (checked in the browser before Phantom signs)
export const PAY_PROGRAMS = [COMPUTE_BUDGET_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, MEMO_PROGRAM, JUPITER_PROGRAM];

// ---- the treasury ------------------------------------------------------------------------------
export const TREASURY_LABEL = 'registry:treasury'; // treasury = ed25519 from sha256(MASTER_SEED || label)
export const MEMO_PREFIX = 'registry';

// ---- pricing -----------------------------------------------------------------------------------
export const SERVICE_USD = 4; // added to the Porkbun registration price; shown in the FAQ only
export const MAX_DOMAIN_USD = 25; // first-year price cap: anything above is not offered
export const QUOTE_TTL_MS = 2 * 60_000;
export const CHECK_CACHE_S = 600; // Porkbun availability answers are kept 10 minutes
export const PRICING_CACHE_S = 6 * 3600;
export const MAX_CANDIDATES = 12;
export const CHECK_BATCH = 25; // Porkbun bulk checkDomain takes at most 25 names
export const TLDS = ['fun', 'xyz', 'lol', 'wtf', 'com', 'io', 'app', 'gg', 'meme'];
export const SWAP_SLIPPAGE_BPS = 300;

// ---- fulfilment --------------------------------------------------------------------------------
export const PAY_WAIT_MS = 20_000; // how long /api/order looks for the payment on chain
export const ORDER_LOCK_S = 55;
export const ORDER_TTL_S = 400 * 24 * 3600;
export const VERCEL_A = '216.198.79.1';
export const VERCEL_CNAME = 'cname.vercel-dns.com';
export const DNS_TTL = 600;
export const RECENT_MAX = 12;
export const EDIT_WINDOW_MS = 5 * 60_000;

// ---- the crank ---------------------------------------------------------------------------------
export const CRANK_BUDGET_MS = 50_000;
export const FIXED_RESERVE_LAMPORTS = 20_000_000n; // 0.02 SOL always stays in the treasury for fees
export const MARGIN_BURN_BPS = 10_000; // share of each order's service margin that buys + burns $REGISTRY
export const MIN_BUY_LAMPORTS = 1_000_000n;
export const MIN_PAY_LAMPORTS = 200_000n;
export const TX_WAIT_MS = 20_000;
export const SLIPPAGE_BPS = 300;
export const MAX_SWAP_PRIORITY_LAMPORTS = 100_000;
export const PRIORITY_MICROLAMPORTS = 20_000;
export const REFUNDS_PER_RUN = 10;

// ---- stats -------------------------------------------------------------------------------------
export const STATS_CACHE_MS = 30_000;
export const PRICE_IDS_PER_CALL = 50;

// ---- the RPC proxy -----------------------------------------------------------------------------
export const RPC_MAX_BATCH = 20;
export const RPC_MAX_BODY = 64 * 1024;
export const RPC_RATE_WINDOW_MS = 60_000;
export const RPC_RATE_MAX = 300;
export const RPC_MAX_KEYS = 100;

export const JUP_BASE = 'https://lite-api.jup.ag';
export const JUP_KEYED_BASE = 'https://api.jup.ag';
export const PORKBUN_BASE = 'https://api.porkbun.com/api/json/v3';
export const VERCEL_BASE = 'https://api.vercel.com';
export const DEX_BASE = 'https://api.dexscreener.com';
export const USER_AGENT = 'Mozilla/5.0 (compatible; registry/1.0)';

// ---- outbound hosts: nothing else is ever fetched (plus the Upstash host named in the env) -------
export const ALLOWED_HOSTS = ['api.porkbun.com', 'api.vercel.com', 'mainnet.helius-rpc.com', 'api.dexscreener.com', 'lite-api.jup.ag', 'api.jup.ag'];
