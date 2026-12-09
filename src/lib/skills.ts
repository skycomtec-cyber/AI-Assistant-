// A skill is a plain markdown prompt in skills/ inside the data folder. The app
// never runs one: a chat picks it up as that conversation's system prompt, so
// the person can read exactly what the assistant is being told.
import type { DefaultSkill } from './defaultSkills';

export const SKILLS_DIR = 'skills';
const SUMMARY_MAX = 160;
const HEADING = /^#{1,6}\s/;

export type Skill = {
  /** File name without `.md`; also the identity used by a chat. */
  name: string;
  path: string;
  title: string;
  /** First paragraph under "## Use this when", for the library list. */
  summary: string;
  text: string;
};

/** Title from the first `# ` heading, else a readable form of the file name. */
export function skillTitle(name: string, text: string): string {
  const heading = text.match(/^#\s+(.+)$/m);
  if (heading) return heading[1].trim();
  return name.replace(/[-_]+/g, ' ').trim() || name;
}

/** The first paragraph from `from` on, joined onto one line. */
function firstParagraph(lines: string[], from: number): string {
  const out: string[] = [];
  for (const line of lines.slice(from)) {
    const trimmed = line.trim();
    if (HEADING.test(trimmed)) {
      if (out.length) break;
      continue;
    }
    if (!trimmed) {
      if (out.length) break;
      continue;
    }
    out.push(trimmed);
  }
  return out.join(' ');
}

export function skillSummary(text: string): string {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((line) => /^##\s+use this when\s*$/i.test(line.trim()));
  const joined = firstParagraph(lines, at + 1);
  return joined.length > SUMMARY_MAX ? joined.slice(0, SUMMARY_MAX - 1).trimEnd() + '…' : joined;
}

export function parseSkill(name: string, text: string): Skill {
  return { name, path: `${SKILLS_DIR}/${name}.md`, title: skillTitle(name, text), summary: skillSummary(text), text };
}

export type SkillIo = {
  list: (dir: string) => Promise<{ name: string; isDir: boolean }[]>;
  write: (path: string, body: string) => Promise<boolean>;
};

/** Writes the default pack into an empty skills folder. Once any skill file
 *  exists the folder is the person's own: nothing is overwritten, and a deleted
 *  skill is not put back. */
export async function seedSkills(io: SkillIo, defaults: DefaultSkill[]): Promise<number> {
  let existing = 0;
  try { existing = (await io.list(SKILLS_DIR)).length; } catch { /* folder is not there yet */ }
  if (existing > 0) return 0;
  let added = 0;
  for (const skill of defaults) {
    if (await io.write(`${SKILLS_DIR}/${skill.name}.md`, skill.text)) added++;
  }
  return added;
}

/** The skill chosen in the Skills module, waiting for the chat to open it. One
 *  slot is enough: choosing a second skill just replaces the first. */
let pending: { name: string; title: string } | null = null;

export function setPendingSkill(skill: { name: string; title: string } | null): void {
  pending = skill;
}

export function takePendingSkill(): { name: string; title: string } | null {
  const chosen = pending;
  pending = null;
  return chosen;
}
