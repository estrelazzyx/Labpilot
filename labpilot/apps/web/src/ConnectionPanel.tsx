import { useState } from "react";

export function ConnectionPanel({ endpoint, connected, onConnect }: { endpoint: string; connected: boolean; onConnect: (endpoint: string, token: string) => void }) {
  const [address, setAddress] = useState(endpoint);
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  return <form className="connection-panel" onSubmit={event => {
    event.preventDefault();
    try {
      const url = new URL(address || `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`);
      if (!["ws:", "wss:"].includes(url.protocol) || url.username || url.password || url.hash) throw new Error("请输入 ws:// 或 wss:// 连接地址，不要在地址中填写令牌。");
      if (location.protocol === "https:" && url.protocol === "ws:") throw new Error("HTTPS 页面请连接 wss:// 服务，或在本机打开本地工作台，避免浏览器阻止不安全连接。");
      onConnect(url.href, token); setError("");
    } catch (cause) { setError((cause as Error).message); }
  }}>
    <h3>连接执行环境</h3><p>对话、文件和终端都在所连接的机器上运行。</p>
    <label>连接地址<input value={address} onChange={event => setAddress(event.target.value)} placeholder="ws://127.0.0.1:8788/ws" /></label>
    <label>访问令牌<input type="password" autoComplete="off" value={token} onChange={event => setToken(event.target.value)} placeholder="输入该连接的访问令牌" /></label>
    <button className="primary" type="submit">连接</button><span>{connected ? "已连接" : "未连接"}</span>
    {error && <p role="alert">{error}</p>}
    <details><summary>连接自己的电脑</summary><p>在你的电脑中启动本仓库的 bridge，网页连接该地址后，目录选择和终端就使用你的电脑。</p><pre>cd labpilot/apps/web{"\n"}LABPILOT_AUTH_TOKEN=你的令牌 npm run bridge</pre><p>跨站连接时，将网页来源加入 LABPILOT_ALLOWED_ORIGINS。远程 HTTPS 网站需要可信的 WSS 本地连接服务；也可以直接打开本机运行的工作台。此处不会自动安装程序或连接未授权的电脑。</p></details>
  </form>;
}
