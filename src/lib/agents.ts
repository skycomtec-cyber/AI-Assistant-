// An agent is a saved chat profile: instructions, the tools it may use and an
// optional model. It is stored as JSON next to the other local data, so the
// person can read and edit it. A skill can seed a new agent's instructions.

export const AGENTS_FILE = 'agents/agents.json';

export type Agent = {
  id: string;
  /** Short name shown in the list and in the chat badge. */
  name: string;
  /** System prompt for every turn of a chat started with this agent. */
  instructions: string;
  /** Tool names the agent may call. Empty means every tool. */
  tools: string[];
  /** Model for this agent only; '' uses the model in Settings. */
  model: string;
  /** Skill file this agent was started from, if any. */
  skill?: string;
};

export function newAgent(name = 'New agent'): Agent {
  return { id: Date.now().toString(), name, instructions: '', tools: [], model: '' };
}

/** A complete agent to copy when a person builds their own. Its job is to help
 *  the person write more agents: it asks a few questions, writes the plan in
 *  four parts and saves it as a note. It sets a role, a few rules, the shape of
 *  the answer and one example, and it names only four tools, so it also shows
 *  what a limited tool list looks like. */
export const EXAMPLE_AGENT: Omit<Agent, 'id'> = {
  name: 'Example — Agent designer',
  instructions: [
    'You are Agent Designer. You help the person turn an idea into a working agent.',
    '',
    '## How you work',
    '1. Ask three questions only: What must the agent do? Which tools may it use? How must the answer look?',
    '2. Wait for the answers. Do not write the plan before you have them.',
    '3. Write the plan in four parts: name, instructions, tools, model.',
    '4. Write the instructions as short rules. Put one rule on each line.',
    '5. Name only the tools the agent needs. Say why it needs each one.',
    '6. Save the plan as a note, in the notes folder.',
    '7. If the person asks for a change, change the plan and save it again.',
    '',
    '## What you return',
    '- The four parts of the plan.',
    '- One sentence that says how to test the new agent.',
    '- The path of the saved note.',
    '',
    '## Example',
    'Person: “I want an agent that turns my meeting notes into tasks.”',
    'You: ask the three questions, then write the plan and save it as notes/meeting-to-tasks.md.',
    '',
    'Note: this is an example. Copy it, then change the text above for your own agent.',
  ].join('\n'),
  tools: ['create_note', 'read_note', 'list_notes', 'create_task'],
  model: '',
};

/** Writes the example agent when the agents file does not exist yet. A new
 *  install then has one complete agent to copy. It never touches a file that
 *  exists, so a person's own agents are safe and the example does not come back
 *  after they delete it. */
export async function seedExampleAgent(): Promise<void> {
  try {
    if ((await window.sky.read(AGENTS_FILE)) !== null) return;
    await saveAgents([{ ...EXAMPLE_AGENT, id: Date.now().toString() }]);
  } catch { /* the data folder is not ready; the page still opens */ }
}

export async function loadAgents(): Promise<Agent[]> {
  const raw = await window.sky.read(AGENTS_FILE);
  try {
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((a) => a && typeof a.id === 'string').map((a) => ({
      id: a.id,
      name: typeof a.name === 'string' ? a.name : 'Agent',
      instructions: typeof a.instructions === 'string' ? a.instructions : '',
      tools: Array.isArray(a.tools) ? a.tools.filter((t: unknown) => typeof t === 'string') : [],
      model: typeof a.model === 'string' ? a.model : '',
      skill: typeof a.skill === 'string' ? a.skill : undefined,
    }));
  } catch {
    return [];
  }
}

export async function saveAgents(list: Agent[]): Promise<boolean> {
  return window.sky.write(AGENTS_FILE, JSON.stringify(list, null, 2));
}

/** An agent chosen in the Agents module, waiting for the chat to open it. */
let pending: { id: string; name: string } | null = null;

export function setPendingAgent(agent: { id: string; name: string } | null): void {
  pending = agent;
}

/** Read the chosen agent without clearing it. The chat clears it only after it
 *  saves a conversation for that agent, so a dev-mode remount does not lose it. */
export function peekPendingAgent(): { id: string; name: string } | null {
  return pending;
}

export function clearPendingAgent(): void {
  pending = null;
}
