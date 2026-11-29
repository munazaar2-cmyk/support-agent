import { describe, expect, it } from 'vitest';
import {
  isPublicIpAddress,
  parseRobotsRules,
  PublicUrlLoader,
  robotsAllows,
  validatePublicHttpUrl,
} from './safe-web.ts';

describe('public URL validation', () => {
  it.each([
    '0.1.2.3',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.1.1',
    '172.16.0.1',
    '192.168.1.1',
    '192.0.2.1',
    '198.18.0.1',
    '203.0.113.1',
    '224.0.0.1',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
    'fd12::1',
    'fe80::1',
    '2001:db8::1',
    'ff02::1',
  ])('blocks non-public address %s', address => {
    expect(isPublicIpAddress(address)).toBe(false);
  });

  it('accepts public IP addresses and HTTP(S) URLs without credentials', () => {
    expect(isPublicIpAddress('8.8.8.8')).toBe(true);
    expect(isPublicIpAddress('2606:4700:4700::1111')).toBe(true);
    expect(validatePublicHttpUrl('https://docs.example.com/guide').protocol).toBe('https:');
  });

  it.each([
    'file:///etc/passwd',
    'ftp://example.com/file',
    'http://localhost/',
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://user:pass@example.com/',
  ])('rejects unsafe URL %s before making a request', async url => {
    await expect(new PublicUrlLoader().fetch(url)).rejects.toThrow();
  });
});

describe('robots.txt rules', () => {
  it('honors disallow and the more specific allow rule', () => {
    const rules = parseRobotsRules(
      'User-agent: *\nDisallow: /private\nAllow: /private/public\n',
    );
    expect(robotsAllows(rules, '/private/account')).toBe(false);
    expect(robotsAllows(rules, '/private/public/help')).toBe(true);
    expect(robotsAllows(rules, '/public/help')).toBe(true);
  });

  it('prefers the most specific matching agent group and allows equal-length overrides', () => {
    const groups = parseRobotsRules(
      'User-agent: *\nDisallow: /\n\n' +
        'User-agent: saas-support-agent-docs\nAllow: /public\n',
    );
    expect(robotsAllows(groups, '/private')).toBe(true);

    const tiedRules = parseRobotsRules(
      'User-agent: *\nDisallow: /private\nAllow: /private\n',
    );
    expect(robotsAllows(tiedRules, '/private')).toBe(true);
  });
});
