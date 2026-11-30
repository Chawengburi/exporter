import { lookup as dnsLookup } from 'node:dns/promises';
import { PREFLIGHT_TAG } from './failure-kind.ts';

/**
 * "Can we reach the site at all?" — asked once at the start of a scheduled round, before a browser is opened.
 *
 * Why: when DNS or the network is down, every report of the round used to fail on its own (108 failures for one outage, 25 Nov 2026) after minutes of
 * retries. One quick probe lets the round stop at once with ONE reason that is recorded like "login failed for the whole round".
 *
 * Small on purpose: DNS lookup, then one GET of the site's front page. No waiting, no retry loop — it would not have helped the outages seen so far
 * (hours long, or rounds that never started). It never touches a login page (FoodStory limits logins). Any HTTP answer counts as reachable: a 5xx is
 * the site's problem, and the login/export steps report it properly.
 * Total budget is dnsMs + httpMs (13 s by default). All network access is injectable so tests never use the network.
 */

export type PreflightTarget = { readonly name: string; readonly url: string };
export type PreflightDeps = {
  readonly lookup: (host: string) => Promise<unknown>;
  /** resolves when the server answered with any HTTP status; rejects otherwise */
  readonly get: (url: string, timeoutMs: number) => Promise<void>;
};
export type PreflightBudget = { readonly dnsMs: number; readonly httpMs: number };
export type PreflightResult = { readonly ok: true } | { readonly ok: false; readonly detail: string };

export const DEFAULT_BUDGET: PreflightBudget = { dnsMs: 5_000, httpMs: 8_000 };

const DEFAULT_DEPS: PreflightDeps = {
  lookup: (host) => dnsLookup(host),
  get: async (url, timeoutMs) => {
    const res = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    await res.body?.cancel();
  },
};

/** The kill switch: `EXPORTER_PREFLIGHT=off` — for a machine where this node process cannot reach a site that the browser can (e.g. a proxy only the browser uses). */
export function preflightEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env['EXPORTER_PREFLIGHT'] ?? '').trim().toLowerCase() !== 'off';
}

class TimedOut extends Error {}

async function within<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimedOut()), ms);
  });
  try {
    return await Promise.race([task, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A readable reason for a failed probe. Node's fetch wraps the system error in `cause`, and on a dual-stack host that cause is an AggregateError with an
 * EMPTY message (one error per address), so the message alone is not enough: message, then the first sub-error's message, then the code, then the name.
 */
function describe(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.message !== '') return err.message;
  if (err instanceof AggregateError) {
    for (const sub of err.errors) {
      const text = describe(sub);
      if (text !== '' && text !== 'Error') return text;
    }
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && code !== '' ? code : err.name;
}
const causeText = (err: unknown): string => describe(err instanceof Error && err.cause !== undefined ? err.cause : err);

export async function checkReachable(
  target: PreflightTarget,
  deps: PreflightDeps = DEFAULT_DEPS,
  budget: PreflightBudget = DEFAULT_BUDGET,
): Promise<PreflightResult> {
  const host = new URL(target.url).hostname;
  const fail = (reason: string): PreflightResult => ({ ok: false, detail: `${target.name} is unreachable — ${reason} ${PREFLIGHT_TAG}` });
  try {
    await within(deps.lookup(host), budget.dnsMs);
  } catch (err) {
    return fail(err instanceof TimedOut ? `getaddrinfo EAI_AGAIN ${host} (the lookup did not answer within ${budget.dnsMs} ms)` : causeText(err));
  }
  try {
    await within(deps.get(target.url, budget.httpMs), budget.httpMs);
  } catch (err) {
    return fail(err instanceof TimedOut ? `no HTTP answer from ${target.url} within ${budget.httpMs} ms (ETIMEDOUT)` : causeText(err));
  }
  return { ok: true };
}
