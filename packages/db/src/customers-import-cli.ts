import { readFile, stat } from 'node:fs/promises';
import { z } from 'zod';
import { resetPool } from './pool.ts';
import { loadDbCliEnv } from './cli-env.ts';
import {
  MAX_IMPORT_FILE_BYTES,
  applyCustomerImport,
  parseCustomerFile,
  previewCustomerImport,
} from './customers-import.ts';

const ArgumentsSchema = z.object({
  tenantId: z.string().uuid(),
  file: z.string().min(1),
  apply: z.boolean(),
  extraColumns: z.array(z.string().min(1)).default([]),
}).strict();

function parseArguments(argv: readonly string[]): z.infer<typeof ArgumentsSchema> {
  let tenantId: string | undefined;
  let file: string | undefined;
  let apply = false;
  let extraColumns: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--apply' && !apply) {
      apply = true;
      continue;
    }
    if (argument === '--extra-columns') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--extra-columns requires a comma-separated list.');
      }
      index += 1;
      extraColumns = value.split(',').map(column => column.trim()).filter(Boolean);
      continue;
    }
    if (argument !== '--tenant' && argument !== '--file') {
      throw new Error(
        'Usage: pnpm customers:import --tenant <uuid> --file <path.csv|json> [--apply] [--extra-columns a,b]',
      );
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
    } else {
      if (file) {
        throw new Error('--file may be specified only once.');
      }
      file = value;
    }
  }
  return ArgumentsSchema.parse({ tenantId, file, apply, extraColumns });
}

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const info = await stat(args.file);
  if (!info.isFile()) {
    throw new Error('--file must be a regular file.');
  }
  if (info.size > MAX_IMPORT_FILE_BYTES) {
    throw new Error(`File exceeds the ${MAX_IMPORT_FILE_BYTES}-byte limit.`);
  }
  const content = await readFile(args.file, 'utf8');
  const parsed = parseCustomerFile(args.file, content, args.extraColumns);

  console.log(`Parsed ${parsed.records.length} valid row(s).`);
  for (const issue of parsed.issues) {
    console.log(`  invalid row ${issue.row}: fields ${issue.fields.join(', ')}`);
  }
  if (parsed.duplicates.length > 0) {
    console.log(`Duplicate customer_ref values: ${parsed.duplicates.join(', ')}`);
    throw new Error('Import rejected: duplicate customer_ref values.');
  }
  if (parsed.issues.length > 0 || parsed.records.length === 0) {
    if (parsed.records.length === 0) {
      throw new Error('Import rejected: no valid rows.');
    }
    throw new Error('Import rejected: fix invalid rows and re-run.');
  }

  loadDbCliEnv();
  try {
    const plan = await previewCustomerImport(args.tenantId, parsed.records);
    console.log(
      `Plan: ${plan.toInsert.length} insert(s), ${plan.toUpdate.length} update(s), ` +
        `${plan.unchanged} unchanged.`,
    );
    if (!args.apply) {
      console.log('Dry run only; pass --apply to write changes.');
      return;
    }
    const counts = await applyCustomerImport(args.tenantId, parsed.records);
    console.log(
      `Applied: ${counts.inserted} inserted, ${counts.updated} updated, ` +
        `${counts.unchanged} unchanged.`,
    );
  } finally {
    await resetPool();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown failure.';
  console.error(`Customer import failed: ${message}`);
  process.exitCode = 1;
});
