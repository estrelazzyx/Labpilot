import { readFileSync } from "node:fs";

const location = new URL("./research-pack/", import.meta.url);
const index = JSON.parse(readFileSync(new URL("manifest.json", location), "utf8"));
const sources = new Map(index.sources.map(source => [source.id, source]));
const provenance = ids => ids.map(id => {
  const source = sources.get(id);
  if (!source) throw new Error("Invalid bundled research source: " + id);
  return source;
});

function readText(folder, file) {
  if (!/^[a-z][a-z-]+\.md$/.test(file)) throw new Error("Invalid bundled research filename");
  const text = readFileSync(new URL(folder + "/" + file, location), "utf8").trim();
  if (!text || Buffer.byteLength(text) > 8192) throw new Error("Invalid bundled research text");
  return text;
}

export const researchDocuments = index.documents.map(document => ({
  file: document.file,
  text: readText("notes", document.file) + "\n\n参考来源（LabPilot 原创笔记）\n" +
    provenance(document.sources).map(source => source.creator + " · " + source.license + " · " + source.url).join("\n"),
}));
const guides = index.skills.map(({ id, file, title, sources: refs }) => ({
  id, title, version: index.version, text: readText("skills", file), sources: provenance(refs),
}));
const registry = new Map(guides.map(guide => [guide.id, guide]));
export const researchPack = {
  id: index.id, libraryKey: index.libraryKey, version: index.version, title: index.title, library: index.library, roles: index.roles,
  documents: index.documents.map(document => ({ ...document, sources: provenance(document.sources) })), skills: guides,
};

export function skillSnapshots(selected) {
  if (!Array.isArray(selected) || selected.length > 3 || new Set(selected).size !== selected.length
    || selected.some(id => !registry.has(id))) throw new Error("请选择此工作区支持的只读技能。");
  return selected.map(id => registry.get(id));
}

export function withSelectedSkills(snapshot, selected = []) {
  if (!Array.isArray(selected) || selected.length > 24 || new Set(selected).size !== selected.length) {
    throw new Error("无效的角色技能选择。");
  }
  const allowed = new Set([snapshot.main, ...snapshot.roles].flatMap(member =>
    (member.skillGuides ?? []).map(skill => member.id + "/" + skill.id)));
  if (selected.some(key => !allowed.has(key))) throw new Error("所选技能不属于此会话角色。");
  const enabled = new Set(selected);
  const filter = member => ({
    ...member, skillGuides: (member.skillGuides ?? []).filter(skill => enabled.has(member.id + "/" + skill.id)),
  });
  return { ...snapshot, main: filter(snapshot.main), roles: snapshot.roles.map(filter) };
}
