import http from 'http';

function parseBoxes(buffer, offset = 0, length = buffer.length) {
  const boxes = [];
  let pos = offset;
  while (pos + 8 <= offset + length) {
    const size = buffer.readUInt32BE(pos);
    const type = buffer.toString('ascii', pos + 4, pos + 8);
    const boxSize = size === 0 ? (offset + length - pos) : size;
    if (boxSize < 8 || pos + boxSize > buffer.length) break;
    const box = { type, pos, size: boxSize };
    if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) {
      box.children = parseBoxes(buffer, pos + 8, boxSize - 8);
    }
    if (type === 'hdlr' && boxSize >= 20) {
      box.handlerType = buffer.toString('ascii', pos + 16, pos + 20);
    }
    boxes.push(box);
    pos += boxSize;
  }
  return boxes;
}

function findTracks(boxes) {
  const tracks = [];
  function search(node) {
    if (!node) return;
    if (node.type === 'trak' && node.children) {
      for (const c of node.children) {
        if (c.type === 'mdia' && c.children) {
          for (const m of c.children) {
            if (m.type === 'hdlr') tracks.push(m.handlerType);
          }
        }
      }
    }
    if (node.children) node.children.forEach(search);
  }
  boxes.forEach(search);
  return tracks;
}

async function inspect(url) {
  try {
    const res = await fetch(url, { headers: { Range: 'bytes=0-524287' } });
    const arrayBuffer = await res.arrayBuffer();
    const buf = Buffer.from(arrayBuffer);
    const boxes = parseBoxes(buf);
    const tracks = findTracks(boxes);
    const hasSoun = buf.indexOf(Buffer.from('soun')) !== -1;
    const hasMp4a = buf.indexOf(Buffer.from('mp4a')) !== -1;
    return { tracks, hasAudio: tracks.includes('soun') || hasSoun || hasMp4a };
  } catch (err) {
    return { error: err.message };
  }
}

async function main() {
  const res = await fetch('http://localhost:5000/api/v1/videos/shorts?limit=20');
  const json = await res.json();
  const shorts = json.data?.videos || [];

  console.log(`Analyzing ${shorts.length} shorts...\n`);
  for (const s of shorts) {
    const url = s.videoFile?.url;
    console.log(`Title: "${s.title}"`);
    console.log(`ID:    ${s._id}`);
    console.log(`URL:   ${url}`);
    if (url) {
      const info = await inspect(url);
      console.log(`Tracks: [${(info.tracks || []).join(', ')}]`);
      console.log(`Has Audio: ${info.hasAudio ? 'YES' : 'NO'}`);
    }
    console.log('--------------------------------------------------');
  }
}

main();
