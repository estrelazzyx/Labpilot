import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { FileText, FileUp, Library, X } from "lucide-react";
import type { ClientCommand } from "./agent/types";
import { validateKnowledgeDocument, type KnowledgeLibrary, type KnowledgeSource } from "./agent/knowledge-wire";
import "./knowledge.css";

type KnowledgeFeedback = { section: "library" | "import" | "search"; text: string; error?: boolean };

interface DocumentInfo {
  id: string;
  name: string;
  bytes: number;
}

export function KnowledgeSources({ sources, revealToggle = false }: { sources: KnowledgeSource[]; revealToggle?: boolean }) {
  return <div className="knowledge-sources" aria-label="检索来源"><strong>检索来源</strong>{sources.map((source, index) => (
    <details key={index} onToggle={revealToggle ? event => {
      const item = event.currentTarget;
      if (item.open || item.contains(document.activeElement)) {
        item.scrollIntoView({ block: "nearest" });
      }
    } : undefined}>
      <summary>[{index + 1}] {source.name} · {source.from === source.to ? `第 ${source.from} 行` : `第 ${source.from}–${source.to} 行`}</summary>
      <pre>{source.excerpt}</pre>
      {source.version && <small>文档版本 {source.version}</small>}
    </details>
  ))}</div>;
}

export function KnowledgePanel({ active, connected, request }: {
  active: KnowledgeLibrary | null;
  connected: boolean;
  request: (command: ClientCommand) => Promise<unknown>;
}) {
  const [libraries, setLibraries] = useState<KnowledgeLibrary[]>([]);
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [sources, setSources] = useState<KnowledgeSource[] | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<KnowledgeFeedback>();
  const feedbackRef = useRef<HTMLParagraphElement>(null);
  const libraryId = active?.id;

  useLayoutEffect(() => {
    if (feedback) feedbackRef.current?.scrollIntoView({ block: "nearest" });
  }, [feedback]);

  const message = (section: KnowledgeFeedback["section"]) => feedback?.section === section &&
    <p ref={feedbackRef} className="knowledge-feedback" role={feedback.error ? "alert" : "status"}>{feedback.text}</p>;

  useEffect(() => {
    if (!connected) return;
    let current = true;
    void Promise.all([
      request({ type: "knowledge_list" }),
      libraryId ? request({ type: "knowledge_documents", libraryId }) : Promise.resolve([]),
    ]).then(([list, entries]) => {
      if (!current) return;
      setLibraries(list as KnowledgeLibrary[]);
      setDocuments(entries as DocumentInfo[]);
    }).catch(cause => {
      if (current) setFeedback({ section: "library", text: cause instanceof Error ? cause.message : String(cause), error: true });
    });
    return () => { current = false; };
  }, [connected, libraryId, request]);

  const perform = async (section: KnowledgeFeedback["section"], operation: () => Promise<void>) => {
    setBusy(true);
    setFeedback(undefined);
    try {
      await operation();
    } catch (cause) {
      setFeedback({ section, text: cause instanceof Error ? cause.message : String(cause), error: true });
    } finally {
      setBusy(false);
    }
  };

  const open = useCallback(async (id: string | null) => {
    await request({ type: "knowledge_open", libraryId: id });
    setFile(null);
    setConfirmed(false);
    setSources(null);
    setQuery("");
  }, [request]);

  const create = (event: FormEvent) => {
    event.preventDefault();
    void perform("library", async () => {
      const library = await request({ type: "knowledge_create", name }) as KnowledgeLibrary;
      await open(library.id);
      setName("");
    });
  };

  const importDocument = (event: FormEvent) => {
    event.preventDefault();
    if (!file || !libraryId || !confirmed) return;
    void perform("import", async () => {
      if (file.size > 256 * 1024) throw new Error("文档最大为 256 KiB。");
      const content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      validateKnowledgeDocument(file.name, content);
      const result = await request({ type: "knowledge_import", libraryId, name: file.name, content }) as { duplicate: boolean };
      setDocuments(await request({ type: "knowledge_documents", libraryId }) as DocumentInfo[]);
      setFile(null);
      setConfirmed(false);
      setSources(null);
      setFeedback({ section: "import", text: result.duplicate ? "此版本已在知识库内。" : "文档已导入，可检索或在聊天中提问。" });
    });
  };

  const search = (event: FormEvent) => {
    event.preventDefault();
    if (!libraryId) return;
    void perform("search", async () => {
      setSources(null);
      const hits = await request({ type: "knowledge_search", libraryId, query }) as KnowledgeSource[];
      setSources(hits);
      setFeedback({ section: "search", text: hits.length ? "找到 " + hits.length + " 个匹配片段" : "没有匹配资料。" });
    });
  };

  return <div className="knowledge-panel">
    <h3><Library size={18} aria-hidden="true" />项目知识库</h3>
    <label>打开知识库<select value={libraryId ?? ""} disabled={!connected || busy} onChange={event => {
      const id = event.currentTarget.value;
      void perform("library", () => open(id || null));
    }}><option value="">普通聊天</option>{libraries.map(library => <option key={library.id} value={library.id}>{library.name}</option>)}</select></label>
    <form className="knowledge-line" onSubmit={create}>
      <label>新建知识库<input placeholder="输入知识库名称" value={name} onChange={event => setName(event.currentTarget.value)} maxLength={80} /></label>
      <button className="primary" disabled={!connected || busy || !name.trim()}>创建并打开</button>
    </form>
    {message("library")}
    {active && <>
      <form className="knowledge-import" onSubmit={importDocument}>
        <label className="knowledge-file">
          <FileUp size={17} aria-hidden="true" />
          {file ? "重新选择文档" : "选择本地文档"}
          <input type="file" accept=".md,.markdown,.txt" disabled={!connected || busy} onChange={event => {
            const next = event.currentTarget.files?.[0];
            if (!next) return;
            setFile(next);
            setConfirmed(false);
            setFeedback(undefined);
            event.currentTarget.value = "";
          }} />
        </label>
        <small>Markdown 或 TXT，UTF-8 编码，最大 256 KiB</small>
        {file && <div className="knowledge-pending">
          <FileText size={16} aria-hidden="true" />
          <span>{file.name}</span>
          <button type="button" aria-label="取消选择文档" disabled={busy} onClick={() => {
            setFile(null);
            setConfirmed(false);
            setFeedback(undefined);
          }}><X size={15} aria-hidden="true" /></button>
        </div>}
        <label className="knowledge-consent"><input type="checkbox" checked={confirmed} disabled={!file || busy} onChange={event => setConfirmed(event.currentTarget.checked)} />文档不含敏感信息，且允许所选聊天模型接收检索片段</label>
        <button className="primary" disabled={!connected || busy || !file || !confirmed}>导入文档</button>
        {message("import")}
      </form>
      <h4>已导入文档 <small>{documents.length}</small></h4>
      {documents.length ? <ul>{documents.map(document => <li key={document.id}><FileText size={15} aria-hidden="true" /><span>{document.name}</span></li>)}</ul> : <small>暂无文档</small>}
      <form className="knowledge-line" onSubmit={search}>
        <label>检索文档<input placeholder="输入关键词" value={query} readOnly={busy} onChange={event => {
          setQuery(event.currentTarget.value);
          setSources(null);
          if (feedback?.section === "search") setFeedback(undefined);
        }} maxLength={2000} /></label>
        <button className="primary" disabled={!connected || busy || !query.trim()}>检索</button>
      </form>
      {message("search")}
      {sources && sources.length > 0 && <KnowledgeSources sources={sources} revealToggle />}
    </>}
  </div>;
}
