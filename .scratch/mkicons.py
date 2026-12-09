import os, sys
root = sys.argv[1]
A = 'fill="none" stroke="#000000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'
icons = {
    'house': ['path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"',
              'path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"'],
    'briefcase': ['path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"', 'rect width="20" height="14" x="2" y="6" rx="2"'],
    'church': ['path d="M10 9h4"', 'path d="M12 7v5"', 'path d="M14 21v-3a2 2 0 0 0-4 0v3"',
               'path d="m18 9 3.52 2.147a1 1 0 0 1 .48.854V19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6.999a1 1 0 0 1 .48-.854L6 9"',
               'path d="M6 21V7a1 1 0 0 1 .376-.782l5-3.999a1 1 0 0 1 1.249.001l5 4A1 1 0 0 1 18 7v14"'],
    'school': ['path d="M14 21v-3a2 2 0 0 0-4 0v3"', 'path d="M18 4.933V21"', 'path d="m4 6 7.106-3.79a2 2 0 0 1 1.788 0L20 6"',
               'path d="m6 11-3.52 2.147a1 1 0 0 0-.48.854V19a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5a1 1 0 0 0-.48-.853L18 11"',
               'path d="M6 4.933V21"', 'circle cx="12" cy="9" r="2"'],
    'heart': ['path d="M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"'],
}
tmpl = open(os.path.join(root, 'lucide-folder.imageset', 'Contents.json'), encoding='utf-8').read()
for name, els in icons.items():
    d = os.path.join(root, 'lucide-' + name + '.imageset')
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, 'Contents.json'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(tmpl.replace('folder.svg', name + '.svg'))
    lines = ['<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">']
    lines += ['  <%s %s/>' % (e, A) for e in els]
    lines.append('</svg>')
    with open(os.path.join(d, name + '.svg'), 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines) + '\n')
print('ok')
