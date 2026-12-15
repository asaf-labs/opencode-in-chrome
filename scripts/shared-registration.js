import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { applyEdits, modify, parse } from 'jsonc-parser';

// mcp add has no cwd/pool flags. Discover the document it just registered,
// then edit only these fields, retaining JSONC comments and unrelated settings.
export async function configureSharedPooling({ root, project, run }) {
  const command = [process.execPath, path.join(root, 'bridge/shared-main.js')];
  const listing = run('opencode', ['api', 'get', '/api/config'], project, {
    capture: true,
    quiet: true,
  });
  const entries = JSON.parse(listing.stdout);
  const entry = entries.find(
    (item) =>
      item.type === 'document' &&
      JSON.stringify(item.info?.mcp?.servers?.chrome?.command) === JSON.stringify(command),
  );
  if (!entry)
    throw new Error('Cannot locate the registered global Chrome MCP configuration for pooling.');
  const original = await readFile(entry.path, 'utf8');
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : '';
  const document = original.slice(bom.length);
  const errors = [];
  const config = parse(document, errors, { allowTrailingComma: true });
  if (
    errors.length ||
    JSON.stringify(config?.mcp?.servers?.chrome?.command) !== JSON.stringify(command)
  )
    throw new Error('Chrome MCP configuration changed during registration; retry the installer.');
  let updated = document;
  for (const [key, value] of Object.entries({
    cwd: path.resolve(root),
    pool: true,
    protocol: '2026-07-28',
  }))
    updated = applyEdits(
      updated,
      modify(updated, ['mcp', 'servers', 'chrome', key], value, {
        formattingOptions: {
          insertSpaces: true,
          tabSize: 2,
          eol: original.includes('\r\n') ? '\r\n' : '\n',
        },
      }),
    );
  if ((await readFile(entry.path, 'utf8')) !== original)
    throw new Error('OpenCode configuration changed during registration; retry the installer.');
  await writeFile(entry.path, bom + updated);
}
