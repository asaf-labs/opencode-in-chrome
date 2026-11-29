import { open } from 'node:fs/promises';
import path from 'node:path';

const maximum = 10 * 1024 * 1024;
const types = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

export async function readInputFiles(paths) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 10)
    throw new Error('Choose 1–10 explicit local files.');
  let total = 0;
  const files = [];
  for (const filename of paths) {
    if (typeof filename !== 'string' || !path.isAbsolute(filename))
      throw new Error('File paths must be absolute paths on the MCP machine.');
    const handle = await open(filename, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > maximum - total)
        throw new Error('Choose regular files totaling at most 10 MiB.');
      // Read at most the remaining budget even if the file grows after stat.
      const bytes = Buffer.alloc(maximum - total + 1);
      let size = 0;
      while (size < bytes.length) {
        const result = await handle.read(bytes, size, bytes.length - size, null);
        if (!result.bytesRead) break;
        size += result.bytesRead;
      }
      total += size;
      if (total > maximum) throw new Error('Selected files exceed 10 MiB.');
      files.push({
        name: path.basename(filename),
        type: types[path.extname(filename).toLowerCase()] || 'application/octet-stream',
        data: bytes.subarray(0, size).toString('base64'),
      });
    } finally {
      await handle.close();
    }
  }
  return files;
}
