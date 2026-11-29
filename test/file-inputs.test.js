import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readInputFiles } from '../bridge/file-inputs.js';

test('selected file payloads retain bytes and names; directories, missing and oversized files fail closed', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'chrome-upload-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'frame 08.png');
  await writeFile(file, Buffer.from([0, 1, 128, 255]));
  assert.deepEqual(await readInputFiles([file]), [
    { name: 'frame 08.png', type: 'image/png', data: 'AAGA/w==' },
  ]);
  await assert.rejects(readInputFiles(['relative.png']), /absolute/);
  await assert.rejects(readInputFiles([directory]), /regular/);
  await assert.rejects(readInputFiles([path.join(directory, 'absent.png')]));
  await assert.rejects(readInputFiles([]), /1–10/);
  await writeFile(file, Buffer.alloc(10 * 1024 * 1024 + 1));
  await assert.rejects(readInputFiles([file]), /10 MiB/);
});
