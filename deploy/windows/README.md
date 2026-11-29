# Windows 统一安装与维护

Windows x64 使用一个 EXE 安装 Orchestrator、Sunshine 和媒体网关。安装器源码为 [stream-kit.iss](stream-kit.iss)；构建及发布见[开发指南](../../docs/development.md)。当前安装包和本机维护版本见[基线](../../docs/release-status.md)。

## 安装前提与默认值

需要管理员权限，以及实际运行图形/音频程序的 Windows 用户会话。程序默认 `C:\Program Files\StreamKit`，数据默认 `C:\ProgramData\StreamKit`，程序和数据分开。首次安装拒绝覆盖不属于该产品的现有目录与服务。具备内置升级引擎的发行版会识别完整注册的既有部署，安装和升级使用同一个 EXE。已正式发布的版本及验收范围见[发布与部署基线](../../docs/release-status.md)。

新安装默认监听本机 HTTP：管理 9000、网关 8080，Sunshine 基础端口 47989、内部管理 47990。LAN 和 HTTPS 需按部署环境配置，不能把本机初始地址发给其他设备。

普通运行不安装 Node.js/npm、SDK 或编译器。必要 MSVC release CRT 以应用本地文件分发，摘要与 `WINDOWS-RUNTIME.json` 纳入组件清单；不会每次启动安装系统级运行库。

## 向导与静默部署

日常安装直接双击下载的 EXE，按 Windows 授权提示和向导完成。支持原位升级的发行版识别现有部署后会显示「升级」，并沿用应用、管理员和观看链接。

原位升级期间，Windows 临时目录保存解出的升级引擎和运行载荷，程序目录所在卷还需容纳一份受保护的暂存载荷。两个目录位于同一卷时需要合计空间。运行数据所在卷另需容纳数据库和配置的回退快照。程序目录和临时目录所在卷的实际可用空间以 Windows 报告为准。

批量部署可在已有管理员权限的部署工具中传入静默参数。向导和静默部署使用相同的初始化、驱动和服务配置流程。

```powershell
.\INSTALLER.exe /VERYSILENT /SUPPRESSMSGBOXES /SP- /NORESTART
```

Windows UAC 仍适用；静默模式不会绕过系统提权，也不会自动重启电脑或修改 PowerShell 执行策略。

| 参数 | 用途 |
| --- | --- |
| `/DIR="C:\Program Files\StreamKit"` | 不可变运行文件位置 |
| `/DATADIR="C:\ProgramData\StreamKit"` | 外部运行数据；父目录需存在 |
| `/ADMINFILE="C:\protected\administrator.json"` | 可选私有管理员凭据 JSON |
| `/CONTROLPORT=19000` | 自定义管理端口 |
| `/GATEWAYPORT=18080` | 自定义网关端口 |
| `/RENDERERPORT=48989` | Sunshine 原生基础端口，相关偏移一并派生 |
| `/SESSIONID=… /USERSID="…"` | 非交互 Session 0 部署需明确提供目标桌面会话及 SID |

经常导入大程序包时，首次安装可用 `/DATADIR="D:\StreamKitData"` 将运行数据放在容量充足的本地卷。安装器会在其下配置 `temp` 暂存目录和 `apps` 应用目录；两者在同一卷时，上传解压期间要同时容纳整个归档和解压结果。例如 26 GiB 归档解压后也是 26 GiB，应预留超过 52 GiB。已部署的服务器可在管理端分别设置两个目录，按[使用手册](../../docs/user-guide.md#上传程序包)核对运行值。

正常交互安装从当前桌面确定真实渲染用户，即使用另一管理员身份提权也不应绑定错误用户。会话 ID 只用于初始化识别，后续开机按用户 SID 查找活动会话，不沿用旧会话号。

`ADMINFILE` 包含 `name` 和 `password`；密码要求 12–1024 UTF-8 字节。文件权限仅授予安装管理员，凭据不放进命令行。未提供时静默生成独立密码并保存在管理员/System 可读的 `orchestrator.json`。安装器只报告位置，不打印内容；外部提供文件由部署方保管和清理。

## 自动启动关系

安装器本身完成：

1. 校验整包及原生配置，准备数据和必要音频设备。
2. 注册唯一 SCM 服务 `StreamKitOrchestrator`。首装和原位升级都会写入并核验开机自动启动，以 LocalSystem 运行，并配置故障恢复。从 `v0.1.5` 起，同时清除并核验历史注册中残留的延迟启动设置。
3. 启用 Sunshine、媒体网关的组件自动启动与恢复策略。
4. 正常启动时检查控制端构建身份、自动组件 running 和实际 PID；不能只凭 SCM Running 报就绪。

控制服务可在登录前启动，Sunshine 和网关通过已认证的用户会话工作进程启动，等待配置用户的活动桌面。从 `v0.1.5` 起，组件超过就绪时限后继续接受健康检查，响应恢复后管理端自动更新状态。系统自动登录不会被开启。不要额外注册 Sunshine 服务、任务计划或启动文件夹项。

| 结果 | 含义 |
| --- | --- |
| `0` | 本次初始化及配置的服务就绪检查完成 |
| `3010` | 驱动/端点准备要求人工重启；自动服务关系仍已建立，不代表当前可串流 |
| 其他非零 | 失败，核对安装日志及保留的数据；静默不能把失败吞成成功 |

服务重启检查与整机重启验收不同；自动配置也不保证未登录桌面时有图像采集。

### 安装后确认可以自动串流

1. 在约定的维护时间通过 Windows 开始菜单选择「重启」，随后登录安装时指定的 Windows 渲染用户。
2. 在浏览器打开原管理地址。首次安装使用 `http://127.0.0.1:9000`。登录管理端，在「组件管理」看到 Sunshine 和媒体网关均为「运行中」。
3. 如果已配置[局域网访问](../../docs/lan-address-configuration.md)，在另一台设备打开一个已启用的固定观看链接，确认目标程序能随串流启动并出现画面。

如果管理页可打开但组件提示等待指定用户登录，请先进入该用户的活动桌面。正确登录后组件仍未就绪时，在「组件管理」打开对应组件的日志，记录报错和开机时间供维护人员核对。

### 首装和整机重启验收

仅在专用、尚未安装 Stream Kit 的 Windows 11 x64 验收机执行。将安装包和同批发布的 `installer-manifest.json` 放在同一目录，用管理员 PowerShell 在源码目录运行以下命令。脚本校验安装包哈希并使用独立的目录和端口。Node.js 仅供验收脚本使用。

```powershell
node scripts/accept-windows-installer.cjs C:\Acceptance\installer-manifest.json C:\Acceptance\result --win11-stage
```

`result.json` 中的 `awaiting_reboot` 表示已记录安装返回值（`0` 或 `3010`）、安装身份和本次 Windows 启动时间。用 Windows 的“重启”重启验收机，登录原安装会话对应的渲染用户，再运行：

```powershell
node scripts/accept-windows-installer.cjs C:\Acceptance\installer-manifest.json C:\Acceptance\result --win11-resume
```

续验会在干预服务前核对新的系统启动时间、正在运行的服务与两项组件的 PID、可执行文件归属及会话。随后检验原生 PCM、故障恢复和卸载。查看 `result.json` 的 `phase`、`passed` 和 `post_reboot`。此流程不覆盖局域网换址或跨端串流验收。[Windows 系统启动时间字段](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-operatingsystem) · [Windows 进程信息字段](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-process)

仓库的 [Windows 11 重启验收工作流](../../.github/workflows/windows11-reboot-acceptance.yml)接受已公开的 tag 或已成功产出 Windows 安装器的构建任务号，二者选一。工作流校验微软评估镜像与原始安装器的 SHA-256，在断网的 x64 虚拟机中用 UEFI 安全启动和 TPM 完成首次安装。首次登录与重启后登录分别执行同一验收脚本的两个阶段。虚拟机使用一次性账户，发布安装器不启用 Windows 自动登录。验收附件包含安装器来源、启动条件、安装检查点及最终结果，待实测结果见[发布基线](../../docs/release-status.md#持续边界)。

## 开源虚拟音频

产品不下载、不分发、不安装 VB-CABLE，也不要求其商业授权。已有兼容端点仍可通过统一路由选择。

正式 Windows 包使用开源软件虚拟音频和固定的 usbip-win2 控制器/过滤驱动运行文件。驱动源码归档位于 `third_party/usbip-win2`，允许分发的 INF/SYS/CAT/许可证库存见 `orchestrator/internal/audiodevice/usbip-driver.json`。这是已签名的上游驱动，不声称本项目重新编译并取得内核签名。

打包使用官方 Windows SDK `signtool verify /kp` 检查目录签名，安装时核对嵌入清单；不启用 testsigning、不安装开发测试证书。使用公开允许共享的 Audio 类 `16c0:27e0` 与产品身份前缀，每次部署生成独立持久序列号；无需外部申请独占 USB 编号，不是 USB-IF 认证声明。

驱动安装在同一次已提权流程中进行，重用健康兼容控制器；冲突/半安装状态明确拒绝，失败只清理本次节点，保留可能共享的 DriverStore。专用音频设备在网关启动前准备默认输出策略，后续启动复用完成状态，不反复装驱动。首次未准备的枚举仍可能短暂影响系统默认设备，不能据空设备测试承诺所有客户已有默认设置绝无变化。

录音应用须在应用内选择专用 capture 端点。虚拟播放端点和录音端点均排除在 Windows 系统和通信默认设备之外，应用仍可按端点显式选用。Windows 录音隐私由指定用户的系统设置管理。安装驱动不会自动授予桌面应用录音权限或修改用户隐私策略。

## 维护命令与检查

在管理员 PowerShell 维护服务：

```powershell
Get-Service StreamKitOrchestrator
Restart-Service StreamKitOrchestrator
```

先在管理端停止应用，等待终态再重启。原生预检：

```powershell
& 'C:\Program Files\StreamKit\orchestrator\orchestrator.exe' check-config --config 'C:\ProgramData\StreamKit\orchestrator.json'
```

`check-config` 不签发证书、不打开监听、不启动应用；通过不代替服务身份、桌面和媒体检查。LAN IP/TLS 变更按[地址手册](../../docs/lan-address-configuration.md)执行，既有 CA、应用和固定观看密钥保留。

## 卸载与更新

卸载停止并移除匹配的服务和程序，保留配置、数据库和应用数据。卸载不等于删除用户数据，也不应移除外部本机应用。

使用内置升级引擎的版本时，双击新安装包，在 Windows 授权后点击「升级」。已有应用、账号、监听地址、部署证书、观看链接及卸载入口保留。安装器先校验旧部署和新文件，检测当前串流与上传，备份配置及必要状态后整体替换三个组件。升级过程重新设置并核对系统服务的自动启动与故障恢复。静默升级使用和首装相同的参数，升级时沿用已有目录及监听配置。用户无需打开终端或安装 Node.js。

公开 `v0.1.4` 安装包已从 `v0.1.3` 在独立 Win11 上通过图形向导升级，Windows 整机重启后自动恢复三个组件，并保留原观看链接。[图形升级与重启记录](../../docs/evidence/windows11-graphic-upgrade-0.1.4-20261130.json)

当替换后服务无法恢复，升级工具恢复旧组件与所需状态，并在安装日志区分已恢复和待重启。降级及驱动包更换需要该发行版明确支持。已有渲染应用或上传运行时，安装器在停服务前退出，避免打断正在进行的工作。

交付版本早于内置升级引擎，或现场需要诊断性维护时，可由运维使用仓库的 `scripts/maintain-windows-runtime.cjs`。载荷 `windows-product-payload-<完整源码提交>` 从对应 GitHub Actions 构建下载。凭正式 Release 的 `installer-manifest.json` 核对源码提交和 `payload_manifest_sha256`，再按下面的维护命令执行。

```powershell
$candidate = 'D:\Maintenance\windows-product-payload'
$program = 'C:\Program Files\StreamKit'
$data = 'C:\ProgramData\StreamKit'
$origin = 'https://127.0.0.1:9000/'
$release = Get-Content -Raw -LiteralPath 'D:\Maintenance\trusted-release\installer-manifest.json' | ConvertFrom-Json
node scripts/maintain-windows-runtime.cjs --platform $candidate --program-dir $program --data-dir $data --origin $origin --expected-commit $release.commit --expected-platform-sha256 $release.payload_manifest_sha256 --result 'D:\Maintenance\preflight.json'
node scripts/maintain-windows-runtime.cjs --platform $candidate --program-dir $program --data-dir $data --origin $origin --expected-commit $release.commit --expected-platform-sha256 $release.payload_manifest_sha256 --result 'D:\Maintenance\maintenance.json' --apply
```

按实际部署替换路径和端口，并使用尚不存在的结果文件。先运行不带 `--apply` 的预检，核对 `source_payload_verified`。预检使用已安装的校验器，验证发布摘要、全量文件和当前部署归属。执行 `--apply` 时需要空闲维护窗口，工具会把载荷复制到受保护的安装目录暂存区并重新校验，然后运行候选版本的配置检查。上述步骤通过后才停服务。启动失败时恢复旧组件和数据库。完成后用原观看密钥和独立 Example 核对局域网音视频及控制权。[当前发布与现场验收范围](../../docs/release-status.md)

同一台 Windows 主机只允许一个运行维护进程。另一个管理员会话在服务预检前退出，并把冲突写入自己的结果文件。若维护进程在替换期间中断，先核对它的结果文件及回退位置，再决定是否重试。[Windows 跨会话内核对象](https://learn.microsoft.com/en-us/windows/win32/termserv/kernel-object-namespaces)

若旧版音频策略恢复返回 `3010`，报告会同时记录 `rollback_files_restored` 与 `rollback_restart_required`。此时原服务仍配置为自动启动，运行就绪待确认。保留维护备份，在获准的窗口重启 Windows，登录渲染用户后先检查旧版本、三个组件和原录音端点，再重新发起升级。[Windows 3010 返回码](https://learn.microsoft.com/en-us/windows/win32/debug/system-error-codes--1700-3999-#ERROR_SUCCESS_REBOOT_REQUIRED)

## 构建与精确发布

构建使用干净来源、组件清单和统一包验证；必须排除 Example、音源、probe、Playwright、签名私钥和开发 CA。官方 CMake、Inno Setup 与签名工具由构建环境提供，不装进客户机。

```text
node scripts/build-windows-installer.mjs PLATFORM_BUNDLE NEW_OUTPUT OFFICIAL_ISCC_EXE --usb-audio-driver deploy/windows/usb-audio-driver --signtool OFFICIAL_SIGNTOOL_EXE --usb-audio-identity deploy/windows/usb-audio-identity.json
```

安装器专属修正可在明确审查下用 `--reuse-payload` 复用不可变原始载荷，清单区分 payload 与 installer_source_commit，不表示旧二进制包含新运行代码。CI 发布复用原始安装器并核对其安装验收 SHA，不为写发布说明重复编译。

安装器本身暂不使用商业发行者证书，本次不要求购买；这不取消附带内核驱动签名及依赖许可要求。
