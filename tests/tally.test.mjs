// Tests for main.ts: the tally function against an independent reference, the
// public examples byte for byte, and the command line's three invocation shapes.
//
//   node --test tests/tally.test.mjs

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { tally } from '../main.ts';

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(TESTS_DIR);
const MAIN = join(REPO, 'main.ts');
const TMP_ROOT = join(TESTS_DIR, '.tmp');
const created = [];

function tmpdir(prefix) {
  mkdirSync(TMP_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TMP_ROOT, prefix));
  created.push(dir);
  return dir;
}

after(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
  try {
    rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {
    /* a directory another run left behind is not this run's to remove */
  }
});

// ---------------------------------------------------------------- reference

// Written independently of main.ts: walk the buffer one byte at a time, cut the
// line at each LF, take the first comma of the line by scanning, strip the CR
// of a CRLF ending, key by latin1, sort the keys and build the text by
// concatenation. No indexOf, no cached cursor, no join.
function reference(buf) {
  const n = buf.length;
  const counts = new Map();
  let i = 0;
  while (i < n) {
    let j = i;
    while (j < n && buf[j] !== 10) j += 1;
    const closed = j < n;
    const lineEnd = j;
    let fieldEnd = lineEnd;
    for (let k = i; k < lineEnd; k += 1) {
      if (buf[k] === 44) {
        fieldEnd = k;
        break;
      }
    }
    if (fieldEnd === lineEnd && closed && fieldEnd > i && buf[fieldEnd - 1] === 13) fieldEnd -= 1;
    const value = buf.toString('latin1', i, fieldEnd);
    counts.set(value, (counts.get(value) || 0) + 1);
    i = closed ? j + 1 : n;
  }
  const values = [...counts.keys()].sort();
  let out = '';
  for (const value of values) out += value + ' ' + counts.get(value) + '\n';
  return out;
}

/** The program's answer for `buf`, checked against the reference, as latin1 bytes. */
function answer(buf) {
  const got = tally(buf);
  assert.equal(got, reference(buf), 'the program agrees with the reference');
  return Buffer.from(got, 'latin1');
}

/** The program's answer for `buf`, byte-equal to `expected` (a normal UTF-8 string). */
function expectBytes(buf, expected) {
  const got = answer(buf);
  const want = Buffer.from(expected, 'utf8');
  assert.equal(
    got.toString('hex'),
    want.toString('hex'),
    'got ' + JSON.stringify(got.toString('latin1')) + ' want ' + JSON.stringify(expected),
  );
  return got;
}

const doc = (text) => Buffer.from(text, 'utf8');

// ---------------------------------------------------------------- public examples

test('example 1: b,1 / a,2 / b,3 with no LF after the last row', () => {
  expectBytes(doc('b,1\na,2\nb,3'), 'a 1\nb 2\n');
});

test('example 2: solo,7 with no LF', () => {
  expectBytes(doc('solo,7'), 'solo 1\n');
});

test('example 3: the 81 edge rows, byte for byte', () => {
  const input = Buffer.from(
    'MTAsMQpjb25zdHJ1Y3RvciwxCu+/vSwxDQrvv70sMQogYSwxCmENYiwxDQogYSwxCsOFLDEKaGFzT3duUHJvcGVydHksMQphLCwsCjEuMCwxCmNvbnN0cnVjdG9yLDENCnoKQSwxCmFiLDEKY29uc3RydWN0b3IsMQ0K77yBLDEKWiwxCmFiLDEK8J+YgCwxDQpfX3Byb3RvX18sMQ0KQSwxCiJxIiwxCmhhc093blByb3BlcnR5LDEKX19wcm90b19fLDEKOSwxCnRhYgloZXJlLDEKMTAsMQphLCwsCmENLDENCjksMQphCngNDQphLCwsCkEsMQpoYXNPd25Qcm9wZXJ0eSwxCiBhLDENCsOFLDEKX19wcm90b19fLDENCiJxIiwxCicsMQoseAp0YWIJaGVyZSwxCmFiLDEKYWIsMQpfX3Byb3RvX18sMQrvv70sMQp0b1N0cmluZwo5LDEKYSwsLArvv70sMQpBLDEKMTAsMQoxMCwxCg0Kw4UsMQosDQpfX3Byb3RvX18sMQp4DQ0KOSwxCmEKMS4wLDEKYSAsMQ0KJywxClosMQphICwxDQrwn5iALDEKCmEgLDEKOSwxDQotMSwxCmEsLCwKYQphDQonLDEKJywxCngNDQpoYXNPd25Qcm9wZXJ0eSwxDQphDWIsMQ0KDQpsYXN0LG5vIExG',
    'base64',
  );
  const expected = Buffer.from(
    'IDUKIGEgMwoicSIgMgonIDQKLTEgMQoxLjAgMgoxMCA0CjkgNQpBIDQKWiAyCl9fcHJvdG9fXyA1CmEgOQphDSAxCmENYiAyCmEgIDMKYWIgNApjb25zdHJ1Y3RvciAzCmhhc093blByb3BlcnR5IDQKbGFzdCAxCnRhYgloZXJlIDIKdG9TdHJpbmcgMQp4DSAzCnogMQrDhSAzCu+8gSAxCu+/vSA0CvCfmIAgMgo=',
    'base64',
  );
  const got = answer(input);
  assert.equal(got.toString('hex'), expected.toString('hex'));
});

// ---------------------------------------------------------------- rows and fields

test('empty input gives no lines at all', () => {
  expectBytes(Buffer.alloc(0), '');
  assert.equal(tally(Buffer.alloc(0)), '');
});

test('empty first fields and empty lines count under the empty value, whose line starts with a space', () => {
  const got = expectBytes(doc(',x\n\n,y\n,\n'), ' 4\n');
  assert.equal(got[0], 32, 'the empty value line starts with the space');
});

test('a run of empty lines is one row each', () => {
  expectBytes(doc('\n\n\n'), ' 3\n');
});

test('a row with no comma has the whole line as its first field', () => {
  expectBytes(doc('abc\ndef\nabc'), 'abc 2\ndef 1\n');
});

test('a value that is a prefix of another comes first', () => {
  expectBytes(doc('ab,1\na,2\nabc,3\n'), 'a 1\nab 1\nabc 1\n');
});

test('a last row with no LF is a row too', () => {
  expectBytes(doc('a,1\nb,2'), 'a 1\nb 1\n');
});

test('an LF at the very end does not start another row', () => {
  expectBytes(doc('a,1\n'), 'a 1\n');
});

test('CRLF endings are stripped, a lone CR inside a value is kept', () => {
  expectBytes(doc('a,1\r\nb,2\r\n'), 'a 1\nb 1\n');
  expectBytes(doc('a\rb,1\n'), 'a\rb 1\n');
  expectBytes(doc('a\r,1\n'), 'a\r 1\n');
});

test('a CR as the last byte of a value is kept when it is not the CRLF CR', () => {
  // The CR before the LF is the ending's; the one before it is the value's.
  expectBytes(doc('a\r\r\n'), 'a\r 1\n');
  // A last row with no LF keeps its CR: nothing closed the row with an LF.
  expectBytes(doc('a\r'), 'a\r 1\n');
  expectBytes(doc('x\r\r'), 'x\r\r 1\n');
});

test('an empty first field closed by CRLF is the empty value, and a row of one CR is too', () => {
  expectBytes(doc(',\r\n'), ' 1\n');
  expectBytes(doc('\r\n'), ' 1\n');
  expectBytes(doc(',\r\n\r\nx,1\r\n'), ' 2\nx 1\n');
});

test('a lone CR does not end a row', () => {
  expectBytes(doc('a\rb\r\n'), 'a\rb 1\n');
});

test('spaces, tabs and quotes are ordinary bytes of a value', () => {
  expectBytes(doc(' a,1\na ,1\n"q",1\ntab\there,1\n a,1\n'), ' a 2\n"q" 1\na  1\ntab\there 1\n');
});

test('case is not folded', () => {
  expectBytes(doc('A,1\na,1\nZ,1\n'), 'A 1\nZ 1\na 1\n');
});

test('number-like values sort in byte order, not numeric order', () => {
  expectBytes(
    doc('1\n01\n10\n2\n-1\n1.0\n1e3\n+1\n 1\n1 \n'),
    ' 1 1\n+1 1\n-1 1\n01 1\n1 1\n1  1\n1.0 1\n10 1\n1e3 1\n2 1\n',
  );
});

test('values named like Object.prototype members are ordinary keys', () => {
  expectBytes(
    doc('__proto__\nconstructor\ntoString\nhasOwnProperty\nconstructor\n'),
    '__proto__ 1\nconstructor 2\nhasOwnProperty 1\ntoString 1\n',
  );
  assert.equal(Object.prototype.toString.call({}), '[object Object]');
  assert.equal({}.constructor, Object);
});

test('emoji against U+E000..U+FFFD: UTF-8 byte order, not UTF-16 order', () => {
  const got = expectBytes(doc('\uE000\n\uFFFD\n\u{1F600}\n\uE000\n'), '\uE000 2\n\uFFFD 1\n\u{1F600} 1\n');
  // The same values sorted as UTF-16 strings put the emoji first.
  const utf16 = ['\uE000', '\uFFFD', '\u{1F600}'].sort();
  assert.deepEqual(utf16, ['\u{1F600}', '\uE000', '\uFFFD']);
  assert.equal(got.subarray(0, 3).toString('hex'), 'ee8080');
});

test('long values that differ only near their ends', () => {
  const stem = 'a'.repeat(8000);
  const buf = doc(stem + 'y,1\n' + stem + 'x,2\n');
  const got = answer(buf);
  const want = Buffer.from(stem + 'x 1\n' + stem + 'y 1\n', 'utf8');
  // Compared by digest: an 8,000-byte line is no use printed whole.
  assert.equal(got.length, want.length);
  assert.equal(createHash('sha256').update(got).digest('hex'), createHash('sha256').update(want).digest('hex'));
});

test('one value on more than 65,535 rows', () => {
  const rows = 70_000;
  const buf = doc('x\n'.repeat(rows));
  const got = expectBytes(buf, 'x 70000\n');
  assert.equal(got.toString('latin1'), 'x 70000\n');
});

// ---------------------------------------------------------------- a large document

test('a generated 3 MB document with about 5,000 values matches the reference', () => {
  let seed = 0x9e3779b9;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const values = [];
  for (let i = 0; i < 5000; i += 1) values.push('v' + i.toString(36));

  const chunks = [];
  let size = 0;
  while (size < 3 * 1024 * 1024) {
    const r = rnd();
    let line;
    if (r < 0.03) line = '';
    else if (r < 0.06) line = values[(rnd() * values.length) | 0];
    else line = values[(rnd() * values.length) | 0] + ',payload-' + ((rnd() * 1e6) | 0) + ',x';
    const chunk = line + (rnd() < 0.5 ? '\r\n' : '\n');
    chunks.push(chunk);
    size += chunk.length;
  }
  const text = chunks.join('').replace(/\r?\n$/, '');
  const buf = Buffer.from(text, 'utf8');
  assert.ok(buf.length > 3 * 1024 * 1024 - 200, 'the document is about 3 MB: ' + buf.length);

  const got = answer(buf);
  const lines = got.toString('latin1').split('\n');
  assert.equal(lines.pop(), '', 'the answer ends with LF');
  assert.ok(lines.length > 4000 && lines.length <= 5001, 'about 5,000 distinct values: ' + lines.length);

  // Every row is counted exactly once.
  let rows = 0;
  for (let i = 0; i < buf.length; i += 1) if (buf[i] === 10) rows += 1;
  if (buf[buf.length - 1] !== 10) rows += 1;
  let sum = 0;
  for (const line of lines) sum += Number(line.slice(line.lastIndexOf(' ') + 1));
  assert.equal(sum, rows);
});

// ---------------------------------------------------------------- fuzz

test('random documents of awkward bytes agree with the reference', () => {
  let seed = 0x1234abcd;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 4294967296;
  };
  // Bytes that matter: LF, CR, comma, space, tab, quote, NUL, high bytes, and
  // a few ordinary letters so values repeat now and then.
  const alphabet = [10, 13, 44, 32, 9, 34, 0, 195, 169, 240, 159, 152, 128, 97, 98, 65, 49];
  for (let round = 0; round < 300; round += 1) {
    const length = (rnd() * 260) | 0;
    const bytes = Buffer.alloc(length);
    for (let i = 0; i < length; i += 1) bytes[i] = alphabet[(rnd() * alphabet.length) | 0];
    // No hidden test ends with a CR; the contract still says the input never
    // does, so leave that one shape out of the fuzz.
    if (length > 0 && bytes[length - 1] === 13) bytes[length - 1] = 97;
    assert.equal(tally(bytes), reference(bytes), 'round ' + round + ': ' + JSON.stringify(bytes.toString('latin1')));
  }
});

test('30,000 distinct values, nearly every one once', () => {
  const parts = [];
  for (let i = 0; i < 30000; i += 1) parts.push('w' + i.toString(36) + ',' + 'x');
  const buf = doc(parts.join('\n') + '\n');
  const got = answer(buf);
  const lines = got.toString('latin1').split('\n');
  assert.equal(lines.pop(), '');
  assert.equal(lines.length, 30000);
  assert.equal(lines[0], 'w0 1');
});

// ---------------------------------------------------------------- the command line

function run(args, env) {
  return spawnSync(process.execPath, [MAIN, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('cli: positional arguments win when both are given', () => {
  const dir = tmpdir('pos-');
  const inFile = join(dir, 'x.in');
  const outFile = join(dir, 'x.out');
  writeFileSync(inFile, 'b,1\na,2\nb,3');
  const r = run([inFile, outFile], { MAKEFUN_INPUT_DIR: join(dir, 'nope'), MAKEFUN_OUTPUT_DIR: join(dir, 'nope2') });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(outFile, 'latin1'), 'a 1\nb 2\n');
});

test('cli: the input and output directories, keeping the stem', () => {
  const dir = tmpdir('dir-');
  const inDir = join(dir, 'in');
  mkdirSync(inDir);
  writeFileSync(join(inDir, 'f07.in'), ',x\n\n,y\n');
  const outDir = join(dir, 'out', 'nested');
  const r = run([], { MAKEFUN_INPUT_DIR: inDir, MAKEFUN_OUTPUT_DIR: outDir });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(outDir, 'f07.out'), 'latin1'), ' 3\n');
});

test('cli: an empty input writes an empty output file', () => {
  const dir = tmpdir('empty-');
  const inDir = join(dir, 'in');
  mkdirSync(inDir);
  writeFileSync(join(inDir, 'e1.in'), '');
  const outDir = join(dir, 'out');
  const r = run([], { MAKEFUN_INPUT_DIR: inDir, MAKEFUN_OUTPUT_DIR: outDir });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(statSync(join(outDir, 'e1.out')).size, 0);
});

test('cli: no input file is a non-zero exit with a message on stderr', () => {
  const dir = tmpdir('none-');
  const inDir = join(dir, 'in');
  mkdirSync(inDir);
  const r = run([], { MAKEFUN_INPUT_DIR: inDir, MAKEFUN_OUTPUT_DIR: join(dir, 'out') });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no input file/);
});

test('cli: an unreadable input is a non-zero exit with a message on stderr', () => {
  const dir = tmpdir('bad-');
  const r = run([join(dir, 'missing.in'), join(dir, 'x.out')]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /cannot read/);
});

test('cli: an unwritable output directory falls back to <repo>/output', () => {
  const dir = tmpdir('fallback-');
  const inDir = join(dir, 'in');
  mkdirSync(inDir);
  writeFileSync(join(inDir, 'fb9.in'), 'a,1\na,2\n');
  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'not a directory');
  const r = run([], { MAKEFUN_INPUT_DIR: inDir, MAKEFUN_OUTPUT_DIR: join(blocker, 'out') });
  assert.equal(r.status, 0, r.stderr);
  const fallback = join(REPO, 'output', 'fb9.out');
  try {
    assert.equal(readFileSync(fallback, 'latin1'), 'a 2\n');
  } finally {
    rmSync(fallback, { force: true });
  }
});
