import { useLayoutEffect, useRef, useState, type ClipboardEvent } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { imageFormats } from "./agent/client";
import type { ImageContent } from "./agent/types";
import "./draft-images.css";

export const imageTypes = imageFormats.join(",");

async function readImage(file: File): Promise<ImageContent> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reader.onabort = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const preview = new Image();
  preview.src = url;
  await preview.decode();
  return { type: "image", mimeType: file.type, data: url.slice(url.indexOf(",") + 1) };
}

export function useDraftImages(scope: string, disabled: boolean, images: ImageContent[],
  append: (images: ImageContent[]) => void) {
  const [problem, report] = useState("");
  useLayoutEffect(() => report(""), [scope, images]);
  const [reading, setReading] = useState(false);
  const batch = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    setReading(false);
    return () => { batch.current = null; };
  }, [scope]);

  const add = async (files: File[]) => {
    if (!files.length || disabled || batch.current) return;
    if (files.some(file => !imageFormats.includes(file.type))) return report("请选择 PNG、JPEG、WebP 或 GIF 图片。");
    // Base64 expands 3 source bytes to 4. Skip batches that cannot fit in one 2 MiB message.
    const encoded = images.reduce((sum, image) => sum + image.data.length, 0)
      + files.reduce((sum, file) => sum + 4 * Math.ceil(file.size / 3), 0);
    if (encoded >= 2 * 1024 * 1024) return report("图片合计过大，请将原图总大小减至 1.5 MiB 以下。");
    const ticket = Symbol();
    batch.current = ticket;
    setReading(true);
    try {
      const result = await Promise.all(files.map(readImage));
      if (batch.current === ticket) append(result);
    } catch {
      if (batch.current === ticket) report("无法读取图片，请检查图片格式后重试。本次选择的图片未添加。");
    } finally {
      if (batch.current === ticket) {
        batch.current = null;
        setReading(false);
      }
    }
  };
  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled || event.clipboardData.getData("text/plain")) return;
    const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith("image/"));
    if (!files.length) return;
    event.preventDefault();
    if (batch.current) report("正在读取上一批图片，请稍后再粘贴。");
    else void add(files);
  };
  return { add, paste, reading, problem, dismiss: () => report(""), disabled: disabled || reading };
}

const source = (image: ImageContent) => "data:" + image.mimeType + ";base64," + image.data;

export function ChatImages({ images, disabled, remove }: {
  images: ImageContent[]; disabled?: boolean; remove?: (index: number) => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const previousCount = useRef(images.length);
  useLayoutEffect(() => {
    const row = strip.current;
    if (row && images.length > previousCount.current) row.scrollLeft = row.scrollWidth;
    previousCount.current = images.length;
  }, [images.length]);
  const label = remove ? "待发送图片" : "消息图片";
  const current = selected === null ? undefined : images[selected];
  const move = (step: number) => setSelected(index => ((index ?? 0) + step + images.length) % images.length);

  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    modal.showModal();
    return () => {
      modal.close();
      trigger.current?.focus({ preventScroll: true });
    };
  }, [!!current]);

  return <>
    <div className="draft-attachments" role="group" aria-label={label + "，共 " + images.length + " 张"}>
      <div className="draft-images" ref={strip}>
        {images.map((image, index) => <div className="draft-image" key={index}>
          <button type="button" className="draft-thumb" aria-label={"预览图片 " + (index + 1)}
            onClick={event => { trigger.current = event.currentTarget; setSelected(index); }}>
            <img alt="" loading={remove ? "eager" : "lazy"} src={source(image)} />
          </button>
          {remove && <button type="button" className="draft-remove" disabled={disabled} aria-label={"移除图片 " + (index + 1)}
            onClick={() => remove(index)}><X size={14} /></button>}
        </div>)}
      </div>
      {images.length >= 3 && <small aria-hidden="true">共 {images.length} 张</small>}
    </div>
    {current && <dialog className="draft-preview" ref={dialog} aria-label="图片预览"
      onCancel={event => { event.preventDefault(); setSelected(null); }}
      onClick={event => { if (event.target === event.currentTarget) setSelected(null); }}
      onKeyDown={event => {
        if (event.key === "ArrowLeft") move(-1);
        if (event.key === "ArrowRight") move(1);
      }}>
      <header>
        <span aria-live="polite">图片 {(selected ?? 0) + 1} / {images.length}</span>
        {images.length > 1 && <>
          <button type="button" aria-label="上一张" onClick={() => move(-1)}><ChevronLeft size={17} /></button>
          <button type="button" aria-label="下一张" onClick={() => move(1)}><ChevronRight size={17} /></button>
        </>}
        <button type="button" aria-label="关闭图片预览" onClick={() => setSelected(null)}><X size={17} /></button>
      </header>
      <img alt={label + " " + ((selected ?? 0) + 1)} src={source(current)} />
    </dialog>}
  </>;
}

type Draft = { input: string; images: ImageContent[] };

export function DraftAction({ input, images, disabled, update }: Draft & {
  disabled: boolean; update: (draft: Draft) => void;
}) {
  const [undo, setUndo] = useState<Draft>();
  const filled = !!input || images.length > 0;
  useLayoutEffect(() => { if (filled) setUndo(undefined); }, [filled]);

  if (filled) return <button className="clear-draft" type="button" disabled={disabled} onClick={() => {
    if (images.length) setUndo({ input, images });
    update({ input: "", images: [] });
  }}>清除草稿</button>;
  if (!undo) return null;
  return <button className="restore-draft" type="button" disabled={disabled} onClick={() => update(undo)}>撤销清除</button>;
}
