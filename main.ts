// Count the rows of a CSV document by the value of their first field.
//
// One pass over the raw bytes: no decoding of the document, no split, no array
// of rows. Each row costs a memchr for the line, a memchr for the first comma,
// and a hash of the field's own bytes in place. The counts live in an
// open-addressing table of byte ranges into the document, so a row allocates
// nothing at all: no string, no key object, no entry. Only the distinct values
// become strings, once, after the scan, and only they are sorted. They are one
// character per byte, so the default comparator's order is their UTF-8 byte
// order, prefix first.
//
//   node main.ts <infile> <outfile>
//   MAKEFUN_INPUT_DIR=/input MAKEFUN_OUTPUT_DIR=/output node main.ts

const { mkdirSync, readFileSync, readdirSync, writeFileSync } = require('node:fs');
const { basename, dirname, extname, join, resolve } = require('node:path');

const LF = 10;
const COMMA = 44;
const CR = 13;

const HERE = dirname(__filename);

/**
 * The answer for one document: for every distinct first-field value, the value,
 * one space and its row count, in ascending order of the values' UTF-8 bytes,
 * each line ended by LF. The returned string is latin1 (one character per
 * byte), so it must be written with the latin1 encoding.
 */
/**
 * The answer for one document: for every distinct first-field value, the value,
 * one space and its row count, in ascending order of the values' UTF-8 bytes,
 * each line ended by LF.
 *
 * The counts live in an open-addressing table of byte ranges into the document
 * itself, so a row is hashed in place and never allocates a string. Only the
 * distinct keys are materialised, once, after the scan.
 */
function tally(buf: Buffer): string {
  const n = buf.length;
  if (n === 0) return '';

  let cap = 4096;
  let mask = cap - 1;
  let hashes = new Int32Array(cap);
  let starts = new Int32Array(cap);
  let lens = new Int32Array(cap);
  let counts = new Int32Array(cap);
  lens.fill(-1);

  // One entry per distinct key, in the order first seen: the byte range and the
  // slot holding its count.
  let keyStart: number[] = [];
  let keyLen: number[] = [];
  let keySlot: number[] = [];
  let distinct = 0;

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
    // FNV-1a over the field's own bytes: no string, no copy. Kept signed, so it
    // compares equal to what Int32Array stores; an empty field would otherwise
    // keep the unsigned basis and never match its own slot.
    let h = 0x811c9dc5 | 0;
    for (let i = pos; i < fieldEnd; i += 1) {
      h ^= buf[i];
      h = Math.imul(h, 0x01000193);
    }

    let slot = h & mask;
    for (;;) {
      const slen = lens[slot];
      if (slen === -1) {
        lens[slot] = len;
        starts[slot] = pos;
        hashes[slot] = h;
        counts[slot] = 1;
        keyStart.push(pos);
        keyLen.push(len);
        keySlot.push(slot);
        distinct += 1;
        break;
      }
      if (slen === len && hashes[slot] === h) {
        const off = starts[slot];
        let i = 0;
        while (i < len && buf[off + i] === buf[pos + i]) i += 1;
        if (i === len) {
          counts[slot] += 1;
          break;
        }
      }
      slot = (slot + 1) & mask;
    }

    if (distinct * 2 >= cap) {
      // Grow and reinsert every live entry from its stored hash.
      const ncap = cap * 2;
      const nmask = ncap - 1;
      const nhashes = new Int32Array(ncap);
      const nstarts = new Int32Array(ncap);
      const nlens = new Int32Array(ncap);
      const ncounts = new Int32Array(ncap);
      nlens.fill(-1);
      for (let s = 0; s < cap; s += 1) {
        if (lens[s] === -1) continue;
        let t = hashes[s] & nmask;
        while (nlens[t] !== -1) t = (t + 1) & nmask;
        nlens[t] = lens[s];
        nstarts[t] = starts[s];
        nhashes[t] = hashes[s];
        ncounts[t] = counts[s];
      }
      for (let i = 0; i < distinct; i += 1) {
        const s = keySlot[i];
        let t = hashes[s] & nmask;
        while (nlens[t] !== -1 && !(nlens[t] === lens[s] && nstarts[t] === starts[s])) t = (t + 1) & nmask;
        keySlot[i] = t;
      }
      cap = ncap;
      mask = nmask;
      hashes = nhashes;
      starts = nstarts;
      lens = nlens;
      counts = ncounts;
    }

    pos = end + 1;
  }

  // Only the distinct keys become strings, and only here. One byte per
  // character, so the default comparator's order is the UTF-8 byte order.
  const pairs: string[] = new Array(distinct);
  for (let i = 0; i < distinct; i += 1) {
    const start = keyStart[i];
    pairs[i] = buf.toString('latin1', start, start + keyLen[i]);
  }
  const order: number[] = new Array(distinct);
  for (let i = 0; i < distinct; i += 1) order[i] = i;
  order.sort((a, b) => (pairs[a] < pairs[b] ? -1 : pairs[a] > pairs[b] ? 1 : 0));

  let answer = '';
  for (let i = 0; i < distinct; i += 1) {
    const k = order[i];
    answer += pairs[k] + ' ' + counts[keySlot[k]] + '\n';
  }
  return answer;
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

module.exports = { tally };

if (require.main === module) main();
