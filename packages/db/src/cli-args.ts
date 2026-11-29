import { z } from 'zod';

interface DocsIngestArgs {
  tenantId: string;
  path?: string;
  urls: string[];
  live: boolean;
}

export function parseDocsIngestArgs(argv: readonly string[]): DocsIngestArgs {
  let tenantId: string | undefined;
  let path: string | undefined;
  const urls: string[] = [];
  let live = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--live') {
      live = true;
      continue;
    }
    if (argument !== '--tenant' && argument !== '--path' && argument !== '--url') {
      throw new Error('Use --tenant <uuid>, --path <folder>, repeated --url <public-url>, and optional --live.');
    }
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`${argument} requires a value.`);
    }
    index += 1;
    if (argument === '--tenant') {
      if (tenantId) {
        throw new Error('--tenant may be specified only once.');
      }
      tenantId = value;
    } else if (argument === '--path') {
      if (path) {
        throw new Error('--path may be specified only once.');
      }
      path = value;
    } else {
      urls.push(value);
    }
  }
  const parsedTenantId = z.string().uuid().parse(tenantId);
  if (!path && urls.length === 0) {
    throw new Error('Provide --path <folder> or at least one --url <public-url>.');
  }
  return { tenantId: parsedTenantId, path, urls, live };
}

export function requiresSeedApply(argv: readonly string[]): boolean {
  if (argv.some(argument => argument !== '--apply')) {
    throw new Error('Usage: pnpm db:seed-tenant --apply');
  }
  return argv.includes('--apply');
}
