# 发布与部署基线

核对日期 2026-12-06。版本以实际运行进程、GitHub Release 和构建清单各自的源码标识为准。部署方法见 [Windows 安装](../deploy/windows/README.md)、[Ubuntu 安装](../deploy/linux/README.md)和[局域网地址与证书](lan-address-configuration.md)。

## 当前版本

主线源码已纳入 Ubuntu 分支的控制者远端停止与普通心跳内存续期。Windows 上的隔离 SQLite 复核中，旧主线心跳等待存储连接 16.012 秒后返回成功，随后普通控制者恢复为观众；修订后的数据库实际持有写锁 17.202 秒，期间四次普通心跳均成功，同一连接保留控制代次和麦克风发送状态。涉及权限的写操作仍须串行提交。Ubuntu 现场的 17.195 秒 WAL 同步及底层存储异常见[该分支的实测记录](https://github.com/bei612/stream-kit/blob/a613509d120d2e3f3da60cf7cb7497498a57f40f/docs/release-status.md#L298)。现场安装版本以表中记录为准。

| 对象 | 版本 | 核验结果 |
| --- | --- | --- |
| 公开正式版 | [v0.1.13](https://github.com/bei612/stream-kit/releases/tag/v0.1.13)，`b9251ee2` | 已核对 14 个公开附件的摘要，并匿名下载 Windows、Ubuntu 安装器和 Android APK（`1000052`）逐一验证。[下载核验](evidence/release-0.1.13-20261202.json) · [发布验收](evidence/windows11-android-release-0.1.13.json) |
| 上一正式版 | [v0.1.9](https://github.com/bei612/stream-kit/releases/tag/v0.1.9)，`a830e5da` | [公开下载核验](evidence/release-0.1.9-20261130.json) |
| 最新公开候选版 | [v0.1.18-rc.1](https://github.com/bei612/stream-kit/releases/tag/v0.1.18-rc.1)，`99a8a6c7` | 14 个公开附件的摘要均已核对，并已匿名下载 Windows、Ubuntu 安装器和 Android APK。[下载核验](evidence/release-0.1.18-rc.1-20261206.json)。两条 Windows 11 重启路径实录均无录音缓冲中断。升级路径零丢包，首装路径丢弃 1 个输出包，未达到正式版要求。签名 Android 客户端与同版本 Windows 的实际串流验证了应用音频端点继承、目标录音和撤权静音；模拟器独立麦克风对照测得静音。[候选版验收](evidence/exhibition-candidate-0.1.18-rc.1.json) |
| 0.1.17 公开候选版 | [v0.1.17-rc.1](https://github.com/bei612/stream-kit/releases/tag/v0.1.17-rc.1)，`8ff9c926` | 14 个公开附件校验通过，已匿名下载 Windows、Ubuntu 安装器和 Android APK。两个独立 Windows 11 环境在重启后的原生录音检查均报告缓冲中断，稳定发布门槛未通过。[候选版验收](evidence/exhibition-candidate-0.1.17-rc.1.json) · [下载核验](evidence/release-0.1.17-rc.1-20261206.json) |
| 0.1.14 公开候选版 | [v0.1.14-rc.1](https://github.com/bei612/stream-kit/releases/tag/v0.1.14-rc.1)，`ce1c7c5b` | 已核对 14 个发布附件的摘要，匿名下载 Windows、Ubuntu 安装器和 Android APK 后逐一比对通过。[候选版验收](evidence/exhibition-candidate-0.1.14-rc.1.json) |
| 本机 Windows | `0.1.18`，`99a8a6c7` | 统一安装器已原位升级，三个应用和永久观看链接核对通过。管理服务为开机自动启动，编码器和媒体网关在运行。Example 与当前 UE 应用已保存同一组实测录音端点。[安装与设备实录](evidence/windows11-android-field-0.1.18-20261206.json) |
| 本机 Android 平板 | `0.1.18`，`1000057`，`99a8a6c7` | 已在 ERAZER M10 4G 上覆盖安装并回读 APK。在固定主机名上启动 Example，新会话自动取得控制权、开麦、静音并继承应用录音端点。Windows 原生录音收到平板麦克风采集的中文测试语音。平板取消停止后串流继续，确认后远端应用与订阅结束，已恢复原书签。[现场联测](evidence/windows11-android-field-0.1.18-20261206.json) |

`0.1.14` 候选已在签名 Android 客户端与真实渲染运行时验证展厅平板一次绑定。冷启动后打开已保存书签，服务端确认新连接独占控制并发送麦克风，客户端播放静音，第二个 Web 客户端保持观看。此项使用官方模拟器和隔离部署；现场 Windows 和实体平板的当前结果见上表。[展厅平板验收](evidence/exhibition-tablet-0.1.14-20261205.json)

实体 Pad 在 0.1.15 上启动发现组件时曾卡在平板自身地址的反向 DNS 查询。0.1.16 在同一台 Pad 上通过原固定主机名连接 0.1.15 工作站，取得独占控制，自动开麦、播放静音和控制者远端停止均已实测。工作站按会话选定原生虚拟端点后，Windows Example 录音组件收到平板物理麦克风采集的已知中文测试语音，断开后的对照低于噪声门限。后续主线已移植按应用保存录音端点的能力。[固定入口和目标实录](evidence/android-lan-and-target-audio-0.1.16-20261206.json)

正式 tag 锁定产物的源代码。后续文档或验收工具提交可更新 `main`，安装器与 APK 的源码标识、签名和 SHA-256 取自对应发布清单。

0.1.17 的隔离 Windows 运行时和同源签名 Android APK 已通过固定书签入场、原生录音与 Web 观看端语音联测。Android 控制者获准时，观看端测试音为 −21.3 dB；撤权后降至 −126.7 dB。同版本管理页经 Playwright CLI 验证两个观看端实际解码、授予及转移控制权、撤权、结束串流和保存启动参数。记录附桌面和手机宽度的应用详情截图。[交互与语音验收](evidence/packaged-client-interaction-0.1.17-20261206.json)

主线随后修订了共享 WASAPI 录音缓冲。实体工作站的默认缓冲为 1,056 帧。定向暂停录音线程 81 ms 时丢失了 3,264 帧；使用 5,760 帧缓冲重复同一操作，未观察到丢帧。修订后的原生检查实录 144,000 帧，输出丢包与缓冲中断计数均为零。此项复现了录音端的调度延迟，不足以归因首装虚拟机的输出队列丢包。[原生端点对照及适用范围](evidence/windows-wasapi-capture-scheduling-20261206.json)

## 本机 Windows

| 项目 | 当前部署 |
| --- | --- |
| 管理入口 | 本机 `https://127.0.0.1:9000/login`；现场固定主机名 `https://volcengine.local:9000/login` |
| 服务 | `StreamKitOrchestrator` 由 Windows 开机自动启动。指定渲染用户登录后，主控启动 Sunshine 和媒体网关 |
| 程序 / 数据 | `C:\Program Files\StreamKit` / `C:\ProgramData\StreamKit` |
| 媒体入口 | 媒体网关 HTTPS 8080，内部 Sunshine 48989 和 48990 |

11 月 27 日，现场 Windows 从旧 WLAN 地址切至当前地址，原 CA 下的两路 HTTPS 及同机 Example 恢复。同一轮的浏览器 UDP 使用虚拟网卡，实体平板当时无法直连。平板现已重新加入主机所在的 Wi-Fi，并验证固定主机名和两路 HTTPS。现场新版 Windows 实际换址后的跨设备媒体恢复仍待验收。[历史现场换址](evidence/windows11-reboot-and-lan-53c7385a-20261127.json) · [当前平板直连](evidence/windows11-tablet-current-lan-0.1.6-20261130.json)

旧版现场已用实体平板、真实浏览器和同一 Example 验证共享媒体、控制权交接、目标操作与麦克风。固定主机名在此前的签名 APK 上也实际启动过串流。上述记录保留各自版本。[旧版音视频和控制](evidence/windows11-android-joint-53c7385a.json) · [固定链接真机串流](evidence/windows11-tablet-fixed-origin-8bb57538-20261129.json)

## 修复与验收

| 范围 | 可核验结果 |
| --- | --- |
| 正式 `v0.1.9` Windows 11 | 独立 Win11 静默首装、图形化原位升级、故障回滚、整机重启自启和双端切换子网通过。原观看链接在新网段恢复实际画面和声音。[首装与双端换址](evidence/windows11-startup-and-lan-a830e5da-20261130.json) · [图形化升级](evidence/windows11-upgrade-a830e5da-20261130.json) |
| 正式 `v0.1.9` 跨端媒体与管理 | Windows、Web 与签名 Android 完成双向音频和撤权联验。Android 完成原书签、覆盖升级、权限和断网验收。Ubuntu 自启、Web 麦克风、跨网段恢复和实际 Playwright CLI 管理操作通过。[双向音频](evidence/windows-android-packaged-audio-a830e5da-20261130.json) · [Android 联验](evidence/android-integration-candidate-0.1.9-a830e5da-20261130.json) · [Ubuntu 验收](evidence/ubuntu-candidate-0.1.9-a830e5da-20261130.json) · [管理界面](evidence/management-live-cli-0.1.9-a830e5da-20261130.json) |
| 正式 `v0.1.8` Windows | 隔离 Win11 全新安装、图形化升级、端口冲突回滚、整机重启、服务故障恢复和卸载保留数据已通过。全新安装重启后主控约 8.4 秒启动，Sunshine 和媒体网关约 16–17 秒启动。换址后浏览器原观看页恢复实际音视频。首装首次录音中断在新虚拟机及实体端点对照中均未重现。[全新安装与换址](evidence/windows11-startup-and-lan-66915e4b-20261130.json) · [图形升级](evidence/windows11-upgrade-66915e4b-20261130.json) · [首次录音记录](evidence/windows11-clean-install-pcm-66915e4b-20261130.json) |
| 正式 `v0.1.8` Ubuntu 与跨端 | Ubuntu 安装、自启恢复、Web 麦克风与管理端通过。Windows 上 Android/Web 两个方向的麦克风均到达目标录音端和另一观看端，撤权后程序声音继续播放。签名 APK 已通过覆盖升级、真实输入、麦克风权限拒绝和断线恢复。隔离 Ubuntu 实际换址后，Web 和 Android 恢复媒体。[Ubuntu 安装与 Web](evidence/ubuntu-candidate-0.1.8-66915e4b-20261130.json) · [Windows 双向音频](evidence/windows-android-packaged-audio-66915e4b-20261130.json) · [Android 联验](evidence/android-integration-candidate-0.1.8-66915e4b-20261130.json) |
| 正式 `v0.1.7` Windows | 同一个发布 EXE 在隔离 Win11 通过首装、图形升级、整机重启及主控异常恢复。首装重启后主控约 6.4 秒启动，Sunshine 和媒体网关约 15 秒启动。换址后独立浏览器原观看页恢复音视频，升级保留观看链接。[首装及换址](evidence/windows11-startup-and-lan-4fe02ea3-20261130.json) · [图形升级和重启](evidence/windows11-upgrade-4fe02ea3-20261130.json) · [托管环境验证本机旧版升级](evidence/windows-hosted-0.1.7-4fe02ea3-20261130.json) |
| 正式 `v0.1.7` Ubuntu 与跨端 | Ubuntu 实际安装、自启、异常重启和卸载保留配置通过。签名 APK 通过覆盖安装、控制权、前后台、权限拒绝和断网恢复。隔离 Ubuntu 实际更换 IPv4 后，Web 和 Android 恢复媒体。Windows 配合签名 APK 和 Web 观众验证了两路麦克风送达目标录音和观众端，撤权后程序音继续播放。[Ubuntu 自启](evidence/linux-installed-service-4fe02ea3-20261130.json) · [Android 升级与控制](evidence/android-upgrade-input-4fe02ea3-20261130.json) · [实际换址](evidence/android-network-4fe02ea3-20261130.json) · [双向收音](evidence/windows-android-packaged-audio-4fe02ea3-20261130.json) |
| 未发布 Ubuntu 修订 `98b72de2` | 正式 `v0.1.7` 卸载时如果渲染用户服务管理器已关闭，会保留失效的自动启动链接。修订包在用户已登录和未登录两种情况下均清理该链接，保留运行配置。正常安装、自启、异常退出恢复通过。[原缺陷与修订验收](evidence/linux-service-removal-98b72de2-20261130.json) |
| 未发布 Ubuntu 修订 `e5d3ec42` | 正式 `v0.1.7` 的管理端口被临时占用时，服务耗尽重试次数后停在失败状态。修订包在端口释放后自动启动管理服务、网关与 Sunshine，异常退出后再次自动恢复，卸载保留配置。[原缺陷与修订验收](evidence/linux-startup-conflict-e5d3ec42-20261130.json) |
| 未发布 Ubuntu 修订 `5ec9115a` | 两个 Web 观看端播放程序声。两轮控制者语音均抵达观看端和原生录音端，旧控制者、旁观者与撤权后的目标语音测得零，五次目标录音均无丢帧。[修订验收](evidence/linux-web-audio-5ec9115a-20261130.json) |
| 正式 `v0.1.7` 管理界面 | Playwright CLI 在同源运行部署上完成中英文固定入口、启动 Example、两个浏览器观看、控制权移交和撤销、结束会话、参数保存和还原。[验收记录](evidence/management-live-cli-4fe02ea3-20261130.json) · [桌面截图](evidence/management-live-cli-4fe02ea3-sessions-desktop.png) · [移动截图](evidence/management-live-cli-4fe02ea3-sessions-mobile.png) |
| 正式 `v0.1.6` Windows | 同一个发布 EXE 已通过独立 Win11 静默首装、原位升级、整机重启及主控意外退出恢复。原观看链接在升级重启后继续有效，首装环境实际切换 IPv4 后原观看页恢复。主控开机约 11.2 秒启动，Sunshine 与网关约 20 秒启动。[首装、自启动及换址](evidence/windows11-startup-and-lan-cda75702-20261130.json) · [图形升级](evidence/windows11-upgrade-cda75702-20261130.json) · [发布验收总表](evidence/windows11-android-release-0.1.6.json) |
| 正式 `v0.1.6` 跨端音频 | Windows 和同版签名 APK 使用独立 Example，验证 Android 与 Web 两个方向的麦克风同时抵达目标录音和观众端，两轮目标录音均零丢帧。撤权后麦克风回到背景水平，程序音保持。Ubuntu 另有 Web 到目标录音与观众端的验证。[Windows 双向音频](evidence/windows-android-packaged-audio-cda75702-20261130.json) · [Ubuntu Web 音频](evidence/linux-web-audio-cda75702-20261130.json) |
| 修订候选 `cccc09ee` Windows | 同一 EXE 在独立 Win11 通过首装和从 `v0.1.6` 图形升级，两条路径均验证整机重启及主控异常恢复。升级保留原观看链接，且主动修复旧服务的手动启动设置。独立浏览器在 Win11 整机重启后解码 Example，Windows 更换 IPv4 后原观看页恢复音视频，沿用原 CA，主控和媒体组件进程保持运行。[托管验收](evidence/windows-hosted-0.1.7-cccc09ee-20261130.json) · [首装重启](evidence/windows11-startup-cccc09ee-20261130.json) · [升级后重启](evidence/windows11-upgrade-cccc09ee-20261130.json) · [换址通过](evidence/windows11-lan-cccc09ee-20261130.json) · [首次来宾重启失败](evidence/windows11-lan-guest-fault-cccc09ee-20261130.json) |
| 修订候选 `cccc09ee` Windows 双向音频 | 同源原生运行时与正式签名 APK 通过 Android → Windows/Web 及 Web → Windows/Android 两条录音链路。两轮目标录音无丢帧，撤权后未检测到有效麦克风信号，程序声继续播放。[跨端音频验收](evidence/windows-android-packaged-audio-cccc09ee-20261130.json) |
| 修订候选 `cccc09ee` Ubuntu Web 音频 | 先校准目标端点，并将程序音、浏览器播放及麦克风回传分到三个端点后，同一产品包通过目标录音、混音广播、权限交接和撤权。各目标录音阶段无丢帧。此前两轮使用共用播放端点的测试曾出现目标录音静音。[通过记录](evidence/linux-web-audio-cccc09ee-20261130.json) · [早期失败](evidence/linux-web-audio-target-silence-cccc09ee-20261130.json) |
| 原候选 `090369d9` Windows | 托管 Windows 通过静默首装和从现场同版 `53c7385a` 图形升级。真实端口冲突回滚后保留原配置与固定观看链接，安装器恢复开机启动。独立 Win11 原位升级后整机重启和主控故障恢复通过，完整发布检查因一次音频入队丢包未通过。另一台首装虚拟机在 Windows 自身安装至 43% 时超时，尚未运行产品安装器。[首装与现场同版升级](evidence/windows-hosted-0.1.7-090369d9-20261130.json) · [虚拟机系统安装超时](evidence/windows11-guest-setup-timeout-090369d9-20261130.json) · [独立 Win11 原位升级](evidence/windows11-upgrade-pcm-090369d9-20261130.json) |
| 原候选 `090369d9` Android 与 Web | 签名 APK 从 `v0.1.6` 覆盖安装，原书签继续使用。共享渲染、控制交接、撤权、系统拒绝录音、前后台与客户端断网恢复均通过。隔离 Ubuntu 实际切换 IPv4 后，Android 原连接与 Web 原观看页均恢复视频和音频，两路 HTTPS 沿用原 CA，在约 14.8 秒内更新。[覆盖升级与权限](evidence/android-upgrade-input-090369d9-20261130.json) · [实际换址](evidence/android-network-090369d9-20261130.json) |
| 修订候选 `cccc09ee` Android 与 Web | 签名 APK 覆盖安装、旧书签、共享输入、前后台、录音权限拒绝和客户端断网恢复已通过。隔离 Ubuntu 实际换址后，Android 和 Web 原观看入口恢复媒体，原 CA 保留，两路 HTTPS 约 8 秒更新。首次运行在换址前未收到浏览器初始媒体。[覆盖升级及控制](evidence/android-upgrade-input-cccc09ee-20261130.json) · [实际换址](evidence/android-network-cccc09ee-20261130.json) · [首次运行结果](evidence/android-network-start-cccc09ee-20261130.json) |
| 安装包和依赖 | 修订候选 `cccc09ee` 的 Windows 安装器与原生运行清单一致，三个组件共 194 个文件，升级引擎依赖与 SBOM 锁定清单一致。Ubuntu 内嵌包通过摘要和解包环境检查，另行执行的系统安装在校验三项组件后、启用 systemd 服务前失败。两平台原生控制二进制扫描均未报告已知漏洞。[Windows 审核](evidence/windows-package-cccc09ee-20261130.json) · [Ubuntu 解包审核](evidence/linux-package-cccc09ee-20261130.json) · [Ubuntu 系统安装](https://github.com/bei612/stream-kit/actions/runs/46349726812) |
| 管理界面与大包上传 | 在候选 `cccc09ee` 的 Ubuntu 运行包上，Playwright CLI 验证中英文界面、固定链接、实际串流、控制权交接及桌面和移动布局。独立 Windows 验收中，浏览器和原生客户端实传解压 26 GiB。默认上传与解压上限各 50 GiB。[管理页验收](evidence/management-live-cli-cccc09ee-20261130.json) · [大包验收](evidence/windows11-large-archive-20261127.json) |
| 浏览器兼容性 | 同源 Chromium、Firefox、WebKit 均通过管理交互、观看页资源加载、离线导航、浏览器音频和麦克风撤权后的轨道释放检查。真实串流由独立部署验收；WebKit 结果来自 Linux 测试引擎。[三引擎记录](evidence/browser-engines-cccc09ee-20261130.json) |

## 交付结果

Windows、Ubuntu 各交付一个服务端安装器，Android 提供原生签名 APK。Windows 首次安装及原位升级使用同一个 EXE。最新正式版页面提供安装说明、SHA-256 校验清单、依赖许可证和 SBOM。[最新正式版与下载](https://github.com/bei612/stream-kit/releases/latest) · [历史版本](https://github.com/bei612/stream-kit/releases)

此前候选的构建、故障、回归和通过记录保留原始版本及适用范围。[历史验收索引](https://github.com/bei612/stream-kit/blob/d2c43785de86b0889f3b7ed0215bba3894f42ea0/docs/release-status.md)

## 持续边界

- 2026-12-07 在同为 0.1.18 的现场 Windows 与实体 ERAZER 平板上验证了 Example 的原生单指触摸。控制者在「触摸」模式展开下拉框，平板可见 5 个选项，点选后 Windows 原生控件的选中索引从 -1 变为 0。拖动标题栏使窗口移动 144 × 58 像素，结束后已恢复位置和原平板书签。输入由 ADB 发送，范围限于 Example。[实测记录](evidence/android-native-touch-0.1.18-20261207.json) · [平板截图](evidence/android-native-touch-0.1.18-20261207.png)
- `v0.1.9` 指定程序串流曾在 Windows 能打开下拉框、Pad 看不到选项。`0.1.10` Windows 候选已在原生采集、双浏览器串流和实体 Pad 上验证列表可见。Windows 原生测试也验证了系统菜单可见、无关测试窗口被排除。下拉选择和拖动使用 Example，实际 UE5 窗口及应用内界面需按各自交互验收。[Windows 原生采集及浏览器串流](evidence/windows11-wgc-secondary-windows-20261201.json) · [现场覆盖安装与 Pad 原生触摸](evidence/windows11-android-dropdown-0.1.10-20261201.json)
- Windows 与实体平板均使用 `v0.1.9` 时，同一 Wi-Fi 上通过两路可信 HTTPS，Pad 从固定链接启动 Example 并播放画面和程序音。授予控制权后，Pad 的按键和「点击并拖动」操作均到达 Windows Example，撤权后两项计数保持不变。Pad 成为控制者并开麦后，Windows 原生录音端点和另一 Web 观看端均收到测试音，撤权后回落至接近基线。[v0.1.9 本机升级记录](evidence/windows11-field-upgrade-0.1.9-20261130.json) · [Pad 实机播放](evidence/android-field-playback-0.1.9-20261201.json) · [Pad 实机麦克风](evidence/android-field-audio-0.1.9-20261201.json) · [Pad 实机输入](evidence/android-field-input-0.1.9-20261201.json) · [输入计数截图](evidence/android-field-input-0.1.9-20261201.png)
- 现场 Windows v0.1.9 已使用独立 Example 和两个实际 Web 观看端验证应用启动、同源画面、程序音、受权按键送达目标、控制权交接及撤销。两个 Web 观看端的临时测试应用已停止并移除。后续 Pad 在同一 Wi-Fi 上从既有固定链接打开已登记的 Example，实际解码及播放，现场验收未执行换网恢复测试。[Windows 实机功能记录](evidence/windows11-field-web-function-0.1.9-20261201.json) · [Pad 实机播放](evidence/android-field-playback-0.1.9-20261201.json)
- 隔离 Windows 11 与独立 Chromium 同时更换子网后，`0.1.9` 的原观看页在新地址恢复画面和声音，保留原部署 CA 与原链接。实测从页面开始追踪到媒体票据恢复约 162 秒，取得票据后 349 毫秒收到新的 WebRTC 答复。旧版和首次修订版的未通过记录保留。[0.1.9 双端跨网段](evidence/windows11-startup-and-lan-a830e5da-20261130.json) · [此前 Windows 11 验收](evidence/windows11-qualification-attempts-0.1.9-20261130.json)
- 隔离 Linux 的 WebKit 原页面在两端跨网段后未恢复到控制入口。重新启动 WebKit 后，同一永久链接在新网段恢复音视频。实体 iPad Safari 的原页恢复待联验。[WebKit 串流证据](evidence/webkit-site-relocation-0.1.9-20261130.json)
- 现场固定主机名依赖可达的网络路径与 DNS/mDNS。旧数字 IP 书签在地址变更后须更新地址，永久应用密钥可沿用。平板当前固定入口与 TLS 验证已通过。[现场平板证据](evidence/windows11-tablet-current-lan-0.1.6-20261130.json)
- 本轮实体设备范围为 Windows 11 与 Android。Ubuntu `v0.1.8` 的托管验收已实测 Web 控制者声音到达原生录音和签名 Android App。撤权后原生录音的麦克风测试频率回到 0，Android 同一频率下降 44.47 dB，程序音持续播放。Android 旁观和撤权阶段的该频率读数仍高于独立静音门槛，完整验收未通过。该环境的 Android 独立录音校准仍缺有效注入信号。[Android 播放观察](evidence/android-ubuntu-web-audio-66915e4b-20261130.json) · [Android 录音校准](evidence/android-ubuntu-audio-66915e4b-20261130.json) · [Ubuntu Web 音频](evidence/ubuntu-candidate-0.1.8-66915e4b-20261130.json)
- 已接受 20 客户端四小时和已有真人语音的原版本证据。完整 168 小时服务端、Web、Android 联合观测和独立安全评估仍是后续验证项。[四小时稳定性](evidence/goal-delivery-audit-20261101.json) · [真人语音](evidence/human-voice-installed-20261105.json) · [资源与释放](runtime-resources.md)
