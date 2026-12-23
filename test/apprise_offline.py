"""Optional offline integration check with apprise==2.4.0. All HTTP is mocked."""
import json
from pathlib import Path
import subprocess
from unittest.mock import patch

import apprise

ROOT = Path(__file__).resolve().parents[1]
script = """
import { renderCard } from './src/card.mjs';
import { DEFAULT_CONTENT } from './src/content.mjs';
import { DEFAULT_STYLE } from './src/style.mjs';
for (const source of [{}, {device:'家里'}, {device:'公司',devicePosition:'footer'}])
for (const replyText of ['', '需要你确认：是否继续？', '任务已完成。', '已查看记录。'])
for (const preset of ['session','status','compact','detail','custom']) {
  const style = { ...DEFAULT_STYLE, ...source, preset, title: '{{workspace}} · {{session}}｜{{status}}',
    body: '{{question}} {{agent}}  #{{code}}\\n{{detail}} · {{time}}' };
  for (const kind of ['success','failure','attention','cancelled','neutral']) {
    console.log(JSON.stringify(renderCard({workspace:'Demo', replyText, kind, seconds:55,
      session:'订单导出', code:'7A3F', agent:'claude', now: Date.UTC(2026,11,22,11,48)},
      {preset:'apprise'}, style, {...DEFAULT_CONTENT,enabled:true})));
  }
}
"""
rows = subprocess.check_output(['node', '--input-type=module', '-e', script], cwd=ROOT, encoding='utf-8').splitlines()
assert len(rows) == 300
with patch('requests.sessions.Session.request', side_effect=AssertionError('network disabled')), patch('requests.post') as post:
    post.return_value.status_code = 200
    post.return_value.content = b'{"code":0,"msg":"success"}'
    post.return_value.json.return_value = {'code': 0}
    for index, row in enumerate(rows):
        variant, i = divmod(index, 100)
        success = ['blue', 'orange', 'green', 'blue'][i // 25]
        if 20 <= i < 25:
            success = 'green'
        color = [success, 'red', 'orange', 'orange', 'blue'][i % 5]
        data = json.loads(row)
        app = apprise.Apprise()
        assert app.add('feishu://offline-placeholder', tag='mobile')
        assert app.notify(title=data['title'], body=data['body'], body_format=data['format'],
                          notify_type=data['type'], tag=data['tag'])
        post.assert_called_once()
        payload = json.loads(post.call_args.kwargs['data'])
        assert payload['msg_type'] == 'interactive'
        card = payload['card']
        assert card['header']['title']['content'] == data['title']
        assert card['header']['template'] == color
        assert card['elements'][0]['text'] == {'tag': 'lark_md', 'content': data['body']}
        assert '订单导出' in data['title'] + data['body']
        assert '7A3F' in data['title'] + data['body']
        if variant == 2:
            assert data['body'].endswith('12-22 19:48 【公司】 · Notify')
            assert '公司' not in data['title']
        else:
            assert data['body'].endswith('12-22 19:48 · Notify')
            assert data['title'].startswith('【家里】') == (variant == 1)
        if 25 <= i < 50 and i % 5 == 0:
            assert '是否继续' in data['body']
        print(color, data['title'])
        post.reset_mock()
