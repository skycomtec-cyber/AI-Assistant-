import React, { useEffect, useRef, useState } from 'react';
import { DEFAULT_SKILLS } from '../lib/defaultSkills';
import { SKILLS_DIR, parseSkill, seedSkills, setPendingSkill, type Skill } from '../lib/skills';

const skillIo = {
  list: (dir: string) => window.sky.list(dir),
  write: (path: string, body: string) => window.sky.write(path, body),
};

export default function Skills({ onOpenChat }: { onOpenChat: () => void }) {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [dirty, setDirty] = useState(false);
  const [status, setStatus] = useState('');
  const loaded = useRef(false);

  // The editor's live state, for the save timer and the unmount flush.
  const live = useRef({ selected, text, dirty });
  live.current = { selected, text, dirty };

  const load = async (select?: string) => {
    await seedSkills(skillIo, DEFAULT_SKILLS);
    const entries = await window.sky.list(SKILLS_DIR);
    const list: Skill[] = [];
    for (const entry of entries.filter((e) => !e.isDir && /\.md$/i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name))) {
      list.push(parseSkill(entry.name.replace(/\.md$/i, ''), (await window.sky.read(entry.path)) ?? ''));
    }
    setSkills(list);
    loaded.current = true;
    setSelected((cur) => (select && list.some((s) => s.name === select) ? select : cur && list.some((s) => s.name === cur) ? cur : list[0]?.name ?? null));
  };

  useEffect(() => { void load(); }, []);

  const skill = skills.find((s) => s.name === selected) ?? null;

  useEffect(() => {
    if (!loaded.current) return;
    setText(skill?.text ?? '');
    setDirty(false);
    setStatus('');
  }, [selected]);

  const save = async (name: string | null = live.current.selected) => {
    if (!name) return false;
    const body = live.current.text;
    const ok = await window.sky.write(`${SKILLS_DIR}/${name}.md`, body);
    setStatus(ok ? 'Saved' : 'Could not save');
    if (!ok) return false;
    setDirty(false);
    setSkills((prev) => prev.map((s) => (s.name === name ? parseSkill(name, body) : s)));
    return true;
  };

  useEffect(() => {
    if (!dirty || !selected) return;
    const t = setTimeout(() => { void save(selected); }, 800);
    return () => clearTimeout(t);
  }, [text, dirty, selected]);

  // Switching modules unmounts this one; a pending edit must still land.
  useEffect(() => () => {
    const s = live.current;
    if (s.dirty && s.selected) void window.sky.write(`${SKILLS_DIR}/${s.selected}.md`, s.text);
  }, []);

  const pick = async (name: string) => {
    if (name === selected) return;
    if (dirty) await save();
    setSelected(name);
  };

  const startChat = async () => {
    if (!skill) return;
    if (dirty) await save(skill.name);
    setPendingSkill({ name: skill.name, title: parseSkill(skill.name, text).title });
    onOpenChat();
  };

  const addSkill = async () => {
    const raw = prompt('New skill name (letters, digits and dashes):');
    if (!raw) return;
    const name = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!name) return;
    if (skills.some((s) => s.name === name)) { setStatus('That name is already used'); return; }
    const body = `# ${name.replace(/-/g, ' ')}\n\n## Use this when\n\n## Method\n\n## Output\n`;
    if (!(await window.sky.write(`${SKILLS_DIR}/${name}.md`, body))) { setStatus('Could not create the skill'); return; }
    await load(name);
  };

  const removeSkill = async () => {
    if (!skill) return;
    if (!confirm(`Delete the “${skill.title}” skill file?\n\n${SKILLS_DIR}/${skill.name}.md will be removed.`)) return;
    if (!(await window.sky.delete(`${SKILLS_DIR}/${skill.name}.md`))) { setStatus('Could not delete the skill'); return; }
    await load();
  };

  return (
    <div className="split" style={{ height: 'calc(100vh - 120px)' }}>
      <div className="pane card">
        <div className="row" style={{ marginBottom: 8 }}>
          <button className="btn primary" onClick={addSkill}>+ Skill</button>
          <button className="btn" onClick={() => window.sky.openPath(SKILLS_DIR)}>Open folder</button>
        </div>
        <div className="muted" style={{ marginBottom: 8, fontSize: 12, lineHeight: 1.5 }}>
          Plain markdown in {SKILLS_DIR}/. A skill is used as the instructions of a chat you start with it.
        </div>
        <div className="list">
          {skills.map((s) => (
            <div key={s.name} className={`listitem ${selected === s.name ? 'active' : ''}`} onClick={() => void pick(s.name)}>
              <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{s.title}</span>
                <span className="muted" style={{ fontSize: 11, lineHeight: 1.4 }}>{s.summary || s.name}</span>
              </span>
            </div>
          ))}
          {skills.length === 0 && <div className="empty">No skills yet</div>}
        </div>
      </div>
      <div className="pane card" style={{ display: 'flex', flexDirection: 'column' }}>
        {skill ? (
          <>
            <div className="row" style={{ marginBottom: 8, justifyContent: 'space-between', gap: 8 }}>
              <span className="muted">{skill.path}</span>
              <div className="row" style={{ gap: 6 }}>
                {dirty && <span className="badge">unsaved</span>}
                <button className="btn" onClick={() => void save()} disabled={!dirty}>Save</button>
                <button className="btn danger" onClick={removeSkill}>Delete</button>
                <button className="btn primary" onClick={startChat}>Start chat with this skill</button>
              </div>
            </div>
            <textarea
              className="textarea"
              style={{ flex: 1, minHeight: 0 }}
              aria-label={`${skill.title} skill text`}
              value={text}
              onChange={(e) => { setText(e.target.value); setDirty(true); }}
            />
            {status && <div className="muted" style={{ marginTop: 6 }}>{status}</div>}
          </>
        ) : (
          <div className="empty">Select a skill, or add one</div>
        )}
      </div>
    </div>
  );
}
