import axios from 'axios';

import { ModelCatalogError } from './errors';
import {
  MODEL_CATALOG_DEFAULT_TTL_SECONDS,
  MODEL_CATALOG_PROD_URL,
  MODEL_CATALOG_STAGING_URL,
} from './utils/constants';
import { logger } from './utils/logger';

/**
 * InferenceLab model catalog gate.
 *
 * The SDK only accepts models that InferenceLab currently offers: Studio's
 * gated catalog (`GET /api/v1/models`: OpenRouter's weekly top ~30 text
 * models plus curated and image models). It is ON by default.
 *
 * `MODEL_CATALOG_URL`:
 * - unset or empty: default. Try the production catalog first and, if it
 *   answers anything but HTTP 200 (or is unreachable or empty), fall back to
 *   the staging catalog. The staging fallback exists only because the
 *   production endpoint still answers 401 ("coming soon") as of 2026-11-26;
 *   remove MODEL_CATALOG_STAGING_URL from DEFAULT_CATALOG_URLS once
 *   production is public.
 * - `off` / `false` / `0` / `none`: gate disabled (self-hosted setups). The
 *   llm-pricing-info list alone decides, as before 3.0.0.
 * - any other value: that URL only, no fallback.
 *
 * Fails closed: if the gate is on and no catalog can be loaded, client
 * creation throws a ModelCatalogError instead of running ungated.
 *
 * The catalog is cached in-process for `MODEL_CATALOG_TTL_SECONDS` (default
 * 3600). Concurrent callers share one in-flight fetch. If a refresh fails
 * after a catalog was loaded, the previous catalog stays in use and the
 * refresh is retried after a short back-off.
 */

const DEFAULT_CATALOG_URLS = [
  MODEL_CATALOG_PROD_URL,
  MODEL_CATALOG_STAGING_URL,
] as const;

const OFF_VALUES = new Set(['off', 'false', '0', 'none']);

const FETCH_TIMEOUT_MS = 15_000;
/** Back-off before retrying a failed refresh while a stale catalog is kept. */
const REFRESH_RETRY_MS = 60_000;

export type ModelCatalogSource =
  | { mode: 'off' }
  | { mode: 'default' | 'explicit'; urls: string[] };

interface CatalogCache {
  key: string;
  ids: Set<string>;
  url: string;
  expiresAt: number;
}

let cache: CatalogCache | null = null;
let inFlight: { key: string; promise: Promise<CatalogCache> } | null = null;

/** Read MODEL_CATALOG_URL and decide which catalog URL(s) to use, if any. */
export function resolveModelCatalogSource(
  env: NodeJS.ProcessEnv = process.env
): ModelCatalogSource {
  const raw = env.MODEL_CATALOG_URL?.trim() ?? '';
  if (raw === '') {
    return { mode: 'default', urls: [...DEFAULT_CATALOG_URLS] };
  }
  if (OFF_VALUES.has(raw.toLowerCase())) {
    return { mode: 'off' };
  }
  return { mode: 'explicit', urls: [raw] };
}

/** MODEL_CATALOG_TTL_SECONDS in milliseconds (default 3600 s). */
export function resolveModelCatalogTtlMs(
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env.MODEL_CATALOG_TTL_SECONDS?.trim() ?? '';
  if (raw === '') {
    return MODEL_CATALOG_DEFAULT_TTL_SECONDS * 1000;
  }
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) {
    logger.warn(
      `Ignoring invalid MODEL_CATALOG_TTL_SECONDS=${raw}; using ${MODEL_CATALOG_DEFAULT_TTL_SECONDS}.`
    );
    return MODEL_CATALOG_DEFAULT_TTL_SECONDS * 1000;
  }
  return seconds * 1000;
}

function idFromRow(row: unknown): string[] {
  if (typeof row === 'string') {
    return [row];
  }
  if (row === null || typeof row !== 'object') {
    return [];
  }
  const { canonicalName, apiString } = row as {
    canonicalName?: unknown;
    apiString?: unknown;
  };
  return [canonicalName, apiString].filter(
    (v): v is string => typeof v === 'string'
  );
}

/**
 * Extract the model ids from a catalog body. Accepts Studio's
 * `GET /api/v1/models` body (`{ data: [{ canonicalName, apiString, ... }] }`,
 * ~630 KB with one row per provider endpoint) or a plain JSON array of
 * `vendor/model` ids. Only the ids are kept (deduplicated, lowercased).
 */
export function parseModelCatalog(data: unknown): Set<string> {
  const rows: unknown[] = Array.isArray(data)
    ? data
    : data !== null &&
        typeof data === 'object' &&
        Array.isArray((data as { data?: unknown }).data)
      ? (data as { data: unknown[] }).data
      : [];
  const ids = new Set<string>();
  for (const row of rows) {
    for (const id of idFromRow(row)) {
      const normalized = id.trim().toLowerCase();
      if (normalized !== '') {
        ids.add(normalized);
      }
    }
  }
  return ids;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fetchCatalog(
  source: Extract<ModelCatalogSource, { urls: string[] }>,
  key: string,
  ttlMs: number
): Promise<CatalogCache> {
  const failures: string[] = [];
  for (const [index, url] of source.urls.entries()) {
    try {
      const response = await axios.get<unknown>(url, {
        timeout: FETCH_TIMEOUT_MS,
        headers: { Accept: 'application/json' },
        validateStatus: () => true,
      });
      if (response.status !== 200) {
        failures.push(`${url} answered HTTP ${response.status}`);
        continue;
      }
      const body =
        typeof response.data === 'string'
          ? (JSON.parse(response.data) as unknown)
          : response.data;
      const ids = parseModelCatalog(body);
      if (ids.size === 0) {
        failures.push(`${url} returned an empty catalog`);
        continue;
      }
      if (index > 0) {
        logger.warn(
          `InferenceLab model catalog: ${failures.join('; ')}. Using fallback ${url}.`
        );
      }
      logger.info(
        `InferenceLab model catalog loaded from ${url}: ${ids.size} model ids.`
      );
      return { key, ids, url, expiresAt: Date.now() + ttlMs };
    } catch (error) {
      failures.push(`${url} failed: ${describeError(error)}`);
    }
  }
  throw new ModelCatalogError(
    `Could not load the InferenceLab model catalog (${failures.join('; ')}). ` +
      'The SDK only accepts models from this catalog and does not run without it. ' +
      'Set MODEL_CATALOG_URL to a reachable catalog URL, or set MODEL_CATALOG_URL=off to disable the catalog gate (for example on self-hosted setups).'
  );
}

/**
 * Make sure a fresh catalog is loaded (no-op while the cached one is within
 * its TTL). Returns the catalog ids, or null when the gate is off.
 * Throws ModelCatalogError when the gate is on and no catalog can be loaded.
 */
export async function ensureModelCatalog(
  env: NodeJS.ProcessEnv = process.env
): Promise<Set<string> | null> {
  const source = resolveModelCatalogSource(env);
  if (source.mode === 'off') {
    return null;
  }
  const key = source.urls.join(' ');
  if (cache !== null && cache.key === key && Date.now() < cache.expiresAt) {
    return cache.ids;
  }
  if (inFlight?.key !== key) {
    const ttlMs = resolveModelCatalogTtlMs(env);
    const promise = fetchCatalog(source, key, ttlMs)
      .then(loaded => {
        cache = loaded;
        return loaded;
      })
      .catch((error: unknown) => {
        if (cache !== null && cache.key === key) {
          // Keep serving the previous catalog; retry after a back-off.
          cache.expiresAt = Date.now() + Math.min(ttlMs, REFRESH_RETRY_MS);
          logger.warn(
            `InferenceLab model catalog refresh failed, keeping the previous catalog: ${describeError(error)}`
          );
          return cache;
        }
        throw error;
      })
      .finally(() => {
        if (inFlight?.promise === promise) {
          inFlight = null;
        }
      });
    inFlight = { key, promise };
  }
  return (await inFlight.promise).ids;
}

/**
 * The loaded catalog ids for the current MODEL_CATALOG_URL, or null when the
 * gate is off. Synchronous: serves the cached catalog even if it is past its
 * TTL (the async entry points refresh it). Throws when the gate is on but no
 * catalog has been loaded, so a model is never accepted ungated.
 */
export function getActiveModelCatalog(
  env: NodeJS.ProcessEnv = process.env
): Set<string> | null {
  const source = resolveModelCatalogSource(env);
  if (source.mode === 'off') {
    return null;
  }
  if (cache === null || cache.key !== source.urls.join(' ')) {
    throw new ModelCatalogError(
      'The InferenceLab model catalog is not loaded. Create the client with createInstance() (it loads the catalog), ' +
        'or set MODEL_CATALOG_URL=off to disable the catalog gate.'
    );
  }
  return cache.ids;
}

/** Whether the catalog gate is on (MODEL_CATALOG_URL is not an opt-out value). */
export function isModelCatalogActive(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return resolveModelCatalogSource(env).mode !== 'off';
}

/** Test hook: drop the cached catalog and any in-flight fetch. */
export function resetModelCatalogCache(): void {
  cache = null;
  inFlight = null;
}
