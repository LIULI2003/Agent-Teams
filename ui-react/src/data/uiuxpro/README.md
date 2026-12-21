# UIUXProMax 官方数据快照

这里的 CSV 与许可证来自：

- 网站：<https://www.uiuxpromax.com>
- 仓库：<https://github.com/nextlevelbuilder/ui-ux-pro-max-skill>
- 固定提交：`968fb3156775cd86f2b2be8652fa25971b9ecacd`
- 许可证：MIT，见同目录 `LICENSE`

`snapshot.json` 和 `manifest.json` 由 `scripts/build-uiuxpro-snapshot.mjs` 生成。
运行时不访问网络；来源、版本、许可证、拉取时间以及每个源文件的 SHA-256 都在清单中记录。

升级固定版本：

```powershell
$env:UIUXPRO_MAX_COMMIT="<40 位提交号>"
node scripts/refresh-uiuxpro-snapshot.mjs
node ui-react/verify-ui-design.mjs
```
