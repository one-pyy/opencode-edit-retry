# opencode-edit-retry

OpenCode 的 `apply_patch` 或 `edit` 因上下文不匹配而失败时，模型可以在原工具里只修正错误部分，复用其余参数，一次调用完成重试。

## 安装

将仓库克隆到本地固定目录：

```sh
git clone https://github.com/one-pyy/opencode-edit-retry.git
```

在 OpenCode 配置的 `plugin` 数组中加入 `index.js` 的实际绝对路径，然后重启 OpenCode。例如：

```json
{
  "plugin": ["/absolute/path/to/opencode-edit-retry/index.js"]
}
```

如果还有从历史重建消息的插件，请把它排在本插件之前。需要检查展开后写入参数的备份插件应排在本插件之后。

## 使用

正常编辑沿用原参数。可重试的校验失败会给出 `retryId`。例如，补丁把原文中的 `timeout: 5000` 写成了 `timeout: 3000`，模型可以再次调用 `apply_patch`：

```json
{
  "retryId": "替换为错误提示中的编号",
  "edits": [{"old": "timeout: 3000", "new": "timeout: 5000"}]
}
```

`old` 在缓存字段中必须唯一匹配。修正按顺序执行，`new` 可为空。`apply_patch` 默认修正 `patchText`，`edit` 默认修正 `oldString`，也可用 `field` 指定 `newString` 或 `filePath`。只传编号会原样重试。重试与普通编辑参数互斥，实际写入仍由原生工具执行。

## 数据与验证

失败参数可能包含完整源码或敏感内容。插件按会话保存到 `~/.local/state/opencode/edit-retry/`，跨重启保留，按需手动清理。仅在不确定上次调用参数时才需要查看文件。诊断展示相似位置供核对，不自动选择修改目标。

在 OpenCode 1.19.6 上验证过 `apply_patch` 单次重试。两种工具的本地测试可用 `bun test retry.test.js` 运行。
