// 保存服务失败时交给面板的固定代码。只认下列完整文字，其他错误一律为 unknown，
// 因此地址、凭据、响应和底层异常都不会经此传出。代码对应的说明在 panel.js 的 CONFIG_ERRORS。
import { SERVICE_URL_ERRORS } from './services.mjs';

const CODES = new Map([
  ['通知格式无效', 'preset'],
  ['未知预设', 'preset'],

  ['请填写服务地址', 'url-missing'],
  ['服务地址无效，请填写规范的完整 HTTPS 地址', 'url-invalid'],
  ...Object.entries(SERVICE_URL_ERRORS).map(([name, message]) => [message, `url-${name}`]),

  ['请求头格式无效，请填写值均为字符串的 JSON 对象', 'headers-format'],
  ['请求头过长', 'headers-size'],
  ['请求头名称无效', 'headers-name'],
  ['请求头包含禁止设置的名称', 'headers-forbidden'],
  ['请求头的值无效', 'headers-value'],
  ['请求头名称重复', 'headers-duplicate'],

  ['路由标签限 100 字，仅支持文字、数字、空格、逗号、点、短横线和下划线', 'tag'],

  ['模板格式无效', 'template-json'],
  ['模板必须是文本', 'template-json'],
  ['模板不是有效 JSON', 'template-json'],
  ['模板必须是 JSON 对象', 'template-object'],
  ['模板过长', 'template-size'],
  ['模板嵌套过深', 'template-depth'],
  ['模板包含禁用键名', 'template-forbidden'],
  ['数值超出范围', 'template-number'],
  ['变量格式错误', 'template-syntax'],
  ['未知变量', 'template-unknown'],
  ['变量位置错误', 'template-place'],
  ['键名不能使用变量', 'template-key'],
  ['结果过长', 'template-result'],

  ['设置已在别处更改，请刷新后重试', 'stale'],
  ['请刷新设置后重试', 'busy'],
  ['保存设置失败', 'storage'],
  ['插件已停止', 'stopped'],
]);

export const CONFIG_ERROR_CODES = Object.freeze([...new Set(CODES.values())]);

export function configErrorCode(error) {
  return CODES.get(error?.message) ?? 'unknown';
}
