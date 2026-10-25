# NeoData 金融数据 Skill（本项目适配）

- 来源：用户提供的 `neodata-financial-search.zip`（WorkBuddy Skill 1.1.0），原包 SHA-256 `f5e162522a9b6b74b364a1599edd202b177243792d3fc0907f0985f16058424c`。
- `upstream/`：原包中的 `SKILL.md`、`reference.md`、`workbuddy.json`、`_icon.png` 和 `scripts/` 原样保存，仅作参考。未保留 macOS 元数据和带本机路径的 `_skillhub_meta.json`。
- 原包未附许可证文件，按用户提供的副本仅在本机使用；公开分发前需确认授权。

## 本项目怎样使用

由根目录的 `neodata_skill.py` 调用同一接口（`POST https://copilot.tencent.com/agenttool/v1/neodata`，字段 `query`、`channel=neodata`、`sub_channel=workbuddy`），**不执行** `upstream/scripts` 里的脚本：

- 不自动 `pip install`，不读写 `~/.workbuddy` 等其他软件的凭证缓存；
- 凭证由用户在「能力市场 → Skills → NeoData 金融数据」粘贴，只保存在 `.cache/neodata_credential.json`（Git 忽略），页面只显示末四位，12 小时后需重新填写；
- 开关默认开启，状态保存在 `.cache/agent_capabilities.json`；开启且凭证有效时，对话框会默认带上该 Skill，可对单条问题取消；
- 发送时服务端先查询 NeoData，把结果作为“待引用的数据”包在分隔符中交给默认助手，回答附带数据与文章来源；查询失败直接报错，不改用模型记忆作答。
