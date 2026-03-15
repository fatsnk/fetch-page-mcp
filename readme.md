## 介绍
Streamabe http协议MCP服务，可部署在cloudflare worker。
提供一个简单的fetch page工具，用于获取网页内容。

## 部署步骤
```
npm install
# 登录，确保你的网络畅通。会打开cloudflare的网页进行授权。如果没有自动打开浏览器，请复制控制台中的url到浏览器打开
npx wrangler login
# 设置认证，会显示“Enter a secret value: █”，输入你的 key 值，防止别人白嫖，回车确认
npx wrangler secret put AUTH_KEY
# 完事之后执行部署命令，成功后会显示你的worker地址
npx wrangler deploy
```
添加mcp时，使用以下MCP端点：
```
https://fetch-page-mcp.<your-account>.workers.dev/mcp?key=你的密钥
```

### 参数说明

{
  "type": "object",
  "properties": {
    "url": {
      "type": "string",
      "description": "要抓取的网页 URL"
    },
    "max_chars": {
      "type": "number",
      "description": "最大字符数，默认 20000",
      "default": 20000
    }
  },
  "required": [
    "url"
  ]
}

## 实现方式
```
Client
  │  MCP Streamable HTTP (POST /mcp)
  ▼
Cloudflare Worker
  ├─ 1. fetch(url) 获取原始 HTML
  ├─ 2. HTMLRewriter 预处理（去广告选择器）
  ├─ 3. linkedom.parseHTML() → document
  ├─ 4. new Readability(document).parse() → 正文提取
  └─ 5. textContent.slice(0, 20000) → 截断返回
  ```