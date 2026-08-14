# XTerminal 并发连接数本地修改工具

本目录用于在 Windows 上检查并修改本地 XTerminal 的并发连接数。工具会直接从目标安装目录读取 `app.asar`，不依赖当前电脑上的 `_xt_*` 临时分析文件，也不需要安装 `asar`、npm 包或其他第三方模块。

已验证版本：XTerminal `5.6.9`，并支持 SSH 加密资源长度发生变化的构建。其他版本只要仍使用兼容的 ASAR 结构、RSA/AES 资源加密方式和连接校验结构，工具就会自动识别；匹配不唯一、加密方案改变或校验结构改变时会停止。

“适应不同版本”不等于无条件兼容所有未来版本。工具不依赖固定文件哈希、固定资源偏移或固定密文长度，但厂商以后若重写连接管理逻辑，仍需按新结构更新识别规则。

## 环境要求

- Windows 10/11
- PowerShell 5.1 或更高版本
- Node.js 18 或更高版本
- 已安装 XTerminal

如果 XTerminal 安装在 `C:\Program Files` 等受保护目录，执行 `install.cmd` 和 `restore-latest.cmd` 时需要右键选择“以管理员身份运行”。`verify.cmd` 和 `prepare.cmd` 通常不需要管理员权限。

先确认 Node.js：

```powershell
node --version
```

## 换电脑后的操作

1. 将整个 `XTerminal-Connection-Limit-Toolkit` 目录复制到新电脑。
2. 用文本编辑器打开 `config.json`。
3. 把 `installDir` 改为新电脑上的 XTerminal 安装目录。
4. 把 `targetLimit` 改成目标值，例如 `11`。
5. 按顺序执行下面四个命令。

也可以携带同目录下的 `XTerminal-Connection-Limit-Toolkit.zip`，在新电脑解压后再操作。

### 1. 检查当前状态

```powershell
.\verify.cmd
```

它会显示 XTerminal 版本、SSH 功能包名称、当前并发上限和 `app.asar` SHA-256，不修改任何文件。

### 2. 生成上限为 11 的候选补丁

使用 `config.json` 中的值：

```powershell
.\prepare.cmd
```

也可以临时指定目标值，不修改配置文件：

```powershell
.\prepare.cmd 11
```

成功后生成：

```text
output\app.asar
output\manifest.json
```

这一步不会覆盖 XTerminal 安装目录。

### 3. 安装候选补丁

先保存工作，然后从托盘彻底退出 XTerminal，再运行：

```powershell
.\install.cmd
```

安装脚本还会主动结束目标安装目录下残留的 XTerminal 进程。原文件自动备份到：

```text
XTerminal\resources\app.asar.bak-日期时间-limit旧值
```

安装完成后会按照 `restartAfterInstall` 设置决定是否重新启动 XTerminal。

### 4. 验证

```powershell
.\verify.cmd
```

输出中的 `currentLimit` 应为 `11`。应用内再验证第 11 个连接可以打开，第 12 个连接会提示达到上限。

## 恢复原文件

恢复 `resources` 目录中时间最新的备份：

```powershell
.\restore-latest.cmd
```

恢复前，脚本还会把当前 `app.asar` 保存为 `app.asar.before-restore-*`。

指定某个备份恢复：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\restore.ps1 `
  -BackupPath "D:\app\XTerminal\resources\app.asar.bak-20260811-102823-limit10"
```

## 文件说明

| 文件 | 作用 |
| --- | --- |
| `config.json` | 安装目录、目标上限和重启选项 |
| `verify.cmd` | 检查已安装文件当前状态 |
| `prepare.cmd` | 生成候选 `app.asar`，不安装 |
| `install.cmd` | 校验候选文件、备份并安装 |
| `restore-latest.cmd` | 恢复最新备份 |
| `scripts/xterminal-limit.js` | 自包含 ASAR 读取、解密、修改、重新加密与验证逻辑 |
| `scripts/*.ps1` | Windows 操作封装 |
| `output/manifest.json` | 每次生成的版本、上限、来源哈希和候选哈希 |

## 工具执行的修改

工具定位 SSH 前端包中的 `checkConnectionLimit`，修改以下三项：

```text
connectionList 中受限连接数量的比较值
“免费版支持同时在线 N 个连接”提示
“免费版最多支持 N 个同时在线连接”提示
```

随后使用目标安装包自身的 RSA 公钥容器恢复 AES-256-CBC 密钥和 IV，重新加密 SSH 功能包。密钥来自当前目标 `app.asar`，不是每台电脑随机生成的用户密钥。

如果新密文长度发生变化，工具会完整重建 ASAR：更新目标文件大小、后续文件偏移、SHA-256 完整性信息及 ASAR 头部，然后再次解析并解密候选文件确认目标上限。它不再要求新旧密文长度一致。

## 安全检查

- 目标上限仅接受 `1-9999` 的整数。
- 核心校验必须且只能匹配一次。
- 密文长度变化时自动重建 ASAR 文件表、偏移和完整性哈希。
- 生成后会重新解密候选文件，确认读取到目标上限。
- 安装前校验来源文件哈希和候选文件哈希。
- 安装前自动备份原始 `app.asar`。
- XTerminal 升级后应重新执行 `prepare.cmd`，不要安装旧版本生成的候选文件。

## 常见错误

### `node` 不是内部或外部命令

安装 Node.js 18+，重新打开终端后运行 `node --version`。

### `Source hash mismatch`

已安装的 `app.asar` 与生成候选补丁时使用的文件不同，通常是 XTerminal 已升级或文件被替换。删除 `output` 中的旧候选文件并重新运行 `prepare.cmd`。

### `SSH feature asset was not found` 或 `limit check signature`

当前 XTerminal 版本的内部结构已变化。脚本会停止，不会生成或安装不确定的补丁。

### 旧版工具提示 `Encrypted asset size changed`

这是旧版工具采用原位替换导致的限制，并不表示另一台电脑使用了不同密钥。请使用本目录最新版重新运行 `prepare.cmd`。新版会重建 ASAR，允许密文增加或减少 AES 的 16 字节分组。
