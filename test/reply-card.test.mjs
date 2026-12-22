import assert from 'node:assert/strict';
import test from 'node:test';
import { renderCard, variables } from '../src/card.mjs';
import { DEFAULT_CONTENT } from '../src/content.mjs';
import { DEFAULT_STYLE, STYLES } from '../src/style.mjs';
import { readReply } from '../src/reply-source.mjs';

const enabled = { ...DEFAULT_CONTENT, enabled: true };
const input = {
  workspace: 'Controller', session: 'Claude', agent: 'claude', code: '2E3B',
  seconds: 14, now: Date.UTC(2026, 11, 22, 12, 45), kind: 'success',
};
const answer = [
  '示例 OtherClass.cpp 有相同写法。',
  '适用模式：SweepTarget.h 适用于单机。',
  '所以我的结论是：这两个文件可以先不改，但还没有编译和实测。',
  '',
  '需要你确认：清扫目标会用于普通联机关卡吗？会的话，先改设计；不会的话，就按现状继续。',
].join('\n');

async function fromCLI(text, updatedAt = input.now) {
  const event = { workspaceId: 'w', paneKey: 'p', receivedAt: input.now, state: 'done' };
  const common = { orcaSessionId:'orca-123', agent:'claude', kind:'terminal', state:'done' };
  const agent = { ...common, worktreeId:'w', paneKey:'p', lastAssistantMessage:answer, updatedAt };
  const calls = [];
  const replyText = await readReply(event, new AbortController().signal, {
    platform:'win32', electron:true, execPath:'C:\\Orca\\Orca.exe', resourcesPath:'C:\\Orca\\resources',
    lstat: async () => ({isFile:()=>true}), env:{},
    execFile(_, args, options, callback) {
      calls.push(args[1]);
      const result = args[1] === 'list' ? {truncated:false, agents:[agent,
        {...agent,paneKey:'other',lastAssistantMessage:'其他会话'}]}
        : {...common, source:'transcript', limited:true, entries:[{kind:'message', role:'assistant', text}]};
      callback(null, JSON.stringify({ok:true,result}));
    },
  });
  return {calls, card:renderCard({...input,replyText}, undefined, DEFAULT_STYLE, enabled)};
}

test('CLI 到 Apprise 保留具体问题、分支和未验证限制，标题与 Agent 去重', async () => {
  const {calls,card} = await fromCLI(answer);
  assert.deepEqual(calls,['list','read']);
  assert.equal(card.title,'❓ 待你确认｜SweepTarget · 2E3B');
  assert.equal(card.type,'warning');
  assert.match(card.body,/^清扫目标会用于普通联机关卡吗？\n会的话.*不会的话.*\n这两个文件可以先不改，但还没有编译和实测。/);
  assert.match(card.body,/Controller · Claude\n北京时间 12-22 20:45 · Notify$/);
  assert.doesNotMatch(card.body,/其他会话|观察|orca-123/);
});

test('时间不同不读取，读取时正文变化也回退，不重复状态或 Agent', async () => {
  const old = await fromCLI(answer,input.now-1);
  assert.deepEqual(old.calls,['list']);
  const newer = await fromCLI('下一轮内容');
  assert.deepEqual(newer.card,old.card);
  assert.equal(old.card.title,'ℹ️ 本轮已结束｜Claude · 2E3B');
  assert.equal(old.card.body,'Controller\n北京时间 12-22 20:45 · Notify');
});

test('有历史标题时保留标题，各内置样式均遵守隐藏设置和字数限制', () => {
  for (const preset of Object.keys(STYLES)) {
    const v = variables({...input, session:'清扫目标审查', replyText:answer}, {...DEFAULT_STYLE,preset},
      {...enabled,showWorkspace:false,showAgent:false,showCode:false,showTime:false,maxChars:50});
    assert.match(v.title+v.body,/清扫目标审查/);
    assert.doesNotMatch(v.title+v.body,/Controller|Claude|2E3B|北京时间|观察| ·  · /);
    assert.match(v.body,/普通联机关卡.*[\s\S]*还没有编译和实测/);
    assert.doesNotMatch(v.body,/按现状继续/);
  }
});

test('自定义样式与请求体均支持六个字段，保留事件分类和原执行状态', () => {
  const names = ['reply','summary','question','conclusion','topic','replyStatus'];
  const template = JSON.stringify(Object.fromEntries([...names,'event','status','title','body'].map(k=>[k,`{{${k}}}`])));
  const style = {...DEFAULT_STYLE,preset:'custom',title:'{{status}} {{replyStatus}}',body:names.map(k=>`{{${k}}}`).join('\n')};
  const render = (replyText, content=enabled, showTitle=true) => renderCard({...input,replyText},
    {preset:'custom',template},{...style,showTitle},content);
  const result = render(answer);
  assert.equal(result.title,'正常结束 待你确认');
  assert.equal(result.event,'completed');
  for (const key of names) assert.ok(result[key] && result.body.includes(result[key]));
  assert.equal(render(answer,enabled,false).topic,'');
  for (const ignored of [render(answer,DEFAULT_CONTENT),render(answer,{...enabled,showSummary:false}),
    render(answer+'\nBearer abcdefghijklmnop'),render(answer+'\n密码：模拟值')]) {
    for (const key of names) assert.equal(ignored[key],'');
  }
});

test('飞书卡片颜色区分回复、完成和待确认，失败优先，摘录不重复', () => {
  for (const [kind,replyText,status,color] of [['success',answer,'待你确认','orange'],
    ['success','任务已完成。','已完成','green'],['success','检查结束。','已回复','blue'],
    ['failure',answer,'执行失败','red'],['attention',answer,'需要处理','orange']]) {
    const {card} = renderCard({...input,kind,replyText},{preset:'feishu'},DEFAULT_STYLE,{...enabled,mode:'excerpt'});
    assert.ok(card.header.title.content.includes(status));
    assert.equal(card.header.template,color);
    assert.equal(card.elements[0].text.content.split('普通联机关卡').length,status==='待你确认'?2:1);
  }
});
