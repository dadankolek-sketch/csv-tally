// Count the rows of a CSV document by the value of their first field.
//
// One pass over the raw bytes: no decoding of the document, no split, no array
// of rows. Each row costs a memchr for the line, a memchr for the first comma
// and one latin1 string of the first field, which is the key of a Map. The Map
// is native and its hash is tuned, so a row pays no probe loop and no grow
// check of our own. The keys are one character per byte, so their string order
// is their UTF-8 byte order, prefix first, and the default comparator is right.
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
function tally(buf: Buffer): string {
  const n = buf.length;
  if (n === 0) return '';

  const counts = new Map<string, number>();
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

    const key = buf.toString('latin1', pos, fieldEnd);
    counts.set(key, (counts.get(key) || 0) + 1);
    pos = end + 1;
  }

  // One-byte-per-character keys sort by UTF-8 bytes under the default
  // comparator, and a prefix comes before what extends it.
  const keys = Array.from(counts.keys()).sort();
  let answer = '';
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    answer += key + ' ' + counts.get(key) + '\n';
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
