import fs from 'node:fs';

/** Read the tail, aligning the start to the preceding newline for parsing.
 * A giant reply crossing the boundary must survive even if followed by turn.completed.
 * Plain log previews can instead use a strict byte window and mark the partial line. */
export function eventWindow(file: string, budget: number, allowPartial = false) {
  if (!fs.existsSync(file)) return { lines: [], truncated: false, partial: false };
  const fd = fs.openSync(file, 'r');
  try {
    const end = fs.fstatSync(fd).size;
    let start = Math.max(0, end - budget);
    if (start && !allowPartial) {
      const block = Buffer.alloc(64 * 1024);
      while (start > 0) {
        const length = Math.min(block.length, start);
        start -= length;
        const read = fs.readSync(fd, block, 0, length, start);
        const newline = block.subarray(0, read).lastIndexOf(10);
        if (newline >= 0) {
          start += newline + 1;
          break;
        }
      }
    }
    const data = Buffer.alloc(end - start);
    let read = 0;
    while (read < data.length) {
      const n = fs.readSync(fd, data, read, data.length - read, start + read);
      if (!n) break;
      read += n;
    }
    let offset = 0;
    while ((data[offset] & 0xc0) === 0x80) offset++;
    const lines = data.toString('utf8', offset, read).split('\n');
    return { lines, truncated: start > 0, partial: allowPartial && start > 0 };
  } finally {
    fs.closeSync(fd);
  }
}
