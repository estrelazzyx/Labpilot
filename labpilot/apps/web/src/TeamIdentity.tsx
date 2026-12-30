import { BookOpen, BrainCircuit, ClipboardCheck, Compass, Database, Info, ScanLine, ShieldCheck, UserRound, Users } from "lucide-react";
import type { TeamMessage, TeamRole } from "./agent/team-wire";
import "./team-identity.css";

type Identity = { name: string; roleId?: string; kind?: "user" | "system" | "group" };
const preset = new Map([
  ["main", { icon: Compass, tone: "teal" }],
  ["papers", { icon: BookOpen, tone: "blue" }],
  ["splits", { icon: Database, tone: "amber" }],
  ["model-design", { icon: BrainCircuit, tone: "violet" }],
  ["diagnostics", { icon: ScanLine, tone: "rose" }],
  ["evaluation", { icon: ClipboardCheck, tone: "teal" }],
  ["independent-review", { icon: ShieldCheck, tone: "violet" }],
]);

export function messageIdentity(message: Pick<TeamMessage, "kind" | "name" | "roleId">, roster: TeamRole[]): Identity {
  if (message.kind === "user") return { name: "你", kind: "user" };
  if (message.kind === "error" || message.kind === "search" || message.kind === "progress") return { name: "系统", kind: "system" };
  const member = roster.find(role => role.id === message.roleId);
  return { name: member?.name ?? (message.name.trim() || "历史角色"), roleId: message.roleId };
}

export function TeamAvatar({ identity, research = false }: { identity: Identity; research?: boolean }) {
  const mark = identity.kind === "user" ? { icon: UserRound, tone: "neutral" }
    : identity.kind === "system" ? { icon: Info, tone: "neutral" }
    : identity.kind === "group" ? { icon: Users, tone: "teal" }
    : identity.roleId && (research || identity.roleId === "main") ? preset.get(identity.roleId) : undefined;
  const Icon = mark?.icon;
  const monogram = Array.from(identity.name.trim())[0]?.toLocaleUpperCase();
  const key = identity.roleId ?? identity.name;
  const hash = Array.from(key).reduce((sum, char) => (Math.imul(31, sum) + (char.codePointAt(0) ?? 0)) >>> 0, 0);
  const tone = mark?.tone ?? ["teal", "blue", "amber", "violet", "rose"][hash % 5];
  return <span className="team-identity-avatar" data-icon={Icon ? identity.kind ?? identity.roleId : "monogram"} data-tone={tone} aria-hidden="true">
    {Icon ? <Icon size="58%" strokeWidth={1.9} /> : monogram || <UserRound size="58%" />}
  </span>;
}

export function TeamIdentity({ identity, research = false }: { identity: Identity; research?: boolean }) {
  return <span className="team-identity">
    <TeamAvatar identity={identity} research={research} />
    <strong className="team-identity-name" title={identity.name}>{identity.name}</strong>
  </span>;
}
