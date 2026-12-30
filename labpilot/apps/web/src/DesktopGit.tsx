import { useCallback, useEffect, useRef, useState } from "react";
import { GitBranch, RefreshCw } from "lucide-react";
import type { DesktopCommand, GitCommit, GitCommitFiles, GitDiff, GitHistory, GitSection, GitStatus } from "./agent/desktop-wire";

const sections: { id: GitSection; title: string }[] = [
  { id: "staged", title: "已暂存" }, { id: "unstaged", title: "未暂存" }, { id: "untracked", title: "未跟踪" },
];

export function DesktopGit({ project, request }: { project: string; request: (command: DesktopCommand) => Promise<unknown> }) {
  const [showHistory, setShowHistory] = useState(false);
  const [status, setStatus] = useState<GitStatus>();
  const [selected, setSelected] = useState<{ section: GitSection; path: string }>();
  const [diff, setDiff] = useState<GitDiff>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    setBusy(true); setError(""); setSelected(undefined); setDiff(undefined);
    try {
      const next = await request({ type: "desktop_git_status", project }) as GitStatus;
      if (id === sequence.current) setStatus(next);
    } catch (failure) {
      if (id === sequence.current) { setStatus(undefined); setError((failure as Error).message); }
    } finally { if (id === sequence.current) setBusy(false); }
  }, [project, request]);
  useEffect(() => { void refresh(); return () => { sequence.current++; }; }, [refresh]);

  const open = async (section: GitSection, path: string) => {
    const id = ++sequence.current;
    setSelected({ section, path }); setDiff(undefined); setError(""); setBusy(true);
    try {
      const value = await request({ type: "desktop_git_diff", project, section, path }) as GitDiff;
      if (id === sequence.current) setDiff(value);
    } catch (failure) {
      if (id === sequence.current) setError((failure as Error).message);
    } finally { if (id === sequence.current) setBusy(false); }
  };

  return <div className="desktop-git">
    <header><div><GitBranch size={17} /><strong>{showHistory ? "本地提交历史" : "当前工作区改动"}</strong></div>
      <button type="button" onClick={() => void refresh()} disabled={busy} title="刷新 Git 改动" aria-label="刷新 Git 改动"><RefreshCw size={15} /></button></header>
    <nav className="desktop-git-tabs" aria-label="Git 视图">
      <button type="button" aria-pressed={!showHistory} onClick={() => setShowHistory(false)}>当前工作区</button>
      <button type="button" aria-pressed={showHistory} onClick={() => setShowHistory(true)}>提交历史</button>
    </nav>
    {showHistory ? <CommitHistory project={project} request={request} /> : <>
    {busy && <small role="status">正在读取本机改动…</small>}
    {error && <p role="alert">{error}</p>}
    {status?.kind === "not-git" && <p>当前项目根目录没有独立的 Git 仓库。</p>}
    {status?.kind === "git" && <>
      <small className="desktop-git-branch">分支 · {status.branch}</small>
      {status.limited && <small>部分文件超出大小或数量限制，或使用了不支持的文件类型。</small>}
      {sections.every(({ id }) => !status[id].length) && !status.limited && <p>工作区干净。</p>}
      {sections.map(({ id, title }) => <section key={id} aria-label={title}>
        <h3>{title} <span>{status[id].length}</span></h3>
        {status[id].map(file => <button type="button" key={file.path} disabled={!file.preview}
          aria-pressed={selected?.path === file.path && selected.section === id} onClick={() => void open(id, file.path)}>
          <span>{file.path}</span><small>{file.status}</small>
        </button>)}
      </section>)}
    </>}
    {selected && <div className="desktop-git-diff" aria-label="选中文件差异">
      <strong>{selected.path}</strong><small>{sections.find(section => section.id === selected.section)?.title}</small>
      {diff?.kind === "binary" && <p>二进制文件无法显示文本差异。</p>}
      {diff?.kind === "text" && <pre tabIndex={0}>{diff.text.split("\n").map((line, index) => <span key={index} data-line={line.startsWith("+") ? "add" : line.startsWith("-") ? "remove" : undefined}>{line + "\n"}</span>)}</pre>}
    </div>}
    </>}
  </div>;
}

function CommitHistory({ project, request }: { project: string; request: (command: DesktopCommand) => Promise<unknown> }) {
  const [history, setHistory] = useState<GitHistory>();
  const [commit, setCommit] = useState<GitCommit>();
  const [files, setFiles] = useState<GitCommitFiles>();
  const [path, setPath] = useState("");
  const [diff, setDiff] = useState<GitDiff>();
  const [error, setError] = useState("");
  const current = useRef(0);
  useEffect(() => {
    const sequence = ++current.current;
    void request({ type: "desktop_git_history", project }).then(result => {
      if (sequence === current.current) setHistory(result as GitHistory);
    }).catch(failure => { if (sequence === current.current) setError((failure as Error).message); });
    return () => { current.current++; };
  }, [project, request]);
  const openCommit = async (next: GitCommit) => {
    const sequence = ++current.current;
    setCommit(next); setFiles(undefined); setPath(""); setDiff(undefined); setError("");
    try {
      const result = await request({ type: "desktop_git_commit", project, commit: next.id }) as GitCommitFiles;
      if (sequence === current.current) setFiles(result);
    } catch (failure) { if (sequence === current.current) setError((failure as Error).message); }
  };
  const openDiff = async (name: string) => {
    if (!commit) return;
    const sequence = ++current.current;
    setPath(name); setDiff(undefined); setError("");
    try {
      const result = await request({ type: "desktop_git_commit_diff", project, commit: commit.id, path: name }) as GitDiff;
      if (sequence === current.current) setDiff(result);
    } catch (failure) { if (sequence === current.current) setError((failure as Error).message); }
  };

  return <>
    {error && <p role="alert">{error}</p>}
    {history?.kind === "not-git" && <p>当前项目没有独立 Git 仓库。</p>}
    {history?.kind === "history" && <section aria-label="本地提交历史">
      <h3>本地提交历史</h3>
      {!history.commits.length && <p>当前分支还没有提交。</p>}
      {history.commits.map(entry => <button type="button" key={entry.id} onClick={() => void openCommit(entry)}
        aria-pressed={entry.id === commit?.id}><span>{entry.title || "无标题提交"}</span><small>{entry.id.slice(0, 7)}</small></button>)}
    </section>}
    {files?.kind === "commit" && <section aria-label="提交文件">
      <h3>提交文件 · {files.commit.id.slice(0, 7)}</h3>
      {files.limited && <small>只显示前 150 个文件。</small>}
      {!files.files.length && <p>此提交没有可列出的文件。</p>}
      {files.files.map(file => <button type="button" key={file.path} disabled={!file.preview}
        aria-pressed={file.path === path} onClick={() => void openDiff(file.path)}>
        <span>{file.path}</span><small>{file.status}</small>
      </button>)}
    </section>}
    {path && <div className="desktop-git-diff" aria-label="提交差异">
      <strong>{path}</strong><small>历史提交 · {commit?.id.slice(0, 7)}</small>
      {diff?.kind === "binary" && <p>二进制文件无法显示文本差异。</p>}
      {diff?.kind === "text" && <pre tabIndex={0}>{diff.text.split("\n").map((line, index) =>
        <span key={index} data-line={line.startsWith("+") ? "add" : line.startsWith("-") ? "remove" : undefined}>{line + "\n"}</span>)}</pre>}
    </div>}
  </>;
}
