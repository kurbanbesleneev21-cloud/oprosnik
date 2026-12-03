const encoder = new TextEncoder();
const decoder = new TextDecoder();
export const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const metadataEntry = 'customXml/item1.xml';

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ -1) >>> 0;
}

function header(size, fields) {
  const buffer = new Uint8Array(size);
  const view = new DataView(buffer.buffer);
  for (const [offset, bytes, value] of fields) {
    if (bytes === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
  }
  return buffer;
}

// Store small parts without compression so this also runs in a Worker.
function zip(parts) {
  const local = [], central = [];
  let offset = 0, centralSize = 0;
  for (const [path, content] of Object.entries(parts)) {
    const name = encoder.encode(path), body = encoder.encode(content);
    const checksum = crc32(body), size = body.length;
    local.push(header(30, [[0,4,0x04034b50],[4,2,20],[12,2,33],[14,4,checksum],[18,4,size],[22,4,size],[26,2,name.length]]), name, body);
    central.push(header(46, [[0,4,0x02014b50],[4,2,20],[6,2,20],[14,2,33],[16,4,checksum],[20,4,size],[24,4,size],[28,2,name.length],[42,4,offset]]), name);
    offset += 30 + name.length + size;
    centralSize += 46 + name.length;
  }
  const count = central.length / 2;
  return new Blob([...local, ...central, header(22, [[0,4,0x06054b50],[8,2,count],[10,2,count],[12,4,centralSize],[16,4,offset]])], {type:docxType});
}

function xml(value) {
  return String(value).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/gu, '')
    .replace(/[&<>]/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[character]));
}

export function surveyNumber(id) {
  const hex = id.replaceAll('-', '').slice(0, 16);
  return BigInt('0x' + hex).toString().padStart(20, '0');
}

export function surveyDocument(record) {
  const paragraph = (value, {size = 24, bold = false, after = 100, keep = false} = {}) =>
    `<w:p><w:pPr>${keep ? '<w:keepNext/>' : ''}<w:spacing w:after="${after}" w:line="264" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>${bold ? '<w:b/>' : ''}<w:sz w:val="${size}"/></w:rPr>${String(value).split(/\r?\n/).map(line => `<w:t xml:space="preserve">${xml(line)}</w:t>`).join('<w:br/>')}</w:r></w:p>`;
  const type = record.role === 'students' ? 'Анкета студента' : 'Анкета преподавателя';
  const date = new Intl.DateTimeFormat('ru-RU', {timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'}).format(new Date(record.submittedAt));
  const content = [
    paragraph('ДСК ОПРОС', {size:36,bold:true,keep:true}),
    paragraph(`${type} № ${surveyNumber(record.id)}`, {size:30,bold:true,keep:true}),
    paragraph(`${date} (МСК)`, {after:240,keep:true}),
    ...record.answers.flatMap(({question, answer}, index) => [
      paragraph(`${index + 1}. ${question}`, {bold:true,after:35,keep:true}),
      paragraph(answer)
    ]),
    ...(record.comment ? [paragraph('Пожелания', {size:30,bold:true,keep:true}), paragraph(record.comment)] : [])
  ].join('');
  return zip({
    '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/_rels/document.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/></Relationships>',
    'word/document.xml':`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${content}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
    [metadataEntry]:`<survey xmlns="urn:dsk:survey">${xml(JSON.stringify(record))}</survey>`
  });
}

export function readSurveyDocument(buffer) {
  const view = new DataView(buffer);
  for (let offset = 0; offset + 30 <= buffer.byteLength && view.getUint32(offset, true) === 0x04034b50;) {
    const size = view.getUint32(offset + 18, true);
    const length = view.getUint16(offset + 26, true);
    const start = offset + 30 + length + view.getUint16(offset + 28, true);
    if (start + size > buffer.byteLength) break;
    const path = decoder.decode(new Uint8Array(buffer, offset + 30, length));
    if (path === metadataEntry && view.getUint16(offset + 8, true) === 0) {
      const part = decoder.decode(new Uint8Array(buffer, start, size));
      const match = part.match(/^<survey xmlns="urn:dsk:survey">([\s\S]*)<\/survey>$/);
      if (!match) break;
      return JSON.parse(match[1].replace(/&(amp|lt|gt);/g, (_, entity) => ({amp:'&',lt:'<',gt:'>'}[entity])));
    }
    offset = start + size;
  }
  return null;
}
