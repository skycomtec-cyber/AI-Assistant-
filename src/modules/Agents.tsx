import React, { useEffect, useRef, useState } from 'react';
import { useSettings } from '../store';
import { ollamaRoot } from '../lib/ai';
import { TOOLS } from '../lib/chatTools';
import { AGENTS_FILE, Agent, loadAgents, newAgent, saveAgents, seedExampleAgent, setPendingAgent } from '../lib/agents';
import { SKILLS_DIR, seedSkills, setPendingSkill } from '../lib/skills';
import { parseSkill, type Skill } from '../lib/skills';
import { DEFAULT_SKILLS } from '../lib/defaultSkills';

export default function AgentsModule({ onOpenChat }: { onOpenChat: () => void }) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [modelsKnown, setModelsKnown] = useState(false);
  const [modelStatus, setModelStatus] = useState('');
  const settings = useSettings();
  const loaded = useRef(false);

  const agent = agents.find((a) => a.id === selected) ?? null;

  const load = async (select?: string) => {
    await seedExampleAgent();
    const list = await loadAgents();
    setAgents(list);
    loaded.current = true;
    setSelected((cur) =>
      select && list.some((a) => a.id === select) ? select
        : cur && list.some((a) => a.id === cur) ? cur
          : list[0]?.id ?? null,
    );
  };

  const loadSkills = async () => {
    await seedSkills({ list: (d) => window.sky.list(d), write: (p, b) => window.sky.write(p, b) }, DEFAULT_SKILLS);
    const entries = await window.sky.list(SKILLS_DIR);
    const list: Skill[] = [];
    for (const entry of entries.filter((e) => !e.isDir && /\.md$/i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name))) {
      list.push(parseSkill(entry.name.replace(/\.md$/i, ''), (await window.sky.read(entry.path)) ?? ''));
    }
    setSkills(list);
  };

  useEffect(() => { void load(); void loadSkills(); }, []);

  // The models this PC offers, so the agent's model can be picked from them and
  // a name that is not installed is visible before a chat fails on it.
  const detectModels = async () => {
    setModelStatus('Checking the models on this PC…');
    const r = await window.sky.aiModels(settings.baseUrl, settings.apiKey);
    if (!r.ok) {
      setModels([]);
      setModelsKnown(false);
      setModelStatus(`Could not list the models: ${r.message ?? 'unknown error'}`);
      return;
    }
    setModels(r.models);
    setModelsKnown(true);
    setModelStatus(
      r.models.length
        ? `${r.models.length} model${r.models.length === 1 ? '' : 's'} found on this PC.`
        : 'No models found on this PC. Pull one first.',
    );
  };

  useEffect(() => { void detectModels(); }, [settings.baseUrl, settings.apiKey]);

  /** A model name saved on the agent that this PC does not offer. */
  const missingModel = (a: Agent) => a.model.trim() !== '' && modelsKnown && !models.includes(a.model.trim());

  // Save after a pause, so typing does not write the file on every key.
  useEffect(() => {
    if (!loaded.current) return;
    const t = setTimeout(() => { void saveAgents(agents); }, 800);
    return () => clearTimeout(t);
  }, [agents]);

  // A pending edit must still land when this module unmounts.
  const live = useRef(agents);
  live.current = agents;
  useEffect(() => () => { if (loaded.current) void saveAgents(live.current); }, []);

  const patch = (id: string, next: Partial<Agent>) => {
    setAgents((prev) => prev.map((a) => (a.id === id ? { ...a, ...next } : a)));
    setStatus('');
  };

  const addAgent = () => {
    const a = newAgent(`Agent ${agents.length + 1}`);
    setAgents((prev) => [a, ...prev]);
    setSelected(a.id);
    setStatus('');
  };

  /** Turn a skill's text into the instructions of a new agent. */
  const addFromSkill = (name: string) => {
    const skill = skills.find((s) => s.name === name);
    if (!skill) return;
    const a: Agent = { ...newAgent(skill.title), instructions: skill.text.trim(), skill: skill.name };
    setAgents((prev) => [a, ...prev]);
    setSelected(a.id);
    setStatus('');
  };

  /** A full copy of the open agent, so the example can be used as a start. */
  const duplicateAgent = () => {
    if (!agent) return;
    let id = Date.now().toString();
    while (agents.some((a) => a.id === id)) id = `${id}0`;
    const copy: Agent = { ...agent, id, name: `${agent.name} (copy)` };
    setAgents((prev) => [copy, ...prev]);
    setSelected(id);
    setStatus('');
  };

  const removeAgent = () => {
    if (!agent) return;
    if (!confirm(`Delete the “${agent.name}” agent?\n\nThis does not delete its skill file.`)) return;
    const next = agents.filter((a) => a.id !== agent.id);
    setAgents(next);
    setSelected(next[0]?.id ?? null);
    void saveAgents(next);
  };

  const startChat = async () => {
    if (!agent) return;
    if (!agent.name.trim()) { setStatus('Give the agent a name first'); return; }
    await saveAgents(agents);
    setPendingAgent({ id: agent.id, name: agent.name.trim() });
    onOpenChat();
  };

  const startFromSkill = (name: string) => {
    const skill = skills.find((s) => s.name === name);
    if (!skill) return;
    setPendingSkill({ name: skill.name, title: skill.title });
    onOpenChat();
  };

  const toggleTool = (id: string, tool: string) => {
    if (!agent) return;
    const has = agent.tools.includes(tool);
    patch(id, { tools: has ? agent.tools.filter((t) => t !== tool) : [...agent.tools, tool] });
  };

  return (
    <div className="split" style={{ height: 'calc(100vh - 120px)' }}>
      <div className="pane card">
        <div className="row" style={{ marginBottom: 8 }}>
          <button className="btn primary" onClick={addAgent}>+ Agent</button>
          <button className="btn" onClick={() => window.sky.openPath('agents')}>Open folder</button>
        </div>
        <select
          className="input"
          aria-label="New agent from a skill"
          style={{ marginBottom: 8 }}
          value=""
          onChange={(e) => { if (e.target.value) addFromSkill(e.target.value); }}
        >
          <option value="">New agent from a skill…</option>
          {skills.map((s) => <option key={s.name} value={s.name}>{s.title}</option>)}
        </select>
        <div className="muted" style={{ marginBottom: 8, fontSize: 12, lineHeight: 1.5 }}>
          Saved in {AGENTS_FILE}. An agent gives a chat its instructions, tools and model.
        </div>
        <div className="list">
          {agents.map((a) => (
            <div key={a.id} className={`listitem ${selected === a.id ? 'active' : ''}`} onClick={() => setSelected(a.id)}>
              <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{a.name || 'Untitled agent'}</span>
                <span className="muted" style={{ fontSize: 11, lineHeight: 1.4 }}>
                  {a.tools.length ? `${a.tools.length} tool${a.tools.length === 1 ? '' : 's'}` : 'All tools'}
                  {a.model ? ` · ${a.model}` : ''}
                  {a.skill ? ` · from ${a.skill}` : ''}
                </span>
                {missingModel(a) && (
                  <span style={{ color: 'var(--warn)', fontSize: 11 }}>⚠ {a.model.trim()} is not installed</span>
                )}
              </span>
            </div>
          ))}
          {agents.length === 0 && <div className="empty">No agents yet</div>}
        </div>
      </div>

      <div className="pane card" style={{ display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
        {agent ? (
          <>
            <div className="row" style={{ marginBottom: 8, justifyContent: 'space-between', gap: 8 }}>
              <span className="muted">Agent</span>
              <div className="row" style={{ gap: 6 }}>
                <button className="btn" onClick={duplicateAgent}>Duplicate</button>
                <button className="btn danger" onClick={removeAgent}>Delete</button>
                <button className="btn primary" onClick={startChat}>Start chat with this agent</button>
              </div>
            </div>
            <label className="muted">Name</label>
            <input className="input" value={agent.name} onChange={(e) => patch(agent.id, { name: e.target.value })} />
            <label className="muted" style={{ marginTop: 10 }}>Instructions (the system prompt for each turn)</label>
            <textarea
              className="textarea"
              style={{ minHeight: 180 }}
              value={agent.instructions}
              onChange={(e) => patch(agent.id, { instructions: e.target.value })}
              placeholder="You are a support agent. Answer in short steps, and always cite the note you used."
            />
            <div className="row" style={{ marginTop: 10, justifyContent: 'space-between', alignItems: 'center' }}>
              <label className="muted">Model (empty uses the model in Settings)</label>
              <button className="btn" style={{ padding: '1px 8px', fontSize: 11 }} onClick={() => void detectModels()}>Check models</button>
            </div>
            <input
              className="input"
              value={agent.model}
              list="agent-model-list"
              onChange={(e) => patch(agent.id, { model: e.target.value })}
              placeholder="Pick a model on this PC, or leave empty"
            />
            <datalist id="agent-model-list">
              {models.map((m) => <option key={m} value={m} />)}
            </datalist>
            {modelStatus && <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>{modelStatus}</div>}
            {missingModel(agent) && (
              <div className="notice error" role="status" style={{ marginTop: 6 }}>
                <span style={{ flex: 1 }}>
                  “{agent.model.trim()}” is not installed on this PC, so a chat with this agent will fail. Pick a detected model.
                  {ollamaRoot(settings.baseUrl) ? ` Or run: ollama pull ${agent.model.trim()}` : ''}
                </span>
              </div>
            )}

            <div className="row" style={{ marginTop: 12, justifyContent: 'space-between' }}>
              <label className="muted">Tools this agent may call (none ticked means all)</label>
              <div className="row" style={{ gap: 6 }}>
                <button className="btn" onClick={() => patch(agent.id, { tools: [] })}>All</button>
                <button className="btn" onClick={() => patch(agent.id, { tools: TOOLS.map((t) => t.function.name) })}>Pick all</button>
              </div>
            </div>
            <div className="grid2" style={{ gap: 6, marginTop: 6 }}>
              {TOOLS.map((t) => {
                const name = t.function.name;
                return (
                  <label key={name} className="row" style={{ gap: 6, alignItems: 'center', fontSize: 12 }} title={t.function.description}>
                    <input
                      type="checkbox"
                      checked={agent.tools.includes(name)}
                      onChange={() => toggleTool(agent.id, name)}
                    />
                    {name}
                  </label>
                );
              })}
            </div>

            <div className="muted" style={{ marginTop: 12, fontSize: 12 }}>
              A ticked tool is offered to the model only in chats started with this agent. Empty list = all tools.
            </div>
            {agent.skill && (
              <div className="row" style={{ marginTop: 8, gap: 8 }}>
                <span className="badge">From skill: {agent.skill}</span>
                <button className="btn" style={{ padding: '2px 8px' }} onClick={() => startFromSkill(agent.skill!)}>Start chat with the skill instead</button>
              </div>
            )}
            {status && <div className="muted" style={{ marginTop: 8 }}>{status}</div>}
          </>
        ) : (
          <div className="empty">Select an agent, or add one</div>
        )}
      </div>
    </div>
  );
}
