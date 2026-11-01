// LCF reader foundation for RPG Maker 2000/2003 support (T124).
//
// LCF is the binary container of RPG_RT projects: RPG_RT.ldb (database),
// RPG_RT.lmt (map tree) and MapXXXX.lmu (one map each). Every file starts
// with a BER-varint length-prefixed magic string ("LcfDataBase",
// "LcfMapTree", "LcfMapUnit"), then a sequence of chunks:
//   chunk := id:BER length:BER content[length], terminated by id 0.
// Integers inside chunk content are BER varints; strings are a BER length
// followed by raw bytes (Shift-JIS in Japanese projects, kept raw here and
// decoded as latin1 so no byte is ever lost); map tile layers are raw
// little-endian int16 arrays.
//
// This module only reads. Converting a parsed project into a playable MWGP
// manifest still needs a chipset renderer in the player; until then
// convert-auto reports 2000/2003 projects distinctly instead of mistaking
// them for something else.

export function readBer(buffer, offset) {
  let value = 0, cursor = offset;
  for (;;) {
    if (cursor >= buffer.length) throw new Error("LCF: truncated BER integer");
    const byte = buffer[cursor++];
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) break;
  }
  return { value, next: cursor };
}

export function writeBer(value) {
  const bytes = [value & 0x7f];
  for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) bytes.unshift((rest & 0x7f) | 0x80);
  return Buffer.from(bytes);
}

export function readChunks(buffer, start, end) {
  const chunks = [];
  let cursor = start;
  while (cursor < end) {
    const id = readBer(buffer, cursor); cursor = id.next;
    if (id.value === 0) break;
    const length = readBer(buffer, cursor); cursor = length.next;
    if (cursor + length.value > end) throw new Error(`LCF: chunk ${id.value} overruns its parent`);
    chunks.push({ id: id.value, data: buffer.subarray(cursor, cursor + length.value) });
    cursor += length.value;
  }
  return chunks;
}

export function parseLcf(buffer) {
  const magicLength = readBer(buffer, 0);
  const magic = buffer.subarray(magicLength.next, magicLength.next + magicLength.value).toString("latin1");
  return { magic, chunks: readChunks(buffer, magicLength.next + magicLength.value, buffer.length) };
}

export const chunkInt = (chunk) => (chunk ? readBer(chunk.data, 0).value : 0);
// A record's string chunk payload is the raw string itself (the chunk header
// already carries its length); verified on real databases, where a length
// prefix would eat the first character of every name.
export const chunkString = (chunk) => (chunk ? chunk.data.toString("latin1") : "");
export const findChunk = (chunks, id) => chunks.find((chunk) => chunk.id === id);

// Keyed record lists (map events, map-tree entries): per record, its id
// (BER), then its chunks, closed by a zero chunk id. No length wrapper.
export function readKeyedEntries(data, limit = Infinity) {
  const entries = [];
  let cursor = 0;
  while (cursor < data.length && entries.length < limit) {
    const id = readBer(data, cursor); cursor = id.next;
    if (id.value === 0 && entries.length >= limit) break;
    const chunks = [];
    while (cursor < data.length) {
      const chunkId = readBer(data, cursor); cursor = chunkId.next;
      if (chunkId.value === 0) break;
      const length = readBer(data, cursor); cursor = length.next;
      chunks.push({ id: chunkId.value, data: data.subarray(cursor, cursor + length.value) });
      cursor += length.value;
    }
    entries.push({ id: id.value, chunks });
  }
  return entries;
}

// An LCF array field: BER element count, then that many keyed entries.
export function readArray(data) {
  if (!data?.length) return [];
  const count = readBer(data, 0);
  return readKeyedEntries(data.subarray(count.next), count.value);
}

// One MapXXXX.lmu: dimensions, chipset, the two tile layers and the events.
// Event records: 1 name, 2 x, 3 y, 5 pages (an array of page records, kept
// as raw chunk lists until the page/event-command mapper lands).
export function parseMapEvents(eventsData) {
  return readArray(eventsData).map((entry) => {
    const pagesChunk = findChunk(entry.chunks, 0x05);
    return {
      id: entry.id,
      name: chunkString(findChunk(entry.chunks, 0x01)),
      x: chunkInt(findChunk(entry.chunks, 0x02)),
      y: chunkInt(findChunk(entry.chunks, 0x03)),
      pages: pagesChunk ? readArray(pagesChunk.data).map((page) => ({ id: page.id, chunks: page.chunks })) : [],
    };
  });
}

// One MapXXXX.lmu: dimensions, chipset, the two tile layers and event ids.
export function parseMap(buffer) {
  const { magic, chunks } = parseLcf(buffer);
  if (magic !== "LcfMapUnit") throw new Error(`LCF: expected LcfMapUnit, got ${magic}`);
  const width = chunkInt(findChunk(chunks, 0x02));
  // The height chunk is omitted on some maps (the layer size still says it).
  const heightChunk = chunkInt(findChunk(chunks, 0x03));
  const layer = (id) => {
    const chunk = findChunk(chunks, id);
    if (!chunk) return [];
    const tiles = [];
    for (let i = 0; i + 1 < chunk.data.length; i += 2) tiles.push(chunk.data.readInt16LE(i));
    return tiles;
  };
  const eventsChunk = findChunk(chunks, 0x51);
  const lower = layer(0x47), upper = layer(0x48);
  // Dimension chunks are omitted at the editor defaults: an untouched map
  // is 20x15, and a lone layer size still fixes the other dimension.
  const mapWidth = width || (heightChunk ? Math.floor(lower.length / heightChunk) : 20);
  const height = heightChunk || (mapWidth ? Math.floor(lower.length / mapWidth) : 0);
  const events = eventsChunk ? parseMapEvents(eventsChunk.data) : [];
  return { width: mapWidth, height, chipsetId: chunkInt(findChunk(chunks, 0x01)), lower, upper, eventIds: events.map((event) => event.id), events };
}

// RPG_RT.lmt: the map tree. Unlike the database, the file body is the map
// array itself (BER count incl. the root entry, then keyed entries), then
// the tree order (BER count, then map ids) and the active map id.
export function parseMapTree(buffer) {
  const magicLength = readBer(buffer, 0);
  const magic = buffer.subarray(magicLength.next, magicLength.next + magicLength.value).toString('latin1');
  if (magic !== 'LcfMapTree') throw new Error(`LCF: expected LcfMapTree, got ${magic}`);
  let cursor = magicLength.next + magicLength.value;
  const count = readBer(buffer, cursor); cursor = count.next;
  const maps = [];
  for (let i = 0; i < count.value && cursor < buffer.length; i++) {
    const id = readBer(buffer, cursor); cursor = id.next;
    const chunks = [];
    while (cursor < buffer.length) {
      const chunkId = readBer(buffer, cursor); cursor = chunkId.next;
      if (chunkId.value === 0) break;
      const length = readBer(buffer, cursor); cursor = length.next;
      chunks.push({ id: chunkId.value, data: buffer.subarray(cursor, cursor + length.value) });
      cursor += length.value;
    }
    maps.push({ id: id.value, name: chunkString(findChunk(chunks, 0x01)), parentId: chunkInt(findChunk(chunks, 0x02)) });
  }
  const order = [];
  if (cursor < buffer.length) {
    const orderCount = readBer(buffer, cursor); cursor = orderCount.next;
    for (let i = 0; i < orderCount.value && cursor < buffer.length; i++) { const item = readBer(buffer, cursor); order.push(item.value); cursor = item.next; }
  }
  return { maps, order };
}

// A project is 2000/2003 when both LCF halves are present; the executable
// name is not trusted (games rename RPG_RT.exe, e.g. to the game's title).
export const isLcfProject = (names) => names.includes("RPG_RT.ldb") && names.includes("RPG_RT.lmt");

// RPG_RT.ldb: the Database object's fields are chunks 11-32; the record
// sections are LCF arrays (count prefix + keyed entries) whose first chunk
// is the record name. Section ids follow liblcf's Database layout; the two
// single-object sections (terms 21, system 22) and the 2003 addition whose
// layout is not yet mapped (32) stay raw chunk lists. Section 29 holds the
// RM2K3 battle-command definitions. Verified against
// real databases: section counts and record names must come out readable.
const DATABASE_SECTIONS = {
  11: 'actors', 12: 'skills', 13: 'items', 14: 'enemies', 15: 'troops',
  16: 'terrains', 17: 'attributes', 18: 'states', 19: 'animations',
  20: 'tilesets', 23: 'switches', 24: 'variables', 25: 'commonEvents', 30: 'classes',
};

export function parseDatabase(buffer) {
  const { magic, chunks } = parseLcf(buffer);
  if (magic !== 'LcfDataBase') throw new Error(`LCF: expected LcfDataBase, got ${magic}`);
  const database = { terms: null, system: null, raw: {} };
  for (const chunk of chunks) {
    const name = DATABASE_SECTIONS[chunk.id];
    if (name) {
      if (chunk.id === 30) database.rpg2k3 = true;
      database[name] = readArray(chunk.data).map((entry) => ({
        id: entry.id, name: chunkString(findChunk(entry.chunks, 0x01)), chunks: entry.chunks,
      }));
    } else if (chunk.id === 29) {
      database.rpg2k3 = true;
      const fields = readChunks(chunk.data, 0, chunk.data.length);
      const commands = findChunk(fields, 0x0A);
      database.battleCommands = commands ? readArray(commands.data).map((entry) => ({
        id: entry.id, name: chunkString(findChunk(entry.chunks, 0x01)), chunks: entry.chunks,
      })) : [];
    } else if (chunk.id === 21) database.terms = readChunks(chunk.data, 0, chunk.data.length);
    else if (chunk.id === 22) database.system = readChunks(chunk.data, 0, chunk.data.length);
    else if (chunk.data.length) database.raw[chunk.id] = chunk;
  }
  return database;
}
