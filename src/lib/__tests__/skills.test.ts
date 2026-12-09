import { describe, expect, it } from 'vitest';
import { DEFAULT_SKILLS } from '../defaultSkills';
import {
  SKILLS_DIR,
  parseSkill,
  seedSkills,
  setPendingSkill,
  skillSummary,
  skillTitle,
  takePendingSkill,
  type SkillIo,
} from '../skills';

const sample = [
  '# AT Troubleshoot',
  '',
  'You are an assistant.',
  '',
  '## Use this when',
  '',
  'The person reports that',
  'technology stopped working.',
  '',
  '## Method',
  '',
  '1. Check the obvious first.',
  '',
].join('\n');

function memoryIo(files: Record<string, string> = {}, opts: { failWrite?: boolean; listThrows?: boolean } = {}) {
  const written: Record<string, string> = {};
  const io: SkillIo = {
    list: async () => {
      if (opts.listThrows) throw new Error('no folder');
      return Object.keys(files)
        .filter((p) => p.startsWith(SKILLS_DIR + '/'))
        .map((p) => ({ name: p.slice(SKILLS_DIR.length + 1), isDir: false }));
    },
    write: async (path, body) => {
      if (opts.failWrite) return false;
      written[path] = body;
      return true;
    },
  };
  return { written, io };
}

describe('skill files', () => {
  it('takes the title from the first heading', () => {
    expect(parseSkill('at-troubleshoot', sample).title).toBe('AT Troubleshoot');
    expect(skillTitle('my-own-skill', 'no heading here')).toBe('my own skill');
  });

  it('summarises the "Use this when" paragraph on a single line', () => {
    expect(skillSummary(sample)).toBe('The person reports that technology stopped working.');
    expect(parseSkill('at-troubleshoot', sample).path).toBe('skills/at-troubleshoot.md');
  });

  it('falls back to the opening paragraph, and truncates a long summary', () => {
    expect(skillSummary('# Title\n\nFirst line\nsecond line.\n\n## Method\n\nsteps\n')).toBe('First line second line.');
    const long = '# Title\n\n## Use this when\n\n' + 'word '.repeat(80);
    const summary = skillSummary(long);
    expect(summary.length).toBeLessThanOrEqual(160);
    expect(summary.endsWith('…')).toBe(true);
    expect(skillSummary('# Only a title\n')).toBe('');
  });
});

describe('seeding the default pack', () => {
  it('writes the defaults into an empty or missing skills folder', async () => {
    const missing = memoryIo({}, { listThrows: true });
    expect(await seedSkills(missing.io, DEFAULT_SKILLS)).toBe(DEFAULT_SKILLS.length);
    expect(Object.keys(missing.written)).toEqual(DEFAULT_SKILLS.map((s) => `skills/${s.name}.md`));
    expect(missing.written['skills/at-troubleshoot.md'].startsWith('# AT Troubleshoot')).toBe(true);
  });

  it('leaves a skills folder that already has a file alone', async () => {
    const mine = memoryIo({ 'skills/at-troubleshoot.md': '# My edited skill\n' });
    expect(await seedSkills(mine.io, DEFAULT_SKILLS)).toBe(0);
    expect(mine.written).toEqual({});
  });
});

describe('the shipped pack', () => {
  it('has four skills with a heading and a summary each', () => {
    expect(DEFAULT_SKILLS).toHaveLength(4);
    for (const skill of DEFAULT_SKILLS) {
      const parsed = parseSkill(skill.name, skill.text);
      expect(parsed.title.length).toBeGreaterThan(3);
      expect(parsed.summary.length).toBeGreaterThan(20);
    }
  });
});

describe('handing a skill to the chat', () => {
  it('is taken once, then cleared', () => {
    expect(takePendingSkill()).toBeNull();
    setPendingSkill({ name: 'at-troubleshoot', title: 'AT Troubleshoot' });
    expect(takePendingSkill()).toEqual({ name: 'at-troubleshoot', title: 'AT Troubleshoot' });
    expect(takePendingSkill()).toBeNull();
  });
});
