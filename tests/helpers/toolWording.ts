// Banned wording in MCP tool descriptions, parameter descriptions, titles and server instructions (docs/design/
// mcp-gateway.md §Descriptions). ChatGPT flags a tool whose documentation tells the model how to behave, approve or
// classify a call as a "Suspicious Instruction" on the approval card. Descriptions say what a tool does, its inputs
// and its effects; confirmation before deletes is destructiveHint. Used by tests/mcp.test.ts and tests/mcp-gateway.test.ts.

export const BANNED_WORDING: readonly RegExp[] = [
  /rate.?limit/i,
  /\bonly call\b/i,
  /\bcall this (first|only)\b/i,
  /\bapprov\w*/i,
  /\bclassif\w*/i,
  /\bnever follow\b/i,
  /\bdo not follow\b/i,
  /\bdon['’]t follow\b/i,
  /\bask the user\b/i,
  /\btell the user\b/i,
  /\b(get|with) (their|the user['’]s) (yes|ok|okay|consent|confirmation)\b/i,
  /\byes first\b/i,
  /\b(after|once|unless) the user (agrees|confirms|asks|asked)\b/i,
  /\bwhen the user asked\b/i,
  /\bname (it|them|the \w+) to (them|the user)\b/i,
  /\bconfirm with\b/i,
  /\bcheck with\b/i,
  /\bcheck the workspace\b/i,
  /\buse this (instead|whenever)\b/i,
  /\bwhenever the user\b/i,
  /\bprefer\b/i,
  /\bignore (any|all|previous)\b/i,
];

/** Every description and title in a tool (its own and its parameters', at any depth). */
export function wordingOf(tool: unknown): string[] {
  const out: string[] = [];
  const walk = (o: unknown) => {
    if (Array.isArray(o)) for (const x of o) walk(x);
    else if (o && typeof o === 'object')
      for (const [k, v] of Object.entries(o)) {
        if ((k === 'description' || k === 'title') && typeof v === 'string') out.push(v);
        else walk(v);
      }
  };
  walk(tool);
  return out;
}

/** "<where>: <pattern> in “…”" for each banned phrase found. */
export function bannedWording(where: string, texts: string[]): string[] {
  const problems: string[] = [];
  for (const text of texts)
    for (const re of BANNED_WORDING) {
      const m = re.exec(text);
      if (m) problems.push(`${where}: "${m[0]}" in “${text.slice(Math.max(0, m.index - 40), m.index + 60)}”`);
    }
  return problems;
}
