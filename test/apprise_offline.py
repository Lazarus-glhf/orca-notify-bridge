"""Optional offline integration check with apprise==2.4.0. All HTTP is mocked."""
import json
from pathlib import Path
import subprocess
from unittest.mock import patch

import apprise

ROOT = Path(__file__).resolve().parents[1]
script = """
import { renderCard } from './src/card.mjs';
for (const kind of ['success', 'failure', 'attention', 'cancelled', 'neutral']) {
  console.log(JSON.stringify(renderCard({workspace:'示例项目', kind, seconds:42,
    now: Date.UTC(2026,11,22,8,30)})));
}
"""
rows = subprocess.check_output(['node', '--input-type=module', '-e', script], cwd=ROOT, encoding='utf-8').splitlines()
assert len(rows) == 5
with patch('requests.sessions.Session.request', side_effect=AssertionError('network disabled')), patch('requests.post') as post:
    post.return_value.status_code = 200
    post.return_value.content = b'{"code":0,"msg":"success"}'
    post.return_value.json.return_value = {'code': 0}
    for row, color in zip(rows, ['green', 'red', 'orange', 'orange', 'blue']):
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
        assert card['elements'][0]['text'] == {'tag': 'lark_md', 'content': '观察 42 秒\n北京时间 12-22 16:30 · Notify'}
        print(color, data['title'])
        post.reset_mock()
