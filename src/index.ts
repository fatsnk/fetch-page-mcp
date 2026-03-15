import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';

// ── 广告选择器预清理（Readability 之前） ──────────────────
const AD_SELECTORS = [
  'script', 'style', 'noscript', 'iframe',
  '[class*="ad-"]', '[class*="ads-"]', '[id*="ad-"]',
  '[class*="banner"]', '[class*="sponsor"]',
  '[class*="popup"]', '[class*="modal"]',
  'aside', '.sidebar', '#sidebar',
];

// ── Readability + 截断 ────────────────────────────────────
async function extractContent(url: string, maxChars = 20000): Promise<{
  title: string;
  content: string;
  byline: string | null;
  siteName: string | null;
  url: string;
  truncated: boolean;
}> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; ReadabilityBot/1.0)',
      'Accept': 'text/html,application/xhtml+xml',
    },
    redirect: 'follow',
  });

  if (!res.ok) throw new Error(`Fetch failed: ${res.status} ${res.statusText}`);

  let html = await res.text();

  // 1️⃣ 粗暴预处理：用正则去掉 <script> / <style> 减轻 linkedom 压力
  html = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '');

  // 2️⃣ linkedom 解析 DOM
  const { document } = parseHTML(html);

  // 3️⃣ 去除广告节点（Readability 前）
  for (const sel of AD_SELECTORS) {
    try {
      document.querySelectorAll(sel).forEach((el: Element) => el.remove());
    } catch { /* 忽略不支持的选择器 */ }
  }

  // 4️⃣ 设置 baseURI（部分站点 Readability 需要）
  const base = document.createElement('base');
  base.setAttribute('href', url);
  document.head?.appendChild(base);

  // 5️⃣ Readability 提取
  const reader = new Readability(document as unknown as Document);
  const article = reader.parse();

  if (!article) throw new Error('Readability failed to parse the page');

  // 6️⃣ 文本截断
  const raw = article.textContent?.trim() ?? '';
  const truncated = raw.length > maxChars;
  const content = truncated ? raw.slice(0, maxChars) + '\n\n[... 内容已截断]' : raw;

  return {
    title: article.title ?? '',
    content,
    byline: article.byline ?? null,
    siteName: article.siteName ?? null,
    url,
    truncated,
  };
}

// ── MCP Streamable HTTP Handler ───────────────────────────
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // CORS preflight 不需要认证
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        },
      });
    }

    // ── 认证检查 ──────────────────────────────────────────
    const key = url.searchParams.get('key');
    if (!key || key !== env.AUTH_KEY) {
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Unauthorized' },
      }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname !== '/mcp') {
      return new Response('Not Found', { status: 404 });
    }

    // GET /mcp → 返回 MCP 服务器 manifest（Streamable HTTP 握手）
    if (request.method === 'GET') {
      return Response.json({
        protocolVersion: '2024-11-05',
        serverInfo: { name: 'fetch-page-mcp', version: '1.0.0' },
        capabilities: { tools: {} },
      });
    }

    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    // POST /mcp → 处理 JSON-RPC
    let body: any;
    try {
      body = await request.json();
    } catch {
      return jsonRpcError(null, -32700, 'Parse error');
    }

    const { id, method, params } = body;

    // ── tools/list ────────────────────────────────────────
    if (method === 'tools/list') {
      return jsonRpcResult(id, {
        tools: [{
          name: 'fetch_page',
          description: '抓取网页并提取主体正文内容（去广告 + 截断）',
          inputSchema: {
            type: 'object',
            properties: {
              url: {
                type: 'string',
                description: '要抓取的网页 URL',
              },
              max_chars: {
                type: 'number',
                description: '最大字符数，默认 20000',
                default: 20000,
              },
            },
            required: ['url'],
          },
        }],
      });
    }

    // ── tools/call ────────────────────────────────────────
    if (method === 'tools/call') {
      const toolName = params?.name;
      const args = params?.arguments ?? {};

      if (toolName !== 'fetch_page') {
        return jsonRpcError(id, -32601, `Unknown tool: ${toolName}`);
      }

      if (!args.url || typeof args.url !== 'string') {
        return jsonRpcError(id, -32602, 'Missing required argument: url');
      }

      try {
        const result = await extractContent(args.url, args.max_chars ?? 20000);

        const text = [
          `# ${result.title}`,
          result.byline ? `作者：${result.byline}` : '',
          result.siteName ? `来源：${result.siteName}` : '',
          `链接：${result.url}`,
          result.truncated ? `⚠️ 内容已截断至 ${args.max_chars ?? 20000} 字符` : '',
          '',
          result.content,
        ].filter(Boolean).join('\n');

        return jsonRpcResult(id, {
          content: [{ type: 'text', text }],
        });

      } catch (err: any) {
        return jsonRpcResult(id, {
          content: [{ type: 'text', text: `错误：${err.message}` }],
          isError: true,
        });
      }
    }

    // initialize / ping 等基础握手
    if (method === 'initialize') {
      return jsonRpcResult(id, {
        protocolVersion: '2024-11-05',
        serverInfo: { name: 'fetch-page-mcp', version: '1.0.0' },
        capabilities: { tools: {} },
      });
    }

    return jsonRpcError(id, -32601, `Method not found: ${method}`);
  },
};

// 类型声明
interface Env {
  AUTH_KEY: string;
}

// ── 工具函数 ──────────────────────────────────────────────
function jsonRpcResult(id: any, result: any): Response {
  return Response.json(
    { jsonrpc: '2.0', id, result },
    { headers: { 'Access-Control-Allow-Origin': '*' } }
  );
}

function jsonRpcError(id: any, code: number, message: string): Response {
  return Response.json(
    { jsonrpc: '2.0', id, error: { code, message } },
    { headers: { 'Access-Control-Allow-Origin': '*' } }
  );
}