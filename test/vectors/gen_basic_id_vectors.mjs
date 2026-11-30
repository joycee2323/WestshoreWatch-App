// Generates basic_id_priority_vectors.txt:  node test/vectors/gen_basic_id_vectors.mjs
//
// Hand-built ODID messages for the "several Basic IDs in one Pack" rule
// (serial > registration > UTM UUID > session ID > other; equal rank: later
// wins; an empty ID never replaces a real one). The EXPECTED columns come from
// the table below, written by hand from that rule, NOT from running a parser,
// so each parser is checked against the rule rather than against itself.
// Read by test/odidParser.test.mjs (TS) and OdidParserTest.kt (Kotlin).
// WSWOdidParser.swift has no test target; check it on a device with these
// bytes (see README.md).
import { writeFileSync } from 'node:fs';

function basicId(uasId, idType) {
  const m = new Uint8Array(25);
  m[0] = 0x02; // type 0 (Basic ID), protocol version 2
  m[1] = (idType << 4) | 0x02; // ID type nibble, UA type 2 (multirotor)
  for (let i = 0; i < uasId.length; i++) m[2 + i] = uasId.charCodeAt(i);
  return m;
}
// Fixed airborne Location: status 2, 41.4611922, -81.9237012.
function location() {
  const m = new Uint8Array(25);
  const dv = new DataView(m.buffer);
  m[0] = 0x12;
  m[1] = 0x20;
  dv.setInt32(5, 414611922, true);
  dv.setInt32(9, -819237012, true);
  dv.setUint16(13, 2358, true);
  dv.setUint16(15, 2358, true);
  dv.setUint16(17, 2049, true);
  dv.setUint16(21, 1234, true);
  return m;
}
function pack(...msgs) {
  const p = new Uint8Array(2 + 25 * msgs.length);
  p[0] = 0xF2; p[1] = msgs.length;
  msgs.forEach((m, i) => p.set(m, 2 + 25 * i));
  return p;
}

const SERIAL = '1865CBM0200001116';
const REG = 'FA3CF7H9MR';
const serial = basicId(SERIAL, 1);
const reg = basicId(REG, 2);
const loc = location();

// [name, message bytes, expected uasId, expected idType, expected hasLocation]
const CASES = [
  ['serial_then_registration', pack(serial, reg, loc), SERIAL, 1, 1],
  ['registration_then_serial', pack(reg, serial, loc), SERIAL, 1, 1],
  ['registration_only', pack(reg, loc), REG, 2, 1],
  ['two_serials_later_wins', pack(basicId('AAAA', 1), basicId('BBBB', 1), loc), 'BBBB', 1, 1],
  ['serial_then_empty_registration', pack(serial, basicId('', 2), loc), SERIAL, 1, 1],
  ['empty_registration_then_serial', pack(basicId('', 2), serial, loc), SERIAL, 1, 1],
  ['registration_then_type0_other', pack(reg, basicId('ZZZZ', 0), loc), REG, 2, 1],
  ['type0_other_then_registration', pack(basicId('ZZZZ', 0), reg, loc), REG, 2, 1],
  ['uuid_then_session', pack(basicId('UUID-0001', 3), basicId('SESS-0001', 4), loc), 'UUID-0001', 3, 1],
  ['standalone_registration', reg, REG, 2, 0],
];

const hex = b => Buffer.from(b).toString('hex');
const out = CASES.map(([name, msg, id, t, hasLoc]) => [name, hex(msg), id, t, hasLoc].join(';')).join('\n') + '\n';
writeFileSync(new URL('./basic_id_priority_vectors.txt', import.meta.url), out);
console.log(`wrote ${CASES.length} cases`);
