import { describe, expect, it } from 'vitest';
import { parseCommand } from './command';

describe('parseCommand', () => {
  it('splits arguments on whitespace', () => {
    expect(parseCommand('node script.js')).toEqual(['node', 'script.js']);
    expect(parseCommand('  python   app.py  ')).toEqual(['python', 'app.py']);
  });

  it('keeps quoted arguments together', () => {
    expect(parseCommand('node "my script.js" --flag')).toEqual(['node', 'my script.js', '--flag']);
    expect(parseCommand("python 'a b.py'")).toEqual(['python', 'a b.py']);
  });

  it('allows Windows paths', () => {
    expect(parseCommand('node C:\\Users\\HP\\Skycomtec\\scripts\\a.js')).toEqual([
      'node',
      'C:\\Users\\HP\\Skycomtec\\scripts\\a.js',
    ]);
  });

  it('rejects shell operators and chaining', () => {
    for (const cmd of ['a && b', 'a; b', 'a | b', 'a > b', 'a < b', 'a & b', 'echo $HOME', 'echo `whoami`']) {
      expect(parseCommand(cmd)).toBeNull();
    }
  });

  it('rejects empty input and unmatched quotes', () => {
    expect(parseCommand('')).toBeNull();
    expect(parseCommand('   ')).toBeNull();
    expect(parseCommand('node "unterminated')).toBeNull();
  });
});