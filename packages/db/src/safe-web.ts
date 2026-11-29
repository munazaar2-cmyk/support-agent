import { lookup as dnsLookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { z } from 'zod';

const MAX_REDIRECTS = 4;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ROBOTS_BYTES = 100_000;
const URL_SCHEMA = z.string().url();

export interface SafeWebResponse {
  url: URL;
  statusCode: number;
  contentType: string;
  body: string;
}

interface ResponseRules {
  userAgents: string[];
  rules: Array<{ allow: boolean; path: string }>;
}

function isPublicIpv4(address: string): boolean {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  const [first, second, third] = octets;
  if (first === undefined || second === undefined || third === undefined) {
    return false;
  }
  return !(
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second !== undefined && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second !== undefined && second >= 16 && second <= 31) ||
    (first === 192 && (second === 168 || (second === 0 && third <= 2))) ||
    (first === 198 && second !== undefined && (second === 18 || second === 19 || second === 51)) ||
    (first === 203 && second === 0 && third === 113) ||
    first >= 224
  );
}

export function isPublicIpAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    return isPublicIpv4(address);
  }
  if (version !== 6) {
    return false;
  }
  const normalized = address.toLowerCase();
  if (normalized.includes('.')) {
    return false;
  }
  const [leftAddress = '', rightAddress] = normalized.split('::');
  const leftParts = leftAddress ? leftAddress.split(':') : [];
  const rightParts = rightAddress ? rightAddress.split(':') : [];
  const missingParts = 8 - leftParts.length - rightParts.length;
  const expanded = rightAddress === undefined
    ? leftParts
    : [
      ...leftParts,
      ...Array.from({ length: missingParts }, () => '0'),
      ...rightParts,
    ];
  const first = Number.parseInt(expanded[0] ?? '', 16);
  const second = Number.parseInt(expanded[1] ?? '', 16);
  if (!Number.isInteger(first) || !Number.isInteger(second)) {
    return false;
  }
  return !(
    first < 0x2000 ||
    first > 0x3fff ||
    (first === 0x2001 && second <= 0x01ff) ||
    (first === 0x2001 && second === 0x0db8) ||
    first === 0x2002 ||
    (first === 0x3fff && second <= 0x0fff)
  );
}

export function validatePublicHttpUrl(rawUrl: string): URL {
  const url = new URL(URL_SCHEMA.parse(rawUrl));
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only public HTTP and HTTPS URLs are allowed.');
  }
  if (url.username || url.password) {
    throw new Error('URLs containing credentials are not allowed.');
  }
  if (url.hostname.includes('%')) {
    throw new Error('Scoped IP addresses are not allowed.');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new Error('The URL host is not public.');
  }
  if (isIP(hostname) && !isPublicIpAddress(hostname)) {
    throw new Error('The URL host is not public.');
  }
  url.hash = '';
  return url;
}

async function lookupPublicAddresses(hostname: string): Promise<LookupAddress[]> {
  const addresses = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) }]
    : await dnsLookup(hostname, { all: true, verbatim: true });
  if (addresses.length === 0 || addresses.some(entry => !isPublicIpAddress(entry.address))) {
    throw new Error('The URL host did not resolve exclusively to public IP addresses.');
  }
  return addresses;
}

function createPinnedLookup(address: LookupAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (typeof options === 'object' && options.all) {
      callback(null, [address]);
      return;
    }
    callback(null, address.address, address.family);
  };
}

interface RawResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function requestOnce(url: URL, address: LookupAddress, maxBytes: number): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const requestFn = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const request = requestFn(url, {
      method: 'GET',
      headers: {
        'user-agent': 'SaaS-Support-Agent-Docs/1.0',
        accept: 'text/html, text/plain, text/markdown, application/xhtml+xml',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      lookup: createPinnedLookup(address),
    }, response => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      response.on('data', (value: Buffer | string) => {
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
          request.destroy(new Error('The response exceeded the configured size limit.'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        resolve({
          statusCode: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks),
        });
      });
      response.on('error', reject);
    });
    request.on('error', reject);
    request.end();
  });
}

async function requestPublicUrl(
  rawUrl: string,
  maxBytes: number,
  authorizeRedirect?: (url: URL) => Promise<void>,
): Promise<SafeWebResponse> {
  let url = validatePublicHttpUrl(rawUrl);
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const addresses = await lookupPublicAddresses(url.hostname.replace(/^\[|\]$/g, ''));
    const address = addresses[0];
    if (!address) {
      throw new Error('The URL host did not resolve.');
    }
    const response = await requestOnce(url, address, maxBytes);
    const location = response.headers.location;
    if (
      [301, 302, 303, 307, 308].includes(response.statusCode) &&
      typeof location === 'string'
    ) {
      if (redirectCount === MAX_REDIRECTS) {
        throw new Error('The URL exceeded the redirect limit.');
      }
      url = validatePublicHttpUrl(new URL(location, url).toString());
      await authorizeRedirect?.(url);
      continue;
    }
    return {
      url,
      statusCode: response.statusCode,
      contentType: typeof response.headers['content-type'] === 'string'
        ? response.headers['content-type']
        : '',
      body: response.body.toString('utf8'),
    };
  }
  throw new Error('The URL exceeded the redirect limit.');
}

export function parseRobotsRules(text: string): ResponseRules[] {
  const groups: ResponseRules[] = [];
  let current: ResponseRules | null = null;
  let hasRules = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.split('#', 1)[0]?.trim() ?? '';
    if (!line) {
      continue;
    }
    const separator = line.indexOf(':');
    if (separator <= 0) {
      continue;
    }
    const directive = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (directive === 'user-agent') {
      if (!value) {
        continue;
      }
      if (!current || hasRules) {
        current = { userAgents: [], rules: [] };
        groups.push(current);
        hasRules = false;
      }
      current.userAgents.push(value.toLowerCase());
      continue;
    }
    if ((directive === 'allow' || directive === 'disallow') && value && current) {
      current.rules.push({ allow: directive === 'allow', path: value });
      hasRules = true;
    }
  }
  return groups;
}

export function robotsAllows(groups: readonly ResponseRules[], path: string): boolean {
  const isMatchingAgent = (agent: string): boolean =>
    agent !== '*' && 'saas-support-agent-docs'.includes(agent);
  const specificGroups = groups.filter(group =>
    group.userAgents.some(isMatchingAgent),
  );
  const bestSpecificLength = specificGroups.reduce(
    (best, group) => Math.max(
      best,
      ...group.userAgents
        .filter(isMatchingAgent)
        .map(agent => agent.length),
    ),
    0,
  );
  const matchingGroups = bestSpecificLength > 0
    ? specificGroups.filter(group =>
      group.userAgents.some(agent => isMatchingAgent(agent) && agent.length === bestSpecificLength),
    )
    : groups.filter(group => group.userAgents.includes('*'));
  const rules = matchingGroups.flatMap(group => group.rules).filter(rule => {
    const escaped = rule.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    const end = rule.path.endsWith('$') ? '$' : '';
    const pattern = end ? escaped.slice(0, -2) : escaped;
    return new RegExp(`^${pattern}${end}`).test(path);
  });
  const mostSpecific = rules.reduce<(typeof rules)[number] | undefined>((best, rule) => {
    const ruleLength = rule.path.replace(/[*$]/g, '').length;
    const bestLength = best?.path.replace(/[*$]/g, '').length ?? -1;
    return ruleLength > bestLength || (ruleLength === bestLength && rule.allow)
      ? rule
      : best;
  }, undefined);
  return mostSpecific?.allow ?? true;
}

export class PublicUrlLoader {
  private readonly robotsCache = new Map<string, Promise<ResponseRules[]>>();

  constructor(
    private readonly maxPageBytes = 1_000_000,
    private readonly maxRobotsBytes = MAX_ROBOTS_BYTES,
  ) {}

  async fetch(rawUrl: string): Promise<SafeWebResponse> {
    const url = validatePublicHttpUrl(rawUrl);
    await this.assertRobotsAllows(url);
    const response = await requestPublicUrl(
      url.toString(),
      this.maxPageBytes,
      target => this.assertRobotsAllows(target),
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new Error(`The public page returned HTTP ${response.statusCode}.`);
    }
    return response;
  }

  private async assertRobotsAllows(url: URL): Promise<void> {
    const rules = await this.getRobotsRules(url);
    if (!robotsAllows(rules, `${url.pathname}${url.search}`)) {
      throw new Error('The site robots.txt disallows this page.');
    }
  }

  private getRobotsRules(url: URL): Promise<ResponseRules[]> {
    const origin = url.origin;
    const cached = this.robotsCache.get(origin);
    if (cached) {
      return cached;
    }
    const rulesPromise = this.loadRobotsRules(url);
    this.robotsCache.set(origin, rulesPromise);
    return rulesPromise;
  }

  private async loadRobotsRules(url: URL): Promise<ResponseRules[]> {
    const robotsUrl = new URL('/robots.txt', url);
    try {
      const response = await requestPublicUrl(robotsUrl.toString(), this.maxRobotsBytes);
      if (response.statusCode === 404 || response.statusCode === 410) {
        return [];
      }
      if (response.statusCode === 401 || response.statusCode === 403) {
        return [{ userAgents: ['*'], rules: [{ allow: false, path: '/' }] }];
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error('The site robots.txt could not be read safely.');
      }
      return parseRobotsRules(response.body);
    } catch (error: unknown) {
      this.robotsCache.delete(url.origin);
      throw error;
    }
  }
}

export const safeWebLimits = {
  maxPages: 100,
  maxPageBytes: 1_000_000,
  maxRobotsBytes: MAX_ROBOTS_BYTES,
  requestTimeoutMs: REQUEST_TIMEOUT_MS,
  maxRedirects: MAX_REDIRECTS,
} as const;
