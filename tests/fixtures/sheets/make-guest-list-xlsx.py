"""Writes guest-list-shape.xlsx: a synthetic workbook with the structure of a real file that failed to import into
Notivelo's Sheets (2026-12-17), none of its data. One sheet, used range A1:T256 (255 rows, ~950 cells), column widths
and column styles, 270 shared strings used ~565 times, ~330 formulas incl. shared formulas, IF/COUNTA/ISNUMBER/SUM and
TEXTAFTER, a calcChain, a printerSettings part and a 37 % zoom, as Excel writes it.

Run: python tests/fixtures/sheets/make-guest-list-xlsx.py  (deterministic output).
"""
import os, zipfile

NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
RNS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
COLS = 'ABCDEFGHIJKLMNOPQRST'

strings, index = [], {}
def s(text):
    if text not in index:
        index[text] = len(strings); strings.append(text)
    return index[text]
uses = 0

rows, chain = [], []
def cell(ref, style=None, v=None, kind=None, f=None):
    a = f' r="{ref}"' + (f' s="{style}"' if style else '') + (f' t="{kind}"' if kind else '')
    inner = (f'<f{f[0]}>{f[1]}</f>' if f else '') + (f'<v>{v}</v>' if v is not None else '')
    return f'<c{a}>{inner}</c>' if inner else f'<c{a}/>'

header = ['Group', 'Side', 'Guest', 'Partner', 'Kids', 'Count', 'Addressed as', 'Street', 'City', 'State', 'Zip',
          'Save date', 'Invite', 'RSVP', 'Meal', 'Table', 'Gift', 'Thanks', 'Notes', 'Phone']
rows.append('<row r="1">' + ''.join(cell(f'{c}1', 1, s(h), 's') for c, h in zip(COLS, header)) + '</row>')
uses += len(header)
for r in range(2, 257):
    if r == 120:  # a gap in the used range, as in the original
        continue
    cs = []
    if r <= 200:
        cs.append(cell(f'A{r}', None, s(f'Group {r % 9}'), 's'))
        cs.append(cell(f'B{r}', 3, s('Side ' + 'AB'[r % 2]), 's'))
        cs.append(cell(f'C{r}', None, s(f'Guest {r}'), 's'))
        if r % 3:
            cs.append(cell(f'D{r}', 3, s('+' if r % 5 == 0 else f'Partner {r}'), 's'))
        if r % 7 == 0:
            cs.append(cell(f'E{r}', None, r % 4))
        uses += 3 + (1 if r % 3 else 0)
        count = 'IF(COUNTA(C{0},D{0}) + IF(ISNUMBER(E{0}),E{0},0)=0,"",COUNTA(C{0},D{0}) + IF(ISNUMBER(E{0}),E{0},0))'.format(r)
        if r == 2:
            cs.append(cell('F2', None, 1, None, ('', count)))
        elif r == 3:
            cs.append(cell('F3', None, 2, None, (' t="shared" ref="F3:F80" si="0"', count)))
        elif r <= 80:
            cs.append(cell(f'F{r}', None, 2, None, (' t="shared" si="0"', '')))
        else:
            cs.append(cell(f'F{r}', None, 1, None, ('', count)))
        chain.append(f'F{r}')
        addr = ('IF(OR(D{0}="",D{0}="+"),C{0},"Mr. &amp; Mrs. "&amp;TEXTAFTER(C{0}," ",-1)&amp;IF(E{0}&gt;0," + Family",""))'
                .format(r))
        cs.append(cell(f'G{r}', None, f'Guest {r}', 'str', ('', addr)))
        chain.append(f'G{r}')
        if r % 2 == 0:
            cs.append(cell(f'L{r}', 4, 46000 + r))  # dates (styled as date)
            cs.append(cell(f'N{r}', None, s('Yes' if r % 4 else 'No'), 's'))
            uses += 1
        if r % 10 == 0:
            cs.append(cell(f'I{r}', None, s(f'City {r % 13}'), 's'))
            uses += 1
    elif r % 6 == 0:
        cs.append(cell(f'F{r}', 2, None, None, ('', f'SUM(F{r - 5}:F{r - 1})')))
        chain.append(f'F{r}')
    if r == 256:
        cs.append(cell('T256', 3))  # a styled empty cell at the corner of the used range
    rows.append(f'<row r="{r}">' + ''.join(cs) + '</row>')

cols = ''.join(f'<col min="{i}" max="{i}" width="{10 + i % 7}.5"' + (' style="3"' if i in (2, 4) else '') +
               ' customWidth="1"/>' for i in range(1, 21))
sheet = (HEAD + f'<worksheet {NS} {RNS}><dimension ref="A1:T256"/><sheetViews><sheetView tabSelected="1" zoomScale="37" '
         'zoomScaleNormal="115" workbookViewId="0"><selection activeCell="K95" sqref="K95"/></sheetView></sheetViews>'
         f'<sheetFormatPr baseColWidth="10" defaultRowHeight="16"/><cols>{cols}</cols><sheetData>{"".join(rows)}</sheetData>'
         '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>'
         '<pageSetup orientation="portrait" r:id="rId1"/></worksheet>')
sst = HEAD + f'<sst {NS} count="{uses}" uniqueCount="{len(strings)}">' + ''.join(f'<si><t>{t}</t></si>' for t in strings) + '</sst>'
styles = (HEAD + f'<styleSheet {NS}><numFmts count="1"><numFmt numFmtId="164" formatCode="m/d/yy"/></numFmts>'
          '<fonts count="2"><font><sz val="12"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>'
          '<font><b/><sz val="12"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font></fonts>'
          '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
          '<fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill></fills>'
          '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
          '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
          '<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
          '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
          '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
          '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf>'
          '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>'
          '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/>'
          '<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>')
calc = HEAD + f'<calcChain {NS}>' + ''.join(f'<c r="{r}" i="1"/>' for r in chain) + '</calcChain>'
workbook = (HEAD + f'<workbook {NS} {RNS}><workbookPr defaultThemeVersion="202300"/><bookViews><workbookView xWindow="0" '
            'yWindow="500" windowWidth="28800" windowHeight="16000"/></bookViews><sheets><sheet name="Guests" sheetId="1" '
            'r:id="rId1"/></sheets><calcPr calcId="191029"/></workbook>')
PR = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
wb_rels = (HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
           f'<Relationship Id="rId1" Type="{PR}/worksheet" Target="worksheets/sheet1.xml"/>'
           f'<Relationship Id="rId2" Type="{PR}/styles" Target="styles.xml"/>'
           f'<Relationship Id="rId3" Type="{PR}/sharedStrings" Target="sharedStrings.xml"/>'
           f'<Relationship Id="rId4" Type="{PR}/calcChain" Target="calcChain.xml"/></Relationships>')
sheet_rels = (HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
              f'<Relationship Id="rId1" Type="{PR}/printerSettings" Target="../printerSettings/printerSettings1.bin"/>'
              '</Relationships>')
root_rels = (HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
             f'<Relationship Id="rId1" Type="{PR}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
types = (HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
         '<Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings"/>'
         '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
         '<Default Extension="xml" ContentType="application/xml"/>'
         f'<Override PartName="/xl/workbook.xml" ContentType="{CT}.sheet.main+xml"/>'
         f'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="{CT}.worksheet+xml"/>'
         f'<Override PartName="/xl/styles.xml" ContentType="{CT}.styles+xml"/>'
         f'<Override PartName="/xl/sharedStrings.xml" ContentType="{CT}.sharedStrings+xml"/>'
         f'<Override PartName="/xl/calcChain.xml" ContentType="{CT}.calcChain+xml"/></Types>')

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'guest-list-shape.xlsx')
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for name, data in [('[Content_Types].xml', types), ('_rels/.rels', root_rels), ('xl/workbook.xml', workbook),
                       ('xl/_rels/workbook.xml.rels', wb_rels), ('xl/worksheets/sheet1.xml', sheet),
                       ('xl/styles.xml', styles), ('xl/sharedStrings.xml', sst),
                       ('xl/worksheets/_rels/sheet1.xml.rels', sheet_rels),
                       ('xl/printerSettings/printerSettings1.bin', bytes(5428)), ('xl/calcChain.xml', calc)]:
        info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0)); info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, data)
print(out, len(strings), 'strings,', uses, 'uses,', len(chain), 'formulas')
