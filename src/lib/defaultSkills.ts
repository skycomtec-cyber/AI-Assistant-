// The default skill pack. The markdown files next to this module ship with the
// app and are seeded into the data folder, so the person can read and edit them
// there like any other note.
import docRemediation from './skills/at-doc-remediation.md?raw';
import scriptBuilder from './skills/at-script-builder.md?raw';
import troubleshoot from './skills/at-troubleshoot.md?raw';
import unknownDevice from './skills/at-unknown-device.md?raw';

export type DefaultSkill = { name: string; text: string };

export const DEFAULT_SKILLS: DefaultSkill[] = [
  { name: 'at-troubleshoot', text: troubleshoot },
  { name: 'at-doc-remediation', text: docRemediation },
  { name: 'at-script-builder', text: scriptBuilder },
  { name: 'at-unknown-device', text: unknownDevice },
];
