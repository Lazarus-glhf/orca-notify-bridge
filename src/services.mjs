// 常用服务的原生 HTTPS JSON 预设。预览、保存校验、测试和实际发送都经 renderPayload 使用这里的结果。
// 只发送标题和正文，不附带会触发提及的字段，超长时从末尾截断。

const ELLIPSIS = '…';

// Slack 要求转义这三个字符，转义后 <!channel>、<@U…> 等控制序列只是普通文字。
const escapeSlack = (text) => text.replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]);

/** 按码点截断，measure 须对各字符可累加。 */
function clip(text, max, measure) {
  if (measure(text) <= max) return text;
  let left = max - measure(ELLIPSIS);
  let output = '';
  for (const char of text) {
    left -= measure(char);
    if (left < 0) break;
    output += char;
  }
  return output.trimEnd() + ELLIPSIS;
}

/**
 * max 与 measure 对应各服务的长度单位。hosts 和 path 只接受官方地址，兼容服务或代理请用自定义 JSON。
 * urlError 是固定文字，不含用户输入。
 */
const SERVICES = Object.freeze({
  discord: {
    max: 2000, // 字符。按 UTF-16 计数不会少于服务端的计数
    measure: (text) => text.length,
    build: (content) => ({ content, allowed_mentions: { parse: [] } }),
    hosts: ['discord.com', 'ptb.discord.com', 'canary.discord.com', 'discordapp.com'],
    path: /^\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+$/,
    urlError: 'Discord 地址格式不符',
  },
  slack: {
    max: 4000, // 字符，按转义后计算
    measure: (text) => escapeSlack(text).length,
    build: (text) => ({ text: escapeSlack(text), mrkdwn: false, link_names: false }),
    hosts: ['hooks.slack.com', 'hooks.slack-gov.com'],
    path: /^\/services\/\w+\/\w+\/\w+$/,
    urlError: 'Slack 地址格式不符',
  },
  wecom: {
    max: 2048, // UTF-8 字节
    measure: (text) => Buffer.byteLength(text),
    build: (content) => ({ msgtype: 'text', text: { content } }),
    hosts: ['qyapi.weixin.qq.com'],
    path: /^\/cgi-bin\/webhook\/send$/,
    param: 'key',
    urlError: '企业微信地址格式不符',
  },
});

export const SERVICE_PRESETS = Object.freeze(Object.keys(SERVICES));
/** 预设名到固定地址错误，供错误白名单使用。 */
export const SERVICE_URL_ERRORS = Object.freeze(Object.fromEntries(
  SERVICE_PRESETS.map((name) => [name, SERVICES[name].urlError])));

const OFFICIAL_HOSTS = new Set(Object.values(SERVICES).flatMap(({ hosts }) => hosts));

/** 是否为上述服务的官方主机，与请求体格式、路径和端口无关，因此也能识别自定义 JSON。 */
export const isServiceHost = (address) => URL.canParse(address)
  && OFFICIAL_HOSTS.has(new URL(address).hostname.replace(/\.$/, ''));

/** 校验规范化后的地址是否属于所选服务，其他格式原样返回。 */
export function checkServiceUrl(preset, href) {
  if (!Object.hasOwn(SERVICES, preset)) return href;
  const { hosts, path, param, urlError } = SERVICES[preset];
  const url = new URL(href);
  if (!hosts.includes(url.host) || !path.test(url.pathname)
    || (param && !url.searchParams.get(param))) throw new Error(urlError);
  return href;
}

/** 由已校验的标题和正文生成请求体。 */
export function renderService(preset, title, body) {
  const { max, measure, build } = SERVICES[preset];
  // 样式检查已拦截 @all 等写法，这里再拆开 <@用户>、<#频道> 和 <!here>。
  const text = `${title}\n${body}`.replace(/<(?=[@#!])/g, '＜');
  return build(clip(text, max, measure));
}
