import sys
p='docs/parity-gaps.md'
s=open(p,encoding='utf-8',newline='').read()
nl='\r\n' if '\r\n' in s else '\n'
lines=s.split(nl)
for f in sys.argv[1:]:
    row=open(f,encoding='utf-8').read().strip('\r\n')
    key=row.split('|')[1].strip()
    hits=[i for i,l in enumerate(lines) if l.startswith('| %s |'%key)]
    assert len(hits)==1,(f,hits)
    lines[hits[0]]=row
open(p,'w',encoding='utf-8',newline='').write(nl.join(lines))
