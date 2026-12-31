import { memo } from "react";
import { CodeXml, FileSearch, FlaskConical, FolderOpen } from "lucide-react";

const ideas = [
  { label: "梳理项目", hint: "目标与进展", icon: FolderOpen, text: "先梳理当前项目的结构、研究目标和已有进展，列出需要我补充的信息。" },
  { label: "设计实验", hint: "变量与对照", icon: FlaskConical, text: "帮我设计一组对照实验。先和我确认研究假设、变量与评估指标，再列出可复现的步骤。" },
  { label: "核对结论", hint: "出处与证据", icon: FileSearch, text: "请帮我逐条核对结论与原始资料。标明可追溯的出处、证据缺口和需要进一步验证的地方。" },
  { label: "检查代码", hint: "风险与测试", icon: CodeXml, text: "审查当前项目的代码，按影响范围列出问题、复现方法和建议的测试。先不要修改文件。" },
];

export function ResearchStarters({ onChoose }: { onChoose: (text: string) => void }) {
  return <div className="research-starters" role="group" aria-label="快速填写任务">
    {ideas.map(({ label, hint, icon: Icon, text }) =>
      <button type="button" key={label} onClick={() => onChoose(text)} title={text} aria-label={label}>
        <span className="starter-mark"><Icon size={18} aria-hidden="true" /></span>
        <span className="starter-copy">{label}<small>{hint}</small></span>
      </button>)}
  </div>;
}

// Purely decorative contour lines. Render once, independently of draft edits.
export const ResearchLandscape = memo(function ResearchLandscape() {
  const height = (u: number, v: number) => {
    const peak = (x: number, y: number, width: number, depth: number) =>
      Math.exp(-(((u - x) / width) ** 2 + ((v - y) / depth) ** 2));
    return 86 * peak(0.62, 0.42, 0.16, 0.32) + 41 * peak(0.28, 0.67, 0.15, 0.29)
      + 23 * peak(0.86, 0.75, 0.14, 0.3);
  };
  const point = (u: number, v: number) => ({
    x: +(5 + 255 * u + 66 * v).toFixed(1),
    y: +(98 - 23 * u + 48 * v - height(u, v)).toFixed(1),
  });
  const path = (count: number, sample: (t: number) => { x: number; y: number }) =>
    Array.from({ length: count + 1 }, (_, i) => {
      const { x, y } = sample(i / count);
      return (i ? "L" : "M") + x + " " + y;
    }).join("");
  return <svg className="research-landscape" aria-hidden="true" viewBox="0 0 340 156" fill="none">
    <defs>
      <radialGradient id="research-atmosphere">
        <stop stopColor="currentColor" stopOpacity=".105" />
        <stop offset="1" stopColor="currentColor" stopOpacity="0" />
      </radialGradient>
      <linearGradient id="research-lines" x1="0" x2="1" y1="0.5" y2="0.5">
        <stop stopColor="currentColor" stopOpacity="0" />
        <stop offset=".27" stopColor="currentColor" stopOpacity=".85" />
        <stop offset=".59" stopColor="currentColor" />
        <stop offset=".89" stopColor="#28adbb" stopOpacity=".9" />
        <stop offset="1" stopColor="#28adbb" stopOpacity="0" />
      </linearGradient>
    </defs>
    <ellipse cx="190" cy="80" rx="148" ry="76" fill="url(#research-atmosphere)" />
    <g stroke="currentColor" opacity=".32" strokeDasharray="2 4">
      <path d="M12 65H329M62 18V138M255 8V144" />
    </g>
    <path d="M55 65h14m-7-7v14m187-7h12m-6-6v12" stroke="currentColor" opacity=".6" />
    <g stroke="url(#research-lines)" strokeWidth=".85">
      {Array.from({ length: 23 }, (_, i) =>
        <path key={i} opacity={0.3 + i / 38} d={path(68, t => point(t, i / 22))} />)}
    </g>
    <g stroke="currentColor" strokeWidth=".6" opacity=".22">
      {Array.from({ length: 25 }, (_, i) =>
        <path key={i} d={path(30, t => point((i + 4) / 32, t))} />)}
    </g>
    {[[0.28, 0.66], [0.62, 0.42], [0.86, 0.75]].map(([u, v], index) => {
      const { x, y } = point(u, v);
      return <g key={u} transform={`translate(${x} ${y})`} fill={index === 2 ? "#22a9b7" : "currentColor"}>
        <circle r="8" opacity=".13" /><circle r="3.7" stroke="var(--wb-page)" strokeWidth="1.5" />
      </g>;
    })}
  </svg>;
});
