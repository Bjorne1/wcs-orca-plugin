# wcs-orca-plugin 项目规则

## 插件发布流程（每次发布新版本必须完整执行）

本仓库通过 GitHub topic `orca-plugin` 与自建 `orca-catalog.json` 分发 Orca 插件。`stablyai/orca-community-plugins` 为全自动爬虫生成目录（每 20–30 分钟定时抓取），**不要**向其手动提交 PR；社区市场依赖仓库的 `v<version>` Tag 与 GitHub Release 触发收录。

每次发布插件新版本时，必须按以下顺序完整执行：

1. **更新版本与变更日志**：修改对应插件的 `orca-plugin.json`（递增 `version`）与 `CHANGELOG.md`。
2. **验证并提交插件改动**：在插件目录下依次运行：
   - `orca plugin test`
   - `npx tsc --noEmit`
   - `orca plugin validate .`
   全部通过后提交插件目录改动到 `main`。
3. **更新并验证 Catalog**：在插件目录运行 `orca plugin release-entry . --json`，将生成的 `version`、`commit`、`contentHash` 写入根目录 `orca-catalog.json`，执行 `orca plugin validate orca-catalog.json` 通过后提交。
4. **推送并打 Tag + 发 Release（强制步骤）**：
   - `git push origin main`
   - `git tag -a v<version> -m "v<version>" && git push origin v<version>`
   - `gh release create v<version> --repo Bjorne1/wcs-orca-plugin --title "<Plugin Name> v<version>" --notes "<本版本更新日志>"`
   - 注意：`releases.lock.json` 按「首次收录」锁定 `<plugin-id>@<version>`，**严禁**覆盖或移动已发布过的版本 Tag，修复问题必须递增新版本号。
