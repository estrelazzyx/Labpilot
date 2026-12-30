import { randomUUID } from "node:crypto";

export function loadDialogue(store, chatId, turn, ownerPrefix, running) {
  const state = store.dialogue(chatId, turn);
  if (!state) return;
  const { owner, pid, ...view } = state;
  if (!owner || running) return view;
  let live = true;
  try { process.kill(pid, 0); }
  catch (error) { if (error.code === "ESRCH") live = false; }
  if (live && !owner.startsWith(ownerPrefix)) return view;
  const partial = view.draft?.text.trim() ? { ...view.draft, kind: "partial", streamStatus: "interrupted" } : undefined;
  const next = { ...view, draft: undefined, status: "interrupted", version: view.version + 1, updated: Date.now() };
  const result = store.updateDialogue(chatId, next, owner, partial, true);
  return result.updated ? next : loadDialogue(store, chatId, turn, ownerPrefix, running);
}

export function openDialogue(store, chatId, turn, owner, expected, metadata, signal, reportEligible = false, receipt) {
  const run = { turn, status: "running", expected, completed: 0, version: 0, ...(reportEligible ? { reportEligible: true } : {}) };
  const user = store.createDialogue(chatId, run, owner, metadata, receipt);
  let pending;
  let timer;
  let failure = false;
  const write = (final, release = false, onSave) => {
    run.version++;
    const outcome = store.updateDialogue(chatId, run, owner, final, release, onSave);
    if (!outcome.updated) throw new Error("此轮对话已结束。");
    return outcome.saved;
  };
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (pending !== undefined && run.draft && pending !== run.draft.text) {
      run.draft.text = pending;
      write();
    }
  };
  function retain(status) {
    clearTimeout(timer);
    const draft = run.draft;
    const text = pending ?? draft?.text;
    pending = undefined;
    timer = undefined;
    delete run.draft;
    return text?.trim() ? { ...draft, text, kind: "partial", streamStatus: status } : undefined;
  }
  return {
    user,
    begin(message, sanitize) {
      signal.throwIfAborted();
      run.role = message.name;
      run.draft = { id: randomUUID(), turn, ...message, kind: "stream", text: "" };
      pending = undefined;
      let raw = "";
      write();
      return delta => {
        signal.throwIfAborted();
        if (!delta || raw.length >= 12000) return;
        raw = (raw + delta).slice(0, 12000);
        pending = sanitize(raw);
        if (!run.draft.text && pending) flush();
        else if (!timer) {
          timer = setTimeout(() => {
            try { flush(); }
            catch (error) { failure = true; }
          }, 120);
          timer.unref();
        }
      };
    },
    complete(message, onSave) {
      signal.throwIfAborted();
      clearTimeout(timer);
      timer = undefined;
      pending = undefined;
      const id = run.draft?.id;
      delete run.draft;
      run.completed++;
      return write({ ...message, ...(id ? { id } : {}) }, false, onSave);
    },
    failRole() {
      signal.throwIfAborted();
      failure = true;
      write(retain("failed"));
    },
    end(failed) {
      const status = signal.aborted ? "cancelled" : (failed || failure) ? "failed" : "completed";
      const partial = retain(status === "completed" ? "failed" : status);
      run.status = status;
      write(partial, true);
    },
  };
}
