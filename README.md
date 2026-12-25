# LINE 批量助手

在 LINE 官方账号的联系人页通过 Edge 书签打开。支持文字、图片、礼包码、批量加标签、名单筛选和 CSV 导出。

**在线实发无法撤回。** 只联系已授权的对象，遵守 LINE 平台规则与适用法规。首次测试请限定到一位已确认的测试对象。图片试发直接发往当前聊天室。不同位置的同名联系人可能无法区分。

## 使用

- 双击 [离线体验.html](离线体验.html) 先用模拟联系人试用。离线页面不连接 LINE。
- Windows 上安装 Node.js 18 或更高版本，双击 start-server.cmd，保持窗口开启。已运行 8765 服务的用户不必重复启动。
- 用 Edge 打开 [安装说明](docs/安裝說明.html) 并将绿色按钮拖到书签栏。已有 8765 书签可继续使用。等当前任务完成后刷新 LINE 联系人页，点击书签加载新面板。
- 点击「开始扫描」，核对范围、筛选原因及人数。文字和礼包码默认仅填入。勾选自动发送后，文字测试最多取前三位。完整流程见 [使用说明](docs/使用說明.md)。

## 升级与回滚

正式版继续使用原有浏览器设置及当前账号的 v2 礼包码账本。旧 v1 记录无法确认所属账号，需人工核对。独立 8766 体验版和正式版不共享账本，请勿交叉续跑。同一页面只运行一个版本。回滚前先停止任务、导出账本，恢复原脚本后刷新页面。旧版可能默认自动发送，请重新核对。

## 开发

面板位于 snippet/line-bulk-paste.js。服务只监听 127.0.0.1:8765，每次请求读取磁盘脚本。禁止提交客户名单、账号 ID、日志、截图、备份或导出结果。

~~~cmd
node --check snippet/line-bulk-paste.js
node tests/test-tag-parse.js
node tests/test-batch-safety.js
node build/audit-state-fields.js
node build/audit-buttons.js
node build/audit-dupes.js
node build/audit-handlers.js
node build/build-portable.js
~~~

原有 95 项测试及离线批次回归测试均应通过。交付包在 portable 目录。历史技术背景见 [HANDOFF.md](HANDOFF.md)。

[MIT 许可证](LICENSE)
