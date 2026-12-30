import { useEffect, useRef, useState } from "react";
import { ArrowUp, Check, ChevronDown, ChevronRight, Folder, FolderOpen, Home, LoaderCircle, Plus, Search, Upload, X } from "lucide-react";
import type { ClientCommand, DirectoryListing } from "./agent/types";
import "./project-picker.css";

type Props = {
  project: string;
  projects: string[];
  connected: boolean;
  request: (command: ClientCommand) => Promise<unknown>;
  onSwitch: (path: string) => void;
};

export function ProjectPicker({ project, projects, connected, request, onSwitch }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"open" | "create" | "import" | null>(null);
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [filter, setFilter] = useState("");
  const [name, setName] = useState("");
  const [advancedPath, setAdvancedPath] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const browseVersion = useRef(0);
  const cancelled = useRef(false);
  const nameError = name && (!name.trim() || name.trim() === "." || name.trim() === ".." || /[/\\\x00-\x1f]/.test(name)) ? "项目名称不能包含路径分隔符、控制字符或为 . / .." : "";

  useEffect(() => {
    const dismiss = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);
  useEffect(() => {
    if (mode) dialogRef.current?.showModal();
    else dialogRef.current?.close();
  }, [mode]);
  useEffect(() => () => { cancelled.current = true; browseVersion.current++; }, []);

  const browse = async (path?: string) => {
    const version = ++browseVersion.current;
    setLoading(true);
    setError("");
    try {
      const result = await request({ type: "browse_directories", ...(path === undefined ? {} : { path }) }) as DirectoryListing;
      if (version !== browseVersion.current) return;
      setListing(result);
      setAdvancedPath(result.path);
      setFilter("");
    } catch (cause) {
      if (version === browseVersion.current) setError((cause as Error).message);
    } finally {
      if (version === browseVersion.current) setLoading(false);
    }
  };
  const start = (next: "open" | "create" | "import") => {
    setOpen(false);
    setMode(next);
    setName("");
    setError("");
    setProgress("");
    setListing(null);
    cancelled.current = false;
    if (next !== "import") void browse(project || undefined);
  };
  const close = () => {
    if (busy) { cancelled.current = true; return; }
    browseVersion.current++;
    setMode(null);
  };
  const select = async () => {
    if (!listing || busy || loading || (mode === "create" && (!name.trim() || nameError))) return;
    setBusy(true);
    setError("");
    try {
      const path = mode === "create" ? `${listing.path.replace(/\/$/, "")}/${name.trim()}` : listing.path;
      await request({ type: mode === "create" ? "create_project" : "add_project", path });
      setMode(null);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  };
  const importFiles = async (files: File[]) => {
    if (!files.length) return;
    let importId: string | undefined;
    setError("");
    setProgress("");
    const root = files[0].webkitRelativePath.split("/")[0];
    if (files.length > 1000 || files.reduce((size, file) => size + file.size, 0) > 64 * 1024 * 1024) {
      setError("文件夹最多包含 1000 个文件，总大小不能超过 64 MiB。"); return;
    }
    for (const file of files) {
      if (file.size > 1024 * 1024) { setError(`文件 ${file.webkitRelativePath} 超过单文件 1 MiB 限制，未开始导入。`); return; }
      const parts = file.webkitRelativePath.split("/");
      if (parts.length < 2 || parts[0] !== root || parts.some(part => !part || part === "." || part === ".." || /[\\\x00-\x1f]/.test(part))) {
        setError("文件夹包含不支持的文件路径，未开始导入。"); return;
      }
    }
    setBusy(true);
    cancelled.current = false;
    try {
      importId = (await request({ type: "begin_project_import", name: root }) as { importId: string }).importId;
      for (const [index, file] of files.entries()) {
        if (cancelled.current) throw new Error("已取消导入。");
        setProgress(`正在导入 ${index + 1} / ${files.length} · ${file.name}`);
        const content = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
          reader.onerror = () => reject(new Error(`无法读取 ${file.name}`));
          reader.readAsDataURL(file);
        });
        if (cancelled.current) throw new Error("已取消导入。");
        await request({ type: "import_project_file", importId, path: file.webkitRelativePath.slice(root.length + 1), content });
      }
      if (cancelled.current) throw new Error("已取消导入。");
      setProgress("正在完成导入…");
      await request({ type: "finish_project_import", importId });
      importId = undefined;
      setMode(null);
    } catch (cause) {
      let message = (cause as Error).message;
      if (importId) {
        try { await request({ type: "cancel_project_import", importId }); }
        catch { message += " 暂存文件清理失败，请重新连接后检查服务器。"; }
      }
      setError(message);
    } finally { setBusy(false); setProgress(""); }
  };

  const parts = listing?.path.split("/").filter(Boolean) ?? [];
  return <div className="project-picker" ref={menuRef} onKeyDown={event => { if (event.key === "Escape" && !mode) setOpen(false); }}>
    <button className="workspace-name" aria-label="选择项目" aria-expanded={open} onClick={() => setOpen(!open)}><Folder size={16} /><span>{project.split("/").filter(Boolean).at(-1) || "选择项目"}</span><ChevronDown size={14} /></button>
    {open && <div className="project-popover">
      <div className="project-search"><Search size={15} /><input autoFocus aria-label="搜索项目" placeholder="搜索项目或路径" value={query} onChange={event => setQuery(event.target.value)} /></div>
      <div className="project-recents">项目</div>
      <div className="project-results">{projects.filter(path => path.toLowerCase().includes(query.toLowerCase())).map(path => <button className={path === project ? "is-current" : ""} disabled={!connected} key={path} onClick={() => { onSwitch(path); setOpen(false); }}><Folder size={17} /><span><strong>{path.split("/").filter(Boolean).at(-1) || "/"}</strong><small>{path}</small></span>{path === project && <Check size={15} />}</button>)}{!projects.some(path => path.toLowerCase().includes(query.toLowerCase())) && <p className="project-empty">没有匹配的项目</p>}</div>
      <div className="project-actions"><button disabled={!connected} onClick={() => start("open")}><FolderOpen size={16} />打开文件夹<span>浏览服务器</span></button><button disabled={!connected} onClick={() => start("create")}><Plus size={16} />新建项目</button><button disabled={!connected} onClick={() => start("import")}><Upload size={16} />导入本地文件夹</button></div>
    </div>}
    <dialog className="project-dialog" ref={dialogRef} onCancel={event => { event.preventDefault(); close(); }}>
      <div className="project-dialog-head"><div><h2>{mode === "create" ? "新建项目" : mode === "import" ? "导入本地文件夹" : "打开文件夹"}</h2><p>{mode === "import" ? "上传为服务器上的独立副本，不会同步或修改本地原文件。" : "选择 LabPilot 执行环境所在服务器上的文件夹。"}</p></div><button aria-label="关闭项目窗口" disabled={busy} onClick={close}><X size={19} /></button></div>
      {mode === "import" ? <div className="project-import"><Upload size={32} /><h3>从这台设备选择文件夹</h3><p>最多 1000 个文件 · 总计 64 MiB · 单文件 1 MiB</p><p>所有文件都会上传，请先确认不含密钥或私密文件。浏览器不会保留空文件夹。</p><input hidden type="file" multiple ref={element => { fileRef.current = element; element?.setAttribute("webkitdirectory", ""); }} onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ""; void importFiles(files); }} /><button className="project-primary" disabled={busy || !connected} onClick={() => fileRef.current?.click()}><FolderOpen size={16} />选择本地文件夹</button>{progress && <p role="status"><LoaderCircle className="project-spinner" size={15} />{progress}</p>}</div> : <>
        <div className="directory-toolbar"><button aria-label="返回上级目录" disabled={busy || loading || !listing?.parent} onClick={() => void browse(listing?.parent ?? undefined)}><ArrowUp size={17} /></button><button aria-label="转到主目录" disabled={busy || loading} onClick={() => void browse()}><Home size={17} /></button><nav aria-label="目录路径"><button disabled={busy || loading} onClick={() => void browse("/")}>/</button>{parts.map((part, index) => <span key={index}><ChevronRight size={13} /><button disabled={busy || loading} onClick={() => void browse(`/${parts.slice(0, index + 1).join("/")}`)}>{part}</button></span>)}</nav></div>
        <div className="project-search directory-search"><Search size={15} /><input aria-label="筛选文件夹" placeholder="筛选此目录中的文件夹" value={filter} onChange={event => setFilter(event.target.value)} /></div>
        <div className="directory-list" aria-busy={loading}>{loading ? <p className="project-empty" role="status"><LoaderCircle className="project-spinner" size={17} />正在读取文件夹…</p> : listing?.entries.filter(entry => entry.name.toLowerCase().includes(filter.toLowerCase())).map(entry => <button disabled={busy} key={entry.path} onClick={() => void browse(entry.path)}><Folder size={19} /><span>{entry.name}</span><ChevronRight size={16} /></button>)}{!loading && listing && !listing.entries.some(entry => entry.name.toLowerCase().includes(filter.toLowerCase())) && <p className="project-empty">{filter ? "没有匹配的文件夹" : "此目录没有可见的子文件夹"}</p>}</div>
        <details className="directory-advanced"><summary>输入路径（高级）</summary><form onSubmit={event => { event.preventDefault(); void browse(advancedPath); }}><input aria-label="服务器绝对路径" value={advancedPath} onChange={event => setAdvancedPath(event.target.value)} placeholder="/absolute/path" /><button disabled={busy || loading || !advancedPath}>前往</button></form><small>可通过完整路径打开隐藏文件夹。</small></details>
        {mode === "create" && <label className="project-name-field">项目名称<input autoComplete="off" placeholder="my-project" value={name} disabled={busy} onChange={event => setName(event.target.value)} />{nameError && <small>{nameError}</small>}</label>}
        <div className="directory-selected"><span>{mode === "create" ? "父目录" : "已选目录"}</span><strong>{listing?.path ?? "请选择文件夹"}</strong></div>
      </>}
      {error && <p className="project-error" role="alert">{error}</p>}
      <div className="project-dialog-footer"><button className="project-secondary" disabled={busy && mode !== "import"} onClick={close}>{busy && mode === "import" ? "取消导入" : "取消"}</button>{mode !== "import" && <button className="project-primary" disabled={!connected || loading || busy || !listing || (mode === "create" && (!name.trim() || Boolean(nameError)))} onClick={() => void select()}>{busy ? "正在打开…" : mode === "create" ? "创建并打开" : "选择此文件夹"}</button>}</div>
    </dialog>
  </div>;
}
