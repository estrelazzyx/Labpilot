import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Settings2, X } from "lucide-react";
import { firstModelProvider, modelApis, validateFirstModel } from "./agent/first-model";
import type { FirstModelFields } from "./agent/first-model";
import type { ModelProviderDraft, ProviderApi } from "./agent/types";
import "./first-model-setup.css";

type SetupResult = { ready: boolean; saved?: boolean; message?: string };

export function FirstModelSetup({ trigger, connected, onClose, onAdvanced, onSave }: {
  trigger: HTMLButtonElement | null;
  connected: boolean;
  onClose: () => void;
  onAdvanced: (section: "models" | "accounts") => void;
  onSave: (provider: ModelProviderDraft) => Promise<SetupResult>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [fields, setFields] = useState<FirstModelFields>({ address: "", model: "", api: "openai-completions", apiKey: "" });
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [savedConfiguration, setSavedConfiguration] = useState(false);
  const submitting = useRef(false);
  const { errors } = validateFirstModel(fields);

  useLayoutEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    form.current?.querySelector("input")?.focus();
    return () => {
      modal?.close();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);

  const update = (key: keyof FirstModelFields, value: string) => {
    setFields(previous => ({ ...previous, [key]: value }));
    setResult("");
  };

  const submit = async () => {
    if (submitting.current || savedConfiguration || !connected) return;
    setChecked(true);
    const provider = firstModelProvider(fields, "custom-" + crypto.randomUUID());
    if (!provider) {
      const first = Object.keys(errors)[0];
      form.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
      return;
    }
    submitting.current = true;
    setBusy(true);
    setResult("");
    try {
      const saved = await onSave(provider);
      if (saved.ready) onClose();
      else {
        setSavedConfiguration(saved.saved === true);
        setResult(saved.message ?? "模型未就绪。请在模型设置核对配置。");
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return <dialog ref={dialog} className="first-model-setup" aria-labelledby="first-model-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header>
      <span className="first-model-symbol"><Settings2 size={21} aria-hidden="true" /></span>
      <div><h2 id="first-model-title">添加第一个模型</h2><p>填写服务商提供的信息，发送第一条消息时验证连接。</p></div>
      <button type="button" className="first-model-close" aria-label="关闭模型设置" disabled={busy} onClick={onClose}><X size={18} /></button>
    </header>
    <form ref={form} noValidate onSubmit={event => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={busy || savedConfiguration}>
        <label htmlFor="first-model-address">服务地址</label>
        <input id="first-model-address" name="address" type="url" value={fields.address} onChange={event => update("address", event.target.value)}
          placeholder="https://api.example.com/v1" autoComplete="off" maxLength={2048} required
          aria-invalid={checked && Boolean(errors.address)} aria-describedby={checked && errors.address ? "first-model-address-error" : "first-model-address-hint"} />
        {checked && errors.address ? <small id="first-model-address-error" className="first-model-field-error">{errors.address}</small> :
          <small id="first-model-address-hint">填基础地址，保留服务商要求的版本路径。</small>}

        <div className="first-model-pair">
          <div>
            <label htmlFor="first-model-id">模型 ID</label>
            <input id="first-model-id" name="model" value={fields.model} onChange={event => update("model", event.target.value)}
              placeholder="例如 org/model-name" autoComplete="off" maxLength={256} required
              aria-invalid={checked && Boolean(errors.model)} aria-describedby={checked && errors.model ? "first-model-id-error" : "first-model-id-hint"} />
          </div>
          <div>
            <label htmlFor="first-model-api">接口协议</label>
            <div className="first-model-protocol">
              <select id="first-model-api" value={fields.api} onChange={event => update("api", event.target.value as ProviderApi)}>
                {modelApis.map(api => <option key={api.value} value={api.value}>{api.label}</option>)}
              </select>
              <ChevronDown size={15} aria-hidden="true" />
            </div>
          </div>
        </div>
        {checked && errors.model ? <small id="first-model-id-error" className="first-model-field-error">{errors.model}</small> :
          <small id="first-model-id-hint">按服务商给出的 ID 填写。显示名称会自动生成。</small>}

        <label htmlFor="first-model-key">API Key</label>
        <input id="first-model-key" name="apiKey" type="password" value={fields.apiKey} onChange={event => update("apiKey", event.target.value)}
          placeholder="按服务商要求填写" autoComplete="off" maxLength={8192} aria-invalid={checked && Boolean(errors.apiKey)}
          aria-describedby={checked && errors.apiKey ? "first-model-key-error" : "first-model-key-hint"} />
        {checked && errors.apiKey ? <small id="first-model-key-error" className="first-model-field-error">{errors.apiKey}</small> :
          <small id="first-model-key-hint">使用服务商提供的凭据，密钥保存在此 Mac。需要账号登录的厂商请选择下方入口。</small>}
      </fieldset>
      {result && <p role="alert" className="first-model-result">{result}</p>}
      <footer>
        <div className="first-model-links">
          <button type="button" disabled={busy} onClick={() => onAdvanced("accounts")}>使用账号登录</button>
          <button type="button" disabled={busy} onClick={() => onAdvanced("models")}>完整模型设置</button>
        </div>
        <button className="first-model-submit" type="submit" disabled={busy || savedConfiguration || !connected}>{busy ? "正在保存…" : "保存并使用"}</button>
      </footer>
    </form>
  </dialog>;
}
