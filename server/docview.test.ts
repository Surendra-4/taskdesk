import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { test } from 'node:test';
import { colIndex, colName, delimitedPage, docxPage, documentPage, fontStack, formatNumber, guessSep, hex6, libFile, metaLine, parseDelimited, pdfPage, pptxPage, safeLinks, withMods, xlsxPage } from './docview.ts';
import { parseXml, resolvePart, Zip } from './officezip.ts';

/** A zip of these parts (deflated), enough for the readers. */
function zip(parts: Record<string, string | Buffer>): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(parts)) {
    const raw = Buffer.isBuffer(text) ? text : Buffer.from(text);
    const data = zlib.deflateRawSync(raw);
    const n = Buffer.from(name);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(20, 4);
    l.writeUInt16LE(8, 8);
    l.writeUInt32LE(crc(raw), 14);
    l.writeUInt32LE(data.length, 18);
    l.writeUInt32LE(raw.length, 22);
    l.writeUInt16LE(n.length, 26);
    locals.push(l, n, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc(raw), 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

test('zip and xml: parts, entities, prefixes, relative targets', () => {
  const z = new Zip(zip({ 'a/b.xml': '<x:root a="1 &amp; 2"><x:t>Hi &lt;there&gt;</x:t><![CDATA[<raw>]]></x:root>' }));
  assert.deepEqual(z.names(), ['a/b.xml']);
  const t = parseXml(z.text('a/b.xml')!);
  const root = t.children[0]!;
  assert.equal(root.name, 'root');
  assert.equal(root.attrs.a, '1 & 2');
  assert.equal(root.children[0]!.text, 'Hi <there>');
  assert.equal(root.text, '<raw>');
  assert.equal(resolvePart('ppt/slides', '../media/a.png'), 'ppt/media/a.png');
  assert.equal(resolvePart('xl', '/xl/worksheets/sheet1.xml'), 'xl/worksheets/sheet1.xml');
  assert.throws(() => new Zip(Buffer.from('not a zip')), /not a zip/);
});

test('number formats: dates, times, decimals, thousands, percent, currency', () => {
  assert.equal(formatNumber(46023, 'yyyy-mm-dd'), '2026-01-01');
  assert.equal(formatNumber(46023.5, 'dd/mm/yyyy hh:mm'), '2026-01-01 12:00');
  assert.equal(formatNumber(0.25, 'h:mm'), '06:00');
  assert.equal(formatNumber(1234.567, '#,##0.00'), '1,234.57');
  assert.equal(formatNumber(-1234.5, '#,##0.00'), '-1,234.50');
  assert.equal(formatNumber(0.1234, '0.0%'), '12.3%');
  assert.equal(formatNumber(12.5, '#,##0.00 [$€-407]'), '12.50 €');
  assert.equal(formatNumber(12.5, '"$"#,##0.00'), '$12.50');
  assert.equal(formatNumber(-5, '#,##0;(#,##0)'), '(5)');
  assert.equal(formatNumber(0.1 + 0.2, undefined), '0.3');
  assert.equal(formatNumber(1.5, '[h]:mm'), '36:00');
});

test('columns, CSV and links', () => {
  assert.equal(colName(0), 'A');
  assert.equal(colName(27), 'AB');
  assert.equal(colIndex('AB'), 27);
  assert.deepEqual(parseDelimited('a,"b,c"\n"x ""y""",z\r\n', ','), [['a', 'b,c'], ['x "y"', 'z']]);
  assert.equal(guessSep('name;city;amount\nA;B;1,5'), ';');
  assert.equal(guessSep('a\tb\tc'), '\t');
  assert.equal(safeLinks('<a href="javascript:alert(1)">x</a><a href="https://example.com">y</a>'), '<a>x</a><a href="https://example.com">y</a>');
  const page = delimitedPage('l.csv', 'n,v\n<b>,2\n', ',', '');
  assert.ok(page.includes('&lt;b&gt;'));
  assert.ok(!page.includes('<b>,'));
});

function populatedPreviewRows(page: string): string[][] {
  return Array.from(page.matchAll(/<tr>(.*?)<\/tr>/gs), ([, row]) =>
    Array.from(row!.matchAll(/<td\b[^>]*>([^<]+)<\/td>/g), ([, cell]) => cell!),
  ).filter((row) => row.length > 0);
}

test('CSV preview ignores quoted separators when the sample ends inside a cell', async () => {
  const note = 'done, archived, invoiced, confirmed, filed';
  const csv = `id;notes\n42;"${'one, two, '.repeat(500)}"\n43;${note}`;
  const page = await documentPage('csv', 'notes.csv', Buffer.from(csv), '');
  const rows = populatedPreviewRows(page);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], ['id', 'notes']);
  assert.deepEqual(rows[2], ['43', note]);
});

test('viewer libraries: only the files the viewer pages load', () => {
  assert.ok(libFile('pdfjs/build/pdf.min.mjs'));
  assert.ok(libFile('pdfjs/web/pdf_viewer.css'));
  assert.ok(libFile('docx/dist/docx-preview.min.js'));
  assert.ok(libFile('jszip/dist/jszip.min.js'));
  assert.equal(libFile('pdfjs/package.json'), null);
  assert.equal(libFile('pdfjs/build/../package.json'), null);
  assert.equal(libFile('pdfjs/build/pdf.mjs'), null);
  assert.equal(libFile('mammoth/lib/index.js'), null);
  assert.equal(libFile('build/pdf.min.mjs'), null);
});

test('colours with modifiers and theme fonts', () => {
  const mods = (xml: string) => parseXml(xml).children[0]!;
  assert.equal(withMods('#000000', mods('<c><tint val="75000"/></c>')), '#404040');
  assert.equal(withMods('#FFFFFF', mods('<c><lumMod val="50000"/></c>')), '#808080');
  assert.equal(withMods('#4472C4', mods('<c/>')), '#4472C4');
  assert.match(fontStack('Calibri Light'), /^'Calibri Light',Carlito,/);
  assert.ok(!fontStack('x"};body{color:red').includes('"};'));
});

test('xlsx: sheets as tabs, shared strings, styles, merges; hidden sheets left out', () => {
  const buf = zip({
    'xl/workbook.xml': `<workbook xmlns:r="${R}"><sheets><sheet name="Sales &amp; more" sheetId="1" r:id="rId1"/><sheet name="Secret" sheetId="2" r:id="rId2" state="hidden"/><sheet name="Two" sheetId="3" r:id="rId3"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${R}/worksheet" Target="/xl/worksheets/sheet3.xml"/><Relationship Id="rId4" Type="${R}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId5" Type="${R}/styles" Target="styles.xml"/></Relationships>`,
    'xl/sharedStrings.xml': '<sst><si><t>Name</t></si><si><r><t>Ri</t></r><r><t>ch</t></r></si><si><t>&lt;script&gt;</t></si></sst>',
    'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="0.0%"/></numFmts><fonts><font/><font><b/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/></patternFill></fill></fills><cellXfs><xf numFmtId="0"/><xf numFmtId="0" fontId="1" fillId="2"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><cols><col min="2" max="2" width="20" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" t="s" s="1"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" s="2"><v>46023</v></c><c r="B2" s="3"><v>0.5</v></c><c r="C2" t="b"><v>1</v></c><c r="D2" t="s"><v>2</v></c><c r="E2" s="0"><f>SUM(B2:B2)&amp;"x"</f><v>1234.5</v></c></row></sheetData><mergeCells><mergeCell ref="A3:B3"/></mergeCells></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>hidden</t></is></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet3.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>second</t></is></c></row></sheetData></worksheet>',
  });
  const html = xlsxPage('s.xlsx', buf, '');
  assert.ok(html.includes('>Sales &amp; more</label>'));
  assert.ok(html.includes('>Two</label>'));
  assert.ok(!html.includes('Secret') && !html.includes('hidden<'));
  assert.ok(html.includes('font-weight:600;background:#DDEBF7'));
  assert.ok(html.includes('>Rich<'));
  assert.ok(html.includes('>2026-01-01<'));
  assert.ok(html.includes('>50.0%<'));
  assert.ok(html.includes('>TRUE<'));
  assert.ok(html.includes('&lt;script&gt;') && html.split('<script>').length === 2, 'only the page\'s own script');
  assert.ok(html.includes('colspan="2"'));
  // Formula bar: the formula on its cell; numbers (not dates) follow the viewer's decimal comma.
  assert.ok(html.includes('data-f="SUM(B2:B2)&amp;&quot;x&quot;"'));
  assert.ok(/class="n loc"[^>]*>1234\.5</.test(html));
  assert.ok(!/class="[^"]*loc[^"]*"[^>]*>2026-01-01</.test(html));
  assert.ok(html.includes('class="fx"'));
  assert.ok(html.indexOf('class="panes"') < html.indexOf('class="tabs"'), 'sheet tabs at the bottom');
  assert.ok(html.includes('width:145px'));
  assert.ok(html.includes('>second<'));
});

test('pptx: slides in order, placeholders placed by the layout, text sizes, pictures, theme colours', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const buf = zip({
    'ppt/presentation.xml': `<p:presentation xmlns:p="p" xmlns:r="${R}"><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<Relationships><Relationship Id="rId2" Type="${R}/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="${R}/slide" Target="slides/slide2.xml"/></Relationships>`,
    'ppt/slides/slide1.xml': `<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="${R}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>First &amp; title</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:blipFill><a:blip r:embed="rId9"/></p:blipFill><p:spPr><a:xfrm><a:off x="6096000" y="0"/><a:ext cx="1219200" cy="685800"/></a:xfrm></p:spPr></p:pic><p:sp><p:spPr><a:xfrm><a:off x="0" y="3429000"/><a:ext cx="6096000" cy="1000000"/></a:xfrm><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr><p:txBody><a:p><a:r><a:rPr sz="2400" b="1"/><a:t>&lt;b&gt;bold&lt;/b&gt;</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels': `<Relationships><Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId9" Type="${R}/image" Target="../media/image1.png"/></Relationships>`,
    'ppt/slides/slide2.xml': '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>Shown first</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
    'ppt/slideLayouts/slideLayout1.xml': '<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="1219200" y="685800"/><a:ext cx="6096000" cy="1371600"/></a:xfrm></p:spPr></p:sp></p:spTree></p:cSld></p:sldLayout>',
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': `<Relationships><Relationship Id="rId1" Type="${R}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
    'ppt/slideMasters/slideMaster1.xml': '<p:sldMaster xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree/></p:cSld><p:txStyles><p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4400"/></a:lvl1pPr></p:titleStyle></p:txStyles></p:sldMaster>',
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': `<Relationships><Relationship Id="rId1" Type="${R}/theme" Target="../theme/theme1.xml"/></Relationships>`,
    'ppt/theme/theme1.xml': '<a:theme xmlns:a="a"><a:themeElements><a:clrScheme><a:dk1><a:sysClr lastClr="000000"/></a:dk1><a:lt1><a:sysClr lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1></a:clrScheme></a:themeElements></a:theme>',
    'ppt/media/image1.png': png,
  });
  const html = pptxPage('d.pptx', buf, '');
  assert.ok(html.indexOf('Shown first') < html.indexOf('First &amp; title'), 'the order of sldIdLst');
  assert.ok(html.includes('left:10%;top:10%;width:50%;height:20%'), 'the title takes the layout’s place');
  assert.match(html, /text-align:center">First/, 'the master’s title alignment');
  assert.ok(html.includes('font-size:4.583333333333333cqw'), '44 pt on a 13.33 in slide');
  assert.ok(html.includes('background:#4472C4'), 'theme colour');
  assert.ok(html.includes('&lt;b&gt;bold&lt;/b&gt;') && !html.includes('<b>bold'));
  assert.ok(html.includes(`url(data:image/png;base64,${png.toString('base64')})`) && html.includes('class="pic im0"'));
  assert.ok(html.includes('<div class="num">1 / 2</div></div>') && html.includes('2 / 2'), 'the number on each slide');
  assert.ok(html.includes('id="zoom"') && html.includes('1280*s'), 'zoom: 100 % is the slide at 96 dpi');
});

test('docx: a viewer page that lays the document out in the page, from the libraries under the token', () => {
  const html = docxPage('r<x>.docx', '/preview/T/_taskdesk/', '');
  assert.ok(html.includes('src="/preview/T/_taskdesk/docx/dist/docx-preview.min.js"'));
  assert.ok(html.includes('src="/preview/T/_taskdesk/jszip/dist/jszip.min.js"'));
  assert.ok(html.includes('r&lt;x&gt;.docx') && !html.includes('r<x>.docx'));
  assert.ok(html.includes('id="zoom"') && html.includes('wireZoom('));
});

test('the bar names the kind and size of the file', async () => {
  assert.equal(metaLine('a.pdf', 3277), 'PDF · 3.2 KB');
  assert.equal(metaLine('b.xlsx', 900), 'XLSX · 900 B');
  assert.equal(metaLine('c.pptx', 5 * 1024 * 1024), 'PPTX · 5.0 MB');
  assert.ok(pdfPage('a.pdf', '/L/', '', 3277).includes('<span class="meta" id="meta"> · PDF · 3.2 KB</span>'));
  assert.ok((await documentPage('csv', 'l.csv', Buffer.from('a,b\n1,2\n'), '')).includes(' · CSV · 8 B</span>'));
  assert.ok(!(await documentPage('legacy', "x.$'", Buffer.from(''), '')).includes('<script'), 'replace patterns in a name do nothing');
});

test('a broken or legacy file gets a page that says so', async () => {
  assert.match(await documentPage('xlsx', 'x.xlsx', Buffer.from('nope'), ''), /could not be read: not a zip file/);
  assert.match(await documentPage('legacy', 'old.doc', Buffer.from(''), ''), /can't be previewed here\. Saved as \.docx/);
});

test('a crafted file cannot break out of the markup or hang the service', () => {
  // Colours and fonts from the file reach CSS only as hex digits and plain names.
  assert.equal(hex6('#"><img src=x onerror=alert(1)>'), undefined);
  assert.equal(withMods('#"><img src=x>', parseXml('<a/>').children[0]!), '');
  const font = fontStack('x" onfocus=alert(1) autofocus tabindex=1 x');
  assert.ok(!/["<>=]/.test(font), font);
  const bad = '&quot;&gt;&lt;img src=x onerror=alert(1)&gt;';
  const xlsx = zip({
    'xl/workbook.xml': `<workbook xmlns:r="${R}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${R}/theme" Target="theme/theme1.xml"/></Relationships>`,
    'xl/theme/theme1.xml': `<a:theme xmlns:a="a"><a:themeElements><a:clrScheme><a:lt1><a:srgbClr val="${bad}"/></a:lt1></a:clrScheme></a:themeElements></a:theme>`,
    'xl/styles.xml': '<styleSheet><fonts><font/><font><color theme="0"/></font></fonts><fills><fill/></fills><cellXfs><xf/><xf fontId="1"/></cellXfs></styleSheet>',
    // A merge over every column of a huge range, and a column range from far below zero: both must stay cheap.
    'xl/worksheets/sheet1.xml': '<worksheet><cols><col min="-1000000000000" max="1" width="9" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" t="inlineStr" s="1"><is><t>hi</t></is></c></row></sheetData><mergeCells><mergeCell ref="A1:XFD1048576"/><mergeCell ref="B2:ZZZZZZZZ3"/>' + '<mergeCell ref="A5:GR3000"/>'.repeat(300) + '</mergeCells></worksheet>',
  });
  const t0 = Date.now();
  const html = xlsxPage('x.xlsx', xlsx, '');
  assert.ok(Date.now() - t0 < 3000, 'fast');
  assert.ok(!html.includes('<img') && !html.includes('onerror=alert(1)>'));
  const pptx = zip({
    'ppt/presentation.xml': `<p:presentation xmlns:p="p" xmlns:r="${R}"><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<Relationships><Relationship Id="rId2" Type="${R}/slide" Target="slides/slide1.xml"/></Relationships>`,
    'ppt/slides/slide1.xml': `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm><a:solidFill><a:srgbClr val="${bad}"/></a:solidFill></p:spPr><p:txBody><a:p><a:r><a:rPr><a:solidFill><a:srgbClr val="${bad}"/></a:solidFill><a:latin typeface="${bad}"/></a:rPr><a:t>t</a:t></a:r></a:p></p:txBody></p:sp><p:graphicFrame><p:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></p:xfrm><a:graphic><a:graphicData><a:tbl><a:tr><a:tc gridSpan="${bad}"><a:txBody><a:p/></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>`,
  });
  const deck = pptxPage('d.pptx', pptx, '');
  assert.ok(!deck.includes('<img') && !deck.includes('onerror=alert(1)>'), 'no markup from the file');
});

test('a picture on every slide goes into the page once', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const slide = '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree/></p:cSld></p:sld>';
  const rels = `<Relationships><Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`;
  const buf = zip({
    'ppt/presentation.xml': `<p:presentation xmlns:p="p" xmlns:r="${R}"><p:sldIdLst><p:sldId id="1" r:id="rId1"/><p:sldId id="2" r:id="rId2"/><p:sldId id="3" r:id="rId3"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<Relationships>${[1, 2, 3].map((i) => `<Relationship Id="rId${i}" Type="${R}/slide" Target="slides/slide${i}.xml"/>`).join('')}</Relationships>`,
    'ppt/slides/slide1.xml': slide, 'ppt/slides/slide2.xml': slide, 'ppt/slides/slide3.xml': slide,
    'ppt/slides/_rels/slide1.xml.rels': rels, 'ppt/slides/_rels/slide2.xml.rels': rels, 'ppt/slides/_rels/slide3.xml.rels': rels,
    'ppt/slideLayouts/slideLayout1.xml': `<p:sldLayout xmlns:p="p" xmlns:a="a" xmlns:r="${R}"><p:cSld><p:spTree><p:pic><p:blipFill><a:blip r:embed="rId9"/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm></p:spPr></p:pic></p:spTree></p:cSld></p:sldLayout>`,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': `<Relationships><Relationship Id="rId9" Type="${R}/image" Target="../media/logo.png"/></Relationships>`,
    'ppt/media/logo.png': png,
  });
  const html = pptxPage('d.pptx', buf, '');
  assert.equal(html.split(png.toString('base64')).length, 2, 'the data once');
  assert.equal(html.split('class="pic im0"').length, 4, 'shown on all three slides');
});

test('docx: embedded HTML (altChunk) is not rendered', () => {
  assert.ok(docxPage('a.docx', '/L/', '').includes('renderAltChunks:false'));
});
