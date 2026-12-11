// Count the rows of a CSV document by the value of their first field.
//
// One pass over the raw bytes: no decoding of the document, no split, no array
// of rows, and no string per row either. Each distinct value is held as a byte
// range of the document in an open-addressing table keyed by its own hash, so
// a row costs a memchr for the line, a memchr for the first comma and a hash of
// the field, and nothing is allocated until the answer is built. The values are
// turned into latin1 strings (one character per byte) only once each, at the
// end, so sorting them as strings is sorting them by UTF-8 bytes.
//
//   node main.ts <infile> <outfile>
//   MAKEFUN_INPUT_DIR=/input MAKEFUN_OUTPUT_DIR=/output node main.ts

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LF = 10;
const COMMA = 44;
const CR = 13;
const PRIME = 0x01000193;

const HERE = dirname(fileURLToPath(import.meta.url));

/** Whether the `len` bytes at `a` and at `b` are the same. */
function same(buf: Buffer, a: number, b: number, len: number): boolean {
  for (let k = 0; k < len; k += 1) if (buf[a + k] !== buf[b + k]) return false;
  return true;
}

/**
 * The answer for one document: for every distinct first-field value, the value,
 * one space and its row count, in ascending order of the values' UTF-8 bytes,
 * each line ended by LF. The returned string is latin1 (one character per
 * byte), so it must be written with the latin1 encoding.
 */
export function tally(buf: Buffer): string {
  const n = buf.length;
  if (n === 0) return '';

  // Open addressing, linear probing, at most half full. `slots` holds an entry
  // number, or -1; the entries hold the field's byte range and its count.
  let cap = 1024;
  let mask = cap - 1;
  let slots = new Int32Array(cap).fill(-1);
  let entryCap = 256;
  let starts = new Int32Array(entryCap);
  let lens = new Int32Array(entryCap);
  let counts = new Int32Array(entryCap);
  let hashes = new Int32Array(entryCap);
  let size = 0;

  function growSlots(): void {
    cap <<= 1;
    mask = cap - 1;
    slots = new Int32Array(cap).fill(-1);
    for (let e = 0; e < size; e += 1) {
      let i = hashes[e] & mask;
      while (slots[i] !== -1) i = (i + 1) & mask;
      slots[i] = e;
    }
  }

  function growEntries(): void {
    entryCap <<= 1;
    const s2 = new Int32Array(entryCap);
    s2.set(starts);
    starts = s2;
    const l2 = new Int32Array(entryCap);
    l2.set(lens);
    lens = l2;
    const c2 = new Int32Array(entryCap);
    c2.set(counts);
    counts = c2;
    const h2 = new Int32Array(entryCap);
    h2.set(hashes);
    hashes = h2;
  }

  let nextComma = -1;
  let commaSearched = false;
  let pos = 0;
  while (pos < n) {
    const lf = buf.indexOf(LF, pos);
    const closed = lf !== -1;
    const end = closed ? lf : n;
    // The first comma at or after this row's start, cached across rows: a fresh
    // indexOf per row rescanning the rest of the file is quadratic on a
    // document with no commas at all. Once -1, no later row can have one.
    if (!commaSearched || (nextComma !== -1 && nextComma < pos)) {
      nextComma = buf.indexOf(COMMA, pos);
      commaSearched = true;
    }
    let fieldEnd = nextComma !== -1 && nextComma < end ? nextComma : end;
    // A CR before the LF that closed the row belongs to the ending, not to the
    // value; a CR anywhere else (a lone CR inside the line, a CR as the last
    // byte of a row with no LF) stays in the value.
    if (fieldEnd === end && closed && fieldEnd > pos && buf[fieldEnd - 1] === CR) fieldEnd -= 1;
    const len = fieldEnd - pos;

    // Four independent FNV lanes: a single lane is a serial chain of imuls, and
    // on a 4,000-byte field that chain, not the bytes, is the cost. The lanes
    // are assigned by position within the field, so equal bytes hash equal.
    let h0 = 0x811c9dc5 | 0;
    let h1 = 0x01000193 | 0;
    let h2 = 0x9e3779b1 | 0;
    let h3 = 0x85ebca6b | 0;
    let i = pos;
    const last4 = fieldEnd - 3;
    for (; i < last4; i += 4) {
      h0 = Math.imul(h0 ^ buf[i], PRIME);
      h1 = Math.imul(h1 ^ buf[i + 1], PRIME);
      h2 = Math.imul(h2 ^ buf[i + 2], PRIME);
      h3 = Math.imul(h3 ^ buf[i + 3], PRIME);
    }
    for (; i < fieldEnd; i += 1) h0 = Math.imul(h0 ^ buf[i], PRIME);
    // FNV's low bits are barely mixed (bit 0 is a plain XOR of the input bits),
    // and the low bits are what index the table: without this finalizer the
    // slots cluster and probing goes quadratic. This is murmur3's fmix32.
    let hash = (h0 ^ h1 ^ h2 ^ h3) | 0;
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x85ebca6b);
    hash ^= hash >>> 13;
    hash = Math.imul(hash, 0xc2b2ae35);
    hash ^= hash >>> 16;

    if ((size + 1) * 2 > cap) growSlots();
    if (size === entryCap) growEntries();

    let idx = hash & mask;
    let e = slots[idx];
    while (e !== -1 && !(hashes[e] === hash && lens[e] === len && same(buf, starts[e], pos, len))) {
      idx = (idx + 1) & mask;
      e = slots[idx];
    }
    if (e === -1) {
      const fresh = size;
      size += 1;
      starts[fresh] = pos;
      lens[fresh] = len;
      counts[fresh] = 1;
      hashes[fresh] = hash;
      slots[idx] = fresh;
    } else {
      counts[e] += 1;
    }
    pos = end + 1;
  }

  // One latin1 string per distinct value: a Map key's string order is then
  // exactly the byte order the answer is printed in, and the default
  // comparator sorts it that way, prefix first.
  const keys = new Array<string>(size);
  const countOf = new Map<string, number>();
  for (let e = 0; e < size; e += 1) {
    const key = buf.toString('latin1', starts[e], starts[e] + lens[e]);
    keys[e] = key;
    countOf.set(key, counts[e]);
  }
  keys.sort();
  const lines = new Array<string>(size);
  for (let i = 0; i < size; i += 1) lines[i] = keys[i] + ' ' + countOf.get(keys[i]);
  return lines.join('\n') + '\n';
}

function fail(message: string): void {
  process.stderr.write('csv-tally: ' + message + '\n');
  process.exit(1);
}

/** The one regular file in `dir` (sorted, so a directory holding more is still deterministic), or null. */
function onlyFile(dir: string): string | null {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const files = entries.filter((e) => e.isFile()).map((e) => e.name).sort();
  return files.length === 0 ? null : join(dir, files[0]);
}

function writeAnswer(file: string, answer: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, answer, 'latin1');
}

function main(): void {
  const argv = process.argv;
  const positional =
    argv.length > 3 && argv[2] !== undefined && argv[3] !== undefined && argv[2] !== '' && argv[3] !== '';

  let inFile: string;
  let outFile: string;
  let stem: string;
  if (positional) {
    inFile = argv[2];
    outFile = argv[3];
    stem = basename(inFile, extname(inFile));
  } else {
    const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
    const found = onlyFile(inDir);
    if (found === null) fail('no input file in ' + inDir);
    inFile = found;
    stem = basename(inFile, extname(inFile));
    const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
    outFile = join(outDir, stem + '.out');
  }

  let buf: Buffer;
  try {
    buf = readFileSync(inFile);
  } catch (err) {
    fail('cannot read ' + inFile + ': ' + (err as Error).message);
    return;
  }

  const answer = tally(buf);

  if (positional) {
    try {
      writeAnswer(outFile, answer);
    } catch (err) {
      fail('cannot write ' + outFile + ': ' + (err as Error).message);
    }
    return;
  }

  try {
    writeAnswer(outFile, answer);
  } catch {
    // The output directory is not writable: fall back to <repo>/output.
    const fallback = join(HERE, 'output', stem + '.out');
    try {
      writeAnswer(fallback, answer);
    } catch (err) {
      fail('cannot write ' + outFile + ' or ' + fallback + ': ' + (err as Error).message);
    }
  }
}

const invoked = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) main();
