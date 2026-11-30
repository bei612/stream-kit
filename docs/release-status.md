# 发布与部署基线

核对日期 2026-11-30。这里记录可下载版本、现场安装及验收范围。安装、配网和维护操作分别见 [Windows 安装](../deploy/windows/README.md)、[地址与证书](lan-address-configuration.md)和[部署运维](../deploy/README.md)。

`v0.1.6` 已正式发布。Windows 首装和原位升级使用同一个 EXE，两种路径均通过独立 Win11 整机重启及三组件自动恢复。升级覆盖图形向导、真实端口冲突回滚和原观看链接保留。现场版本见下表。[正式发布](https://github.com/bei612/stream-kit/releases/tag/v0.1.6) · [发布验收](evidence/windows11-android-release-0.1.6.json) · [Win11 图形升级](evidence/windows11-upgrade-cda75702-20261130.json)

同一个公开 EXE 在独立 Win11 实测整机重启与主控故障恢复。主控开机约 11.2 秒启动，Sunshine 和媒体网关约 20 秒启动。验收在隔离环境终止主控后，Windows 服务管理器自动拉起主控，两项媒体组件以新的进程恢复，实际运行版本及音频端点身份保持。[Win11 开机与主控故障恢复](evidence/windows11-startup-and-lan-cda75702-20261130.json)

## 当前版本

| 对象 | 版本 | 对应交付 |
| --- | --- | --- |
| 公开正式版 | [v0.1.6](https://github.com/bei612/stream-kit/releases/tag/v0.1.6)，`cda75702` | Windows 和 Ubuntu 24.04 amd64 各一个安装器，Android 签名 APK 的 versionCode 为 `1000044`。14 个公开附件均已匿名下载并核对 SHA-256。[正式发布证据](evidence/release-0.1.6-20261130.json) |
| 上一正式版 | [v0.1.5](https://github.com/bei612/stream-kit/releases/tag/v0.1.5)，`31c1b50f` | Android 签名 APK 的 versionCode 为 `1000043`。[发布证据](evidence/release-0.1.5-20261130.json) · [Win11 验收](evidence/windows11-android-release-0.1.5.json) |
| 本机 Windows | `v0.1.1`，`53c7385a` | 主控在上次开机约 11 秒后运行，比首个交互登录早约 14 秒。两路 HTTPS 正常，现有 Example 观看入口仍启用。旧构建产物已校验归档到 D 盘。`v0.1.5` 安装器已启动并等待 Windows UAC，现场版本仍以运行进程为准。[开机证据](evidence/windows11-field-boot-53c7385a-20261130.json) · [本机升级核验](evidence/windows-field-upgrade-attempt-0.1.5-20261130.json) |
| 本机 Android 平板 | `cda75702`，versionCode `1000044` | 已从 `v0.1.5` 原位升级至 `v0.1.6`，设备 APK 的 SHA-256 与公开发布一致。切回与主机相同的 Wi-Fi 后，独立探针通过 mDNS 找到固定主机名，两路 HTTPS 用原 CA 验证并返回 200。现场新版串流和主机换址恢复待验收。[覆盖升级](evidence/android-field-upgrade-0.1.6-20261130.json) · [当前局域网证据](evidence/windows11-tablet-current-lan-0.1.6-20261130.json) |

冻结 tag 对应运行源码。后续提交可更新安装验收工具或文档，安装包的源码标识和 SHA-256 取自同批发布清单。

`v0.1.7` 候选包 `090369d9` 的签名 APK 已通过从 `v0.1.6` 覆盖安装，原书签继续使用。Android 与 Web 的控制权交接、撤权、系统拒绝录音、前后台和客户端断网恢复均通过。隔离 Ubuntu 实际切换 IPv4 后，Android 继续使用原连接收取媒体，Web 原观看页自动恢复。两个 HTTPS 入口沿用原 CA，在约 14.8 秒内更新。当期现场 Windows 运行版本仍以上表为准。[Android 覆盖升级与权限](evidence/android-upgrade-input-090369d9-20261130.json) · [Android 与 Web 实际换址](evidence/android-network-090369d9-20261130.json)

同源 Windows 和 Ubuntu 候选安装包已核对归档、安装器及实际载荷摘要。Windows 原生验证核对了三个组件的 194 项文件。两端 Go 控制程序的二进制扫描均未报告已知漏洞。发布 SBOM 包含与锁定摘要一致的 Windows 安装器升级引擎依赖。[安装包和依赖核验](evidence/release-0.1.7-package-audit-090369d9-20261130.json)

同一 Windows 候选 EXE 已通过托管环境的静默首装及从现场同版 `53c7385a` 直接图形升级。现场同版演练先制造实际端口冲突，向导回滚恢复原服务，再完成升级。安装器恢复了开机自动启动，保留原配置及固定观看链接，两轮录音目标均零丢帧。独立 Win11 整机重启结果与现场安装结果另行记录。[静默首装与现场同版图形升级](evidence/windows-hosted-0.1.7-090369d9-20261130.json)

`v0.1.6` 正式包 `cda75702` 已通过独立 Win11 首装、整机重启、主控意外退出恢复和真实局域网换址。从 `v0.1.5` 使用图形向导升级时，真实端口冲突触发回滚。解除冲突后成功升级，安装器将主控恢复为开机自动启动，原观看链接在重启后继续可用。签名 Android APK 已通过覆盖升级、输入权限交接和隔离服务器换址恢复。Windows 与同一 APK 的双向音频也已实测通过，两次 Windows 目标录音均零丢帧。撤权后麦克风回到背景水平，程序声继续。[Win11 首装与换址](evidence/windows11-startup-and-lan-cda75702-20261130.json) · [Win11 图形升级](evidence/windows11-upgrade-cda75702-20261130.json) · [Android 与换址](evidence/android-upgrade-and-network-cda75702-20261130.json) · [双向音频](evidence/windows-android-packaged-audio-cda75702-20261130.json)

同一正式 Ubuntu 运行包已验证 Web 控制者麦克风同时到达 Linux 原生录音端点和另一 Web 观众，程序声保持，交接后旧控制者失权。受控录音指标和媒体网关队列丢弃计数分别记录。Linux 托管环境的 Android 模拟器未通过独立录音信号校准，Ubuntu 服务端与 Android 的双向音频仍缺完整证据。[Ubuntu Web 音频](evidence/linux-web-audio-cda75702-20261130.json) · [模拟器音频诊断](evidence/android-ubuntu-audio-cda75702-20261130.json)

`0.1.4` 的签名 Android APK（`1000040`）已在官方模拟器通过覆盖升级、原书签、实际输入、权限移交、录音权限拒绝和断线恢复。同源 Ubuntu 更换 IPv4 后，Android 和 Web 使用原入口恢复媒体。Windows 升级引擎使用锁定的官方 LTS，发布流程校验运行时、许可证与 SBOM。[同源 Android 与换址验收](evidence/android-upgrade-and-network-9e98d98c-20261129.json) · [升级引擎依赖锁](../third_party-manifests/windows-upgrade-runtime.json)

`v0.1.5` 的签名 APK（`1000043`）已在官方模拟器从 `v0.1.4` 覆盖升级，原书签、键鼠交接、撤权及前后台和断线恢复均已通过。隔离 Ubuntu 实际换 IPv4 后，原 CA 在两个 HTTPS 入口继续有效，Android 和 Web 使用原入口恢复视频与音频。[覆盖升级与换址](evidence/android-upgrade-and-network-31c1b50f-20261130.json)

候选 `31c1b50f` 的同源 Windows 载荷和签名 APK 已在独立 Example 通过双向麦克风回传。Android 和 Web 分别取得控制权后，合成麦克风到达 Windows 目标录音和另一观看端。撤权后麦克风回到背景水平，程序声继续。两次目标录音均零丢帧。[Windows 与 Android 音频联验](evidence/windows-android-packaged-audio-31c1b50f-20261130.json)

正式 Windows EXE 已在托管 Windows 通过首装及从现场同版 `v0.1.1` 的图形升级。两条路径均核对了 SCM 自动启动及非延迟设置，服务恢复后录音零丢包。升级时真实端口冲突触发回滚，解除冲突后原配置及固定观看链接得到保留。[托管安装与图形升级](evidence/windows-hosted-31c1b50f-20261130.json) · [三端产物与依赖核对](evidence/release-0.1.5-dependencies-31c1b50f-20261130.json)

候选 `31c1b50f` 的独立 Win11 首装已通过完整重启与真实换址。主控进程约 7.7 秒启动，Sunshine 和网关在约 17 秒启动，录音 144,000 帧且零丢包。独立浏览器在服务器换 IPv4 后通过原页面恢复媒体。另一台 Win11 从 `v0.1.4` 图形升级后同样通过整机重启、三组件自动恢复和原观看链接检查，但录音回调报告一次缓冲中断，该轮升级尚未通过完整发布门槛。[首装、开机与换址](evidence/windows11-startup-and-lan-31c1b50f-20261130.json) · [升级开机与录音结果](evidence/windows11-upgrade-capture-xrun-31c1b50f-20261130.json)

同一个 EXE 在另一台独立 Win11 通过从 `v0.1.4` 图形升级、真端口冲突回滚、整机重启、三组件自动恢复及原链接检查。录音 144,000 帧，播放队列零丢包且采集回调无错。[升级与开机验收](evidence/windows11-upgrade-31c1b50f-20261130.json) · [发布验收总表](evidence/windows11-android-release-0.1.5.json)

`0.1.4` 原候选 `d6061898` 已在干净的 Windows 11 中完成安装和整机重启。主控在本次开机约 7 秒后由 SCM 启动，Sunshine 与媒体网关在渲染桌面会话中约 16 秒后启动。独立浏览器在 Windows 实际换址后使用原观看页恢复媒体，卸载保留数据。联合验收的录音有 4 个音频帧未按时送达，同一安装包的独立首装生命周期复测录到 144,000 个采样帧，丢帧计数为零。同源 Windows 和 Android 的双向音频联验通过，两路 Windows 目标录音均零丢帧。[开机与换址](evidence/windows11-startup-and-lan-d6061898-20261129.json) · [跨端音频](evidence/windows-android-packaged-audio-d6061898-20261129.json)

从 `v0.1.3` 升级时，候选 `d6061898` 将安装引擎许可证说明提取到了待校验的运行目录，因此在替换前被拒绝。`9e98d98c` 从发布清单生成运行文件提取范围，实测 195 个文件通过原生校验。修正后的同源安装包进入首装和升级整机验收。[升级载荷范围](evidence/windows-upgrade-payload-scope-9e98d98c-20261129.json)

`9e98d98c` 已在独立 Windows 11 上通过从 `v0.1.3` 原位升级的发布检查。实际端口冲突触发回滚并保留原状态，移除冲突后升级成功。升级恢复了自动启动策略，整机重启后主控、Sunshine 和网关自动恢复，原观看链接仍有效。最新复验录到 144,000 个采样帧，零丢包、零录音回调错误，卸载保留数据。前两次整机重启也自动恢复了三组件，录音分别出现队列丢包和回调报错，结果保留在验收记录中。[通过的升级与重启](evidence/windows11-upgrade-9e98d98c-20261130.json) · [此前录音异常](evidence/windows11-upgrade-audio-drop-9e98d98c-20261130.json)

同一安装包在干净 Windows 11 上首装、重启并自动拉起三个组件。独立浏览器在服务器实际更换 IPv4 后，以原 CA 继续使用同一观看页，在新地址收到 44 帧视频和 121 个音频包。联合任务录音丢弃了 2 个播放队列音频包。独立首装复验通过发布检查，录到 138,720 个采样帧，播放队列零丢包、录音回调无报错，卸载移除服务并保留数据。[首装与换址实测](evidence/windows11-startup-and-lan-9e98d98c-20261130.json) · [首装录音复验](https://github.com/bei612/stream-kit/actions/runs/46286250044)

后续 Android 源码 `a3abb733` 保留 TCP 选路，在集中 HTTP 入口禁止带请求体的会话操作被自动重放。实际套接字回归在首选地址不可达、第二个地址返回 `503` 与 `Retry-After: 0` 的组合下，确认修复前服务端收到两次 POST，修复后只收到一次。Android release 变体 22 项测试通过，`0.1.3` 候选 APK `1000037` 已核验项目签名和 SHA-256。当前公开与现场版本见上表。[传输与签名证据](evidence/android-request-replay-a3abb733-20261129.json) · [Android 会话传输契约](../contracts/client-connections/README.md#media-http-ownership-and-logs) · [同源服务端构建](https://github.com/bei612/stream-kit/actions/runs/46212225080)

同一候选 APK 已从公开 `v0.1.2` 覆盖升级并打开原书签。在同源 Ubuntu 运行时完成 Android 和 Web 的控制权交接、系统拒绝录音及断网恢复。隔离服务器实际换 IPv4 后，原 CA 保持，两路 HTTPS 在约 3.7 秒时通过检查，两个客户端的原入口均恢复媒体。Android 使用普通 DNS，Web 使用 mDNS。[覆盖升级与实际输入](evidence/android-input-a3abb733-20261129.json) · [实际换址](evidence/android-server-address-change-a3abb733-20261129.json)

同源 Windows 候选安装包和三组件载荷已核验。托管 Windows 使用该安装包通过了静默首装、后台登录、服务恢复、原生录音及卸载保留数据。用当前现场版本作为基线的隔离维护也已通过，实际端口冲突时回滚，解除冲突后升级保留原配置、部署 CA 和观看链接。Windows 与 Ubuntu 的控制程序二进制扫描均未报告已知 Go 漏洞。独立 Win11 首装已启动服务，虚拟机重启时记录到 `0x3B`，当次没有取得换址或卸载结果。同一虚拟机配置的无产品对照曾出现相同停机码，故障模块尚未确认。[安装包与依赖](evidence/release-0.1.3-control-and-dependency-scan-a3abb733-20261129.json) · [托管安装](evidence/windows-hosted-install-a3abb733-20261129.json) · [定向维护](evidence/windows-hosted-maintenance-a3abb733-20261129.json) · [独立 Win11 故障记录](evidence/windows11-kernel-stop-a3abb733-20261129.json)

`0.1.3` 的 Windows 候选载荷与签名 APK 使用隔离 Example 验证了 Android 和 Web 的双向麦克风转发。两次授权录音各有 96,000 帧，目标零丢帧。撤权后麦克风回到背景水平，程序声继续播放。录音使用合成测试输入，现场服务和平板均未改动。[双向音频证据](evidence/windows-android-packaged-audio-a3abb733-20261129.json)

`0.1.3` 候选的第二次 Win11 验收使用相同安装器和 Azure 嵌套 KVM 配置。静默首装返回 `0`，自动服务已运行。原始重启未取得服务就绪结果，诊断性重置后记录到同一停机码 `0x3B` 及异常状态 `0xc0000096`。两次候选与无产品对照的原始事件中，故障指令地址的低 21 位均为 `0xc7f61`。三个完整地址不同，仍缺映像基址和执行上下文来定位故障模块。[复验及宿主环境](evidence/windows11-kernel-stop-repeat-a3abb733-20261129.json) · [无产品对照](evidence/windows11-os-reboot-control-20261128.json)

独立 Win11 随后用同一 `0.1.3` 安装包通过静默首装、整机重启、三组件自动恢复、原生录音和卸载保留数据。实际切换 IPv4 后，从探测开始 28.006 秒时，固定主机名已解析到新地址，两路 HTTPS 沿用原 CA。随后原观看页在新地址解码 47 帧、接收 128 个音频包。通过的任务同时使用不同的处理器、宿主虚拟化环境与 QEMU 接口，之前的停机原因仍未确定。[Win11 生命周期与换址验收](evidence/windows11-release-a3abb733-20261129.json)

## 本机 Windows

当前管理服务仍以 `53c7385a` 自动运行。已用本机原生工具核对现场三组件和 `v0.1.4` 原始载荷，两版的七个驱动文件摘要一致。当前 WLAN 上的管理与媒体端口使用同一证书，均以原固定主机名完成 TLS 1.3 校验。实体平板已通过授权 USB 更新至 `v0.1.4`，保留原书签入口，并通过独立程序验证当前 WLAN 的两路 HTTPS。现场 Windows 升级、整机重启和实际换址后的媒体联合恢复待验收。[Windows 维护](../deploy/windows/README.md#维护命令与检查) · [新版现场只读核对](evidence/windows11-field-readiness-0.1.4-20261130.json) · [平板正式版覆盖升级](evidence/windows11-tablet-upgrade-0.1.4-20261130.json)

从现场同版 `53c7385a` 演练图形升级时，隔离 Win11 的旧安装器在平台初始化阶段返回 `1`。当次未运行 `v0.1.4` 升级程序，旧安装器日志未记录具体组件和错误。此前通过的 `v0.1.3 → v0.1.4` 整机升级证据仍适用其原范围。[旧版首装日志摘要](evidence/windows11-field-baseline-initialization-20261130.json) · [已通过的正式包升级](evidence/windows11-upgrade-9e98d98c-20261130.json)

托管 Windows 能从现场同版启动。模拟端口冲突后恢复了原应用和观看链接。在随后的图形升级中，Windows 音频准备返回 `3010`，升级程序恢复了旧文件、音频策略和服务。`v0.1.4` 向导在此情形下显示通用失败。`v0.1.5` 的向导根据实际恢复结果提示重启后的恢复确认和升级重试方式。[图形升级及重启要求](evidence/windows-hosted-field-baseline-restart-20261130.json)

`v0.1.5` 原候选 `42669d53` 在托管 Windows 从现场同版 `v0.1.1` 完成图形升级，验证了端口冲突回滚、原链接保留及自动启动策略恢复。两台独立 Win11 分别首装和从 `v0.1.4` 图形升级，整机重启后均自动恢复三组件，首装环境实际换址后使用原观看页恢复了媒体。两次录音各发生一次播放队列丢包，因此该候选未发布。正式版修正了自检音频的发包节奏，安装器也明确清除并回读延迟启动标记。[候选从现场同版升级](evidence/windows-hosted-field-upgrade-0.1.5-20261130.json) · [整机重启与丢包证据](evidence/windows11-0.1.5-candidate-pcm-queue-20261130.json)

| 项目 | 核对值 |
| --- | --- |
| 进程所有权 | `StreamKitOrchestrator`，Automatic / LocalSystem，控制服务运行于 Session 0。Sunshine 和媒体网关由它在指定桌面会话启动 |
| 程序 / 数据目录 | `C:\Program Files\StreamKit` / `C:\ProgramData\StreamKit` |
| 本机管理入口 | `https://127.0.0.1:9000/login` |
| 核对时 WLAN 管理入口 | `https://192.168.2.131:9000/login` |
| 数据面 | HTTPS 8080，Sunshine 内部基础端口 48989、管理端口 48990 |

11 月 27 日，`53c7385a` 实际整机重启后控制服务在 14.42 秒启动，Sunshine 与媒体网关在桌面会话中约 31 秒启动。WLAN 从 `192.168.0.119` 迁移到 `192.168.2.131`，管理、媒体 HTTPS 在原 CA 下恢复。同机 Web 验证 Example 实际解码和两位控制者的交接、撤权。平板在新 WLAN 的邻居解析失败，跨设备媒体恢复仍待验收。[整机与换址证据](evidence/windows11-reboot-and-lan-53c7385a-20261127.json)

Playwright CLI 驱动 Chrome 打开本机登录页及当前 WLAN 上的管理、媒体入口。11 月 28 日的直连检查确认两端口均通过当前 WLAN 地址建立 TLS 1.3。用固定主机名访问时，同机浏览器实际选中了虚拟网卡。之后已从独立的实体平板验证物理 WLAN 上的名称解析和媒体路径。[WLAN 直连证据](evidence/windows11-direct-https-origins-53c7385a-20261128.json) · [实体平板固定链接](evidence/windows11-tablet-fixed-origin-8bb57538-20261129.json) · [地址与证书](lan-address-configuration.md)

实体平板接入 Windows 所在的 WLAN 后，通过当前 IPv4 地址直接访问管理端与媒体网关，两端均以原部署 CA 完成 TLS 1.3 验证并返回 HTTP 200。平板系统解析器未返回 `volcengine.local`。签名 App 使用自身的局域网发现恢复固定入口，见下方现场串流记录。[平板直连证据](evidence/windows11-tablet-lan-53c7385a-20261128.json)

RC3 签名 APK 在实体平板使用当前 IPv4 观看链接启动 Example，实际解码 5,450 帧并收到 8,458 个 Opus 包。断网后 Android 自动选了另一已保存的 WLAN，串流未恢复。通过系统设置切回现场 WLAN 并回到应用后，原会话恢复画面，无需重输链接。现场授权和撤权已生效，Example 按键计数未递增，本次没有确认目标输入或声学表现。测试结束后 Example 已停止。[现场联验](evidence/windows11-tablet-rc3-onsite-20261128.json) · [恢复画面](evidence/windows11-tablet-rc3-onsite-reconnected-20261128.png)

固定主机名排查确认现场双向组播可达，Windows 对标准 mDNS 组播发回响应，平板系统解析仍未返回地址。两个端口的证书均覆盖该主机名，并受原 CA 信任。签名候选 APK `1000033` 从 RC3 覆盖安装后，平板通过「修改服务器地址」保留原应用密钥，改用 `volcengine.local`。重启 App 后用保存的书签启动 Example，实际解码 339 帧并收到 531 个 Opus 包。保留该书签与签名 App，Example 已停止。现场 Windows 在测试期间保持原地址，服务器换址仍需验收。[名称解析证据](evidence/windows11-tablet-mdns-20261128.json) · [签名版现场联验](evidence/windows11-tablet-mdns-signed-20261128.json) · [实体平板画面](evidence/windows11-tablet-mdns-signed-20261128.png)

独立 Win11 使用 RC5 原始安装器完成首装、整机重启和三组件自动恢复，录得 144,000 个采样帧且目标队列零丢块。服务端实际换 IPv4 后，独立浏览器通过原固定主机名恢复同一观看页，直接连接新地址并解码 42 帧、收到 82 个音频包。两路 HTTPS 使用原 CA，在 16.191 秒内更新证书，组件、配置和永久链接保持。测试最后阶段的 Windows 服务查询超时，未取得卸载结果，整条验收仍未通过。[Win11 重启、录音与换址证据](evidence/windows11-lan-8bb57538-20261128.json)

`v0.1.1` 签名 APK 在现场 Wi-Fi 使用数字 IP 和固定主机名进入 Example。数字 IP 检查解码 211 帧并收到 328 个音频包，先前以临时端口探测 mDNS 未收到 Windows 应答。随后实体平板通过标准 mDNS 收到来自物理 WLAN 的响应，通过 `volcengine.local` 启动 Example 并解码 247 帧，接收 397 个 Opus 包。两次测试均使用原部署信任，结束后原书签恢复，Example 停止。现场换址后的自动恢复待验收。[数字 IP 记录](evidence/windows11-tablet-field-lan-8bb57538-20261128.json) · [固定主机名记录](evidence/windows11-tablet-fixed-origin-8bb57538-20261129.json) · [固定入口画面](evidence/windows11-tablet-fixed-origin-8bb57538-20261129.png)

最新独立 Win11 已跨重启读取同一检查点，整机重启、三组件自动启动和原生录音均达到验收条件。实际换 IPv4 后，原观看页恢复直连并解码 48 帧、接收 97 个音频包，双端 HTTPS 在 12.591 秒内更新。Example 已停止。卸载前的 PowerShell 所有权查询超时，该次卸载未执行。独立首装、重启及卸载验收专门核对剩余生命周期，换址沿用本次完整证据。[Windows 换址验收](evidence/windows11-lan-scope-8bb57538-20261128.json) · [检查点故障及修复](evidence/windows11-rc5-reporter-20261128.json)

一次清洁 Win11 安装生命周期验收在首装后出现 `SYSTEM_SERVICE_EXCEPTION (0x3B)`。后续携带同一安装器的独立试验完整通过首装、重启、三组件恢复、录音和卸载。另一台相同镜像及配置的虚拟机在产品安装器、服务和音频驱动均不存在的情况下仍发生 `0x3B`。原故障的确切指令和模块尚不明确。正式发布采用完整通过的安装生命周期及独立换址证据。[安装生命周期结果](evidence/windows11-release-8bb57538-20261128.json) · [原停机记录](evidence/windows11-rc5-kernel-stop-20261128.json) · [无产品对照](evidence/windows11-os-reboot-control-20261128.json)

RC3 和 RC4 的历史结果分别保留首装与重启、结果采集、测试时钟和评估镜像下载的边界。[RC3 重启](evidence/windows11-lan-rc3-first-run-20261128.json) · [RC3 镜像安装](evidence/windows11-lan-rc3-setup-timeout-20261128.json) · [RC4 重启](evidence/windows11-lan-rc4-first-run-20261128.json) · [结果采集](evidence/windows11-lan-rc4-reporter-failure-20261128.json) · [虚拟机时钟](evidence/windows11-lan-rc4-clock-skew-20261128.json) · [镜像续传](evidence/windows11-lan-rc4-iso-interrupted-20261128.json)

## 修复与验收

| 核验项 | 已取得的证据 |
| --- | --- |
| `8bb57538` Ubuntu 换址 | 独立客户端经固定主机名观看。服务端网卡改址后，两路 HTTPS 在 3.354 秒内更新证书，原页面无需刷新恢复直连并解码 49 帧、收到 81 个音频包。原部署 CA、应用配置和组件进程保持。[独立换址验收](evidence/isolated-lan-8bb57538-20261128.json) |
| `8bb57538` Android 与 Web | 签名 APK `1000034` 从正式 `v0.1.0` 覆盖升级后打开原书签，和 Web 受到同一个上游会话管理。真实键鼠、交接和撤销、前后台切换、系统拒绝录音及断网重连均通过。[Android 联验](evidence/android-input-8bb57538-20261128.json) |
| `8bb57538` Windows 安装和维护 | 托管 Windows 原始安装器通过静默首装、服务恢复与卸载，录音采样 144,000 帧，目标队列零丢块。RC4 经真实端口冲突回滚后成功更新三个组件，保留原观看链接、配置、CA 和卸载器。已核对两平台安装包、控制程序及 APK 签名和依赖清单。[安装](evidence/windows11-hosted-install-8bb57538-20261128.json) · [回滚与维护](evidence/windows11-hosted-maintenance-8bb57538-20261128.json) · [依赖及包核对](evidence/windows11-runtime-dependency-review-8bb57538-20261128.json) |
| `8bb57538` Windows 与 Android 音频 | Android 收到程序声。授权麦克风抵达原生目标录音和 Web，目标录音分析 96,000 帧且零丢帧。撤权后麦克风静音，程序声继续播放。产品链路及独立诊断的结果均有记录。[媒体联验](evidence/windows11-android-packaged-audio-8bb57538-20261128.json) |
| RC4 签名客户端 `1000033` | Android 与 Web 共用一条串流。真实目标键鼠、控制权交接与撤权、覆盖升级、前后台切换、设备录音权限拒绝和断网恢复均通过。Ubuntu 原观看页在实际换址后恢复直连，两端 HTTPS 在 9.326 秒内更新。Linux 模拟器独立音频校准失败，未执行产品音频联验。[客户端验收](evidence/android-input-bb3c8d24-20261128.json) · [隔离换址](evidence/isolated-lan-bb3c8d24-20261128.json) · [音频校准记录](evidence/android-linux-audio-fixture-bb3c8d24-20261128.json) |
| RC4 Windows 安装与回传 | `bb3c8d24` 原始 Windows 安装包已通过静默安装、服务恢复与卸载。托管 Windows 从 RC3 在实际端口冲突后回滚，移除冲突后成功应用 RC4，原观看链接、配置、CA 和卸载器得到保留。独立 Windows Android 模拟器已验证 Android/Web 共用一条串流，麦克风回传到目标录音与 Web，撤权后程序音继续播放。[安装](evidence/windows11-hosted-install-bb3c8d24-20261128.json) · [维护](evidence/windows11-hosted-maintenance-bb3c8d24-20261128.json) · [音频联验](evidence/windows11-android-packaged-audio-bb3c8d24-20261128.json) |
| RC2 Windows 安装和维护 | 使用公开包对应的原始字节。Windows Server 2022 托管静默安装、SCM/网关恢复、原生录音、卸载保留数据均通过。真实监听端口冲突后，回滚恢复原服务、永久链接、CA 和私钥。[安装与回滚证据](evidence/windows11-android-packaged-audio-66a79e5d-20261127.json) |
| RC2 全新 Win11 | 独立 Win11 26H2 x64 已启动，UEFI 安全启动与 TPM 通过。公开安装器在 Sunshine 首次凭据初始化时返回 `1`。原载荷另一次冷启动的原生初始化返回 `0`，总计 25.685 秒。追踪只记录到渲染进程开始，先前失败的确切退出原因仍待验证。后续源码将渲染初始化限时设为 60 秒并精简 Windows 渲染程序。新包仍需通过首装与重启验收。[首装失败与定位](evidence/windows11-clean-install-66a79e5d-20261128.json) |
| RC2 Android 与 Web | Win11 独立运行同包三组件及签名 APK，共用一条上游。授权后目标录音分析 96,000 帧且零丢帧，Web 麦克风信号从 −39.50 dB 降到撤权后的 −126.34 dB，程序声音保持。Android 覆盖升级、原书签复用、输入交接、权限拒绝、前后台及断网重连通过。[Win11 音频](evidence/windows11-android-packaged-audio-66a79e5d-20261127.json) · [Android 生命周期](evidence/android-input-66a79e5d-20261127.json) |
| RC2 换址 | 同源 Ubuntu 安装包在隔离网络实际换址。两个 HTTPS 端点在 2.743 秒内更新证书，原观看页恢复直接收发媒体，收到 48 帧视频和 79 个音频包。原 CA、私钥和组件进程保持。[换址证据](evidence/isolated-lan-66a79e5d-20261127.json) |
| 后续冻结版换址 | `8f5a078e` Ubuntu 安装包在隔离网络实际换址。固定 mDNS 观看入口继续可用，两端 HTTPS 在 9.632 秒内更新证书。原观看页无需刷新即恢复直连，解码 50 帧并接收 83 个音频包。原 CA、私钥、配置和组件进程均保持。[换址证据](evidence/isolated-lan-8f5a078e-20261128.json) |
| 后续冻结版 Android | `8f5a078e` 签名 APK `1000032` 从正式 `v0.1.0` 覆盖升级后直接打开原书签。Android 和 Web 共享一条串流，通过真实目标输入、控制权交接和撤销、录音权限拒绝、前后台切换及断线重连。[Android 联验证据](evidence/android-input-8f5a078e-20261128.json) |
| 后续冻结版安装包与依赖 | `8f5a078e` Windows 安装包为 45,118,937 字节，3 个组件的 190 个内容文件及 4 个清单已核对。Sunshine 为 72,019,968 字节，PE 无调试节。Windows 与 Ubuntu 控制程序的 Go 符号扫描均未报告已知漏洞，Android APK 签名和源代码 SBOM 已核对。[安装包与依赖证据](evidence/windows11-runtime-dependency-review-8f5a078e-20261128.json) |
| 后续冻结版托管维护与卸载 | `8f5a078e` 使用原始安装包通过静默首装、原生录音、控制服务与网关重启及卸载数据保留。另一台托管 Windows 从 `439f2a06` 迁移到新版录音策略，实际端口冲突后恢复原音频策略、服务、观看链接、CA 和私钥。[安装与策略回滚证据](evidence/windows11-hosted-uninstall-8f5a078e-20261128.json) |
| RC3 Win11 首装与重启 | `8f5a078e` 在干净 Win11 首装返回 `0`。整机重启后控制服务、Sunshine 和媒体网关自动恢复，原生录音 144,000 帧无丢帧。已有四个默认音频角色在首装、重启、服务重启和卸载后均保持。卸载移除服务并保留数据。[RC3 首装证据](evidence/windows11-clean-install-8f5a078e-20261128.json) · [前版端点证据](evidence/windows11-clean-install-439f2a06-20261128.json) |
| Windows 默认音频设备保护 | `8f5a078e` 在独立 Windows 专项中保留四个原有默认音频角色。虚拟音频设备重新接入后身份保持，指定端点仍能录得 144,000 帧 PCM，零丢帧。原始安装器首装、整机重启和已安装旧策略的回滚分别验收。[Windows 端点专项](evidence/windows-endpoint-defaults-8f5a078e-20261128.json) |
| 后续冻结版 Android 回传 | `8f5a078e` 的 Win11 原始三组件和签名 APK `1000032` 通过完整模拟器联验。Android 和 Web 共用一条上游，均收到 Example 程序声音。授权后的麦克风到达目标录音，分析 96,000 帧且零丢帧，同一信号可在 Web 听到。撤权后 Web 麦克风信号从 −42.57 dB 降到 −127.93 dB，程序声继续播放。独立录音校准与资源释放均通过。[同源音频联验](evidence/windows11-android-packaged-audio-8f5a078e-20261128.json) |
| RC2 运行依赖 | 用精确 Windows、Ubuntu 控制二进制进行符号扫描。Android 发行签名、运行依赖和许可清单核对通过。继续引用经逐条复核的未变依赖图及源码 SBOM。[依赖审查及范围](evidence/windows11-runtime-dependency-review-66a79e5d-20261127.json) |
| 大应用包 | 流式上传和解压上限分别默认 50 GiB。Win11 通过浏览器和原生客户端上传、解压真实 26 GiB，入口哈希一致。核验暂存清理、空间不足反馈和大 ZIP64 / 7z 索引上限。资料分别记录实际源码和测试环境。[浏览器实传与截图](evidence/windows11-large-archive-20261127.json) · [磁盘保护](evidence/windows11-archive-space-666a6a01-20261127.json) · [归档条目限制](evidence/windows11-archive-index-38552c09-20261127.json) |
| 本机实体 Android | 同源现场 `53c7385a` 已验证共享媒体、真实目标操作及平板麦克风。实体平板输入交接和旧端失权另有 Playwright CLI 管理页实测和截图。[本机同源联验](evidence/windows11-android-joint-53c7385a.json) · [真机输入补验](evidence/android-input-tablet-954a1e6e-20261126.json) |
| 管理端实际页面 | RC5 原始管理端与网关使用 Playwright CLI 实测。Example 启动前两种语言显示同一固定观看链接，两个 Web 观看端解码真实视频，控制权授予、交接及撤销经服务端验证。应用启动参数保存后恢复。另有 8 个路由在 3 种宽度的布局证据。[RC5 操作验收](evidence/management-live-cli-8bb57538-20261128.json) · [移动端应用页](evidence/management-live-cli-8bb57538-app-mobile.png) · [桌面端控制权](evidence/management-live-cli-8bb57538-sessions-desktop.png) · [布局及交互](evidence/management-layout-a616beba.json) |
| 运行资源 | 已给服务器队列、认证失败连接、缓存、请求和日志设定预算。Web 帧读取器取消及关闭回归覆盖换轨和关闭。各项资源释放及采样覆盖范围见[资源审查](evidence/runtime-resource-review-20261113.json)、[原始资源采样](evidence/runtime-resources-ce52bdac-20261114.json)及[运行资源设计](runtime-resources.md)。 |

## 交付结果

每个服务端平台提供一个安装器，Android 提供原生签名 APK。下载附带源码版本、SHA-256、分发说明、许可证材料和 SBOM。[GitHub Releases](https://github.com/bei612/stream-kit/releases) · [0.1.4 安装与下载说明](../deploy/releases/0.1.4.md) · [正式发布记录](evidence/release-0.1.4-20261130.json)

此前版本的发布、失败及回归记录按原运行环境保留。[RC4 发布证据](evidence/release-0.1.1-rc.4-20261128.json) · [RC3 发布证据](evidence/release-0.1.1-rc.3-20261128.json) · [RC2 发布证据](evidence/release-0.1.1-rc.2-20261127.json) · [RC1 发布证据](evidence/release-0.1.1-rc.1-20261127.json) · [历史验收索引](https://github.com/bei612/stream-kit/blob/8c4ffb5bdc05fbfda73c305fcc0af9b8fb066af9/docs/release-status.md)

## 持续边界

- 正式签名 APK `1000034` 已用同源 Ubuntu 运行时通过独立的服务端换址联验。实际移除旧 IP 后，Android 进入重连，随后使用同一固定入口恢复原连接和渲染实例，解码 236 帧并收到 913 个音频包。Web 同时恢复到新媒体地址，原 CA、配置和三个组件进程保留。Android 模拟器使用普通 DNS，Web 使用 mDNS。[正式 APK 服务端换址证据](evidence/android-server-address-change-8bb57538-20261129.json)
- 实体平板上 APK 的 SHA-256 与正式版一致。较早的探查确认管理与媒体端口可直连，未收到 mDNS 单播应答。随后用标准 mDNS 端口和组播请求在平板收到 6 个 Windows WLAN 应答及 3 条服务记录，正式 APK 通过 `volcengine.local` 启动 Example，解码 247 帧并收到 397 个 Opus 包。原书签已恢复，Example 已停止。现场换址后的复验仍待执行。[USB 与直接连通预检](evidence/windows11-tablet-usb-and-lan-20261129.json) · [固定链接实测](evidence/windows11-tablet-fixed-origin-8bb57538-20261129.json) · [平板截图](evidence/windows11-tablet-fixed-origin-8bb57538-20261129.png)
- `0.1.2-rc.1` 的 Android 客户端优先发现固定 `.local` 入口在当前链路发布的地址，避免系统解析仍返回旧地址而跳过发现。CI、Windows 本地测试及实体平板的独立调试包冷启动通过。实际现场换址仍待联验。[解析顺序与真机启动证据](evidence/android-fixed-origin-resolution-20261129.json)
- `0.1.2` Android 签名候选包 `1000035` 与同源 Ubuntu 安装器由 `f4fee0ed` 构建。本机验证了项目签名、非调试 APK、完整下载摘要及 Ubuntu 安装器摘要。[构建与签名证据](evidence/release-0.1.2-android-ubuntu-build-20261129.json)
- `0.1.2` 同源 Windows 安装包已生成。本机校验了原始安装器摘要、三个组件共 194 个文件及正式载荷规则。Windows 安装包的控制程序与此前扫描通过的构建产物一致。安装、回滚和现场使用分别验收。[安装包与依赖核验](evidence/release-0.1.2-control-and-dependency-scan-20261129.json)
- `0.1.2` 原始安装器通过托管 Windows 静默安装、后台登录、SCM 与网关重启以及卸载保留数据。原生录音捕获 144,000 帧且目标队列零丢帧，系统默认音频设备保持。[托管安装验收](evidence/windows-hosted-install-f4fee0ed-20261129.json)
- `0.1.2-rc.1` 使用原始安装器的干净 Win11 补验通过首装、整机重启、三组件自动启动、录音自检及卸载保留数据。服务端切换 IPv4 后，两个 HTTPS 入口在 15.561 秒时已通过原 CA 校验，同一浏览器页面恢复到新地址并解码 45 帧、接收 97 个音频包。首次录音自检失败的具体判定项仍无法从其旧报告确定。[完整通过结果](evidence/windows11-rc1-lifecycle-f4fee0ed-20261129.json) · [首次失败记录](evidence/windows11-reboot-pcm-f4fee0ed-20261129.json)
- 后续源码 `3914f13f` 修正了 Windows WASAPI 对静音采集包的处理，按采样格式提供静音并保留已有采样格式和缓冲区上限。Win11 原生单元测试覆盖静音、普通数据及 I24 转换。同源 Windows、Ubuntu 和签名 Android APK `1000036` 均已构建并核验。Windows 安装器和 194 项载荷内容已匹配发布清单，两端控制程序的 Go 二进制扫描均未报告已知漏洞。[CPAL 二开清单](../third_party-manifests/cpal.json) · [安装包与依赖核验](evidence/release-0.1.2-control-and-dependency-scan-3914f13f-20261129.json)
- `3914f13f` 签名 Android 已从 `v0.1.1` 覆盖升级，原书签直接进入原生串流。真实应用收到当前控制者的键鼠输入，撤权后计数不再增长。前后台、系统拒绝录音和客户端断网恢复均通过。隔离 Ubuntu 实际换 IPv4 后，两路 HTTPS 在 5.779 秒时已沿用原 CA 恢复，Android 和 Web 使用原入口串流。[输入、权限与升级](evidence/android-input-3914f13f-20261129.json) · [实际换址](evidence/android-server-address-change-3914f13f-20261129.json)
- `3914f13f` 原始 Windows 安装器在托管环境通过静默安装、服务重启、录音自检和卸载保留数据。以现场同版 `53c7385a` 演练了真实端口冲突后的回滚及后续升级，原有配置、CA、固定观看链接和卸载记录均保留。[静默安装与录音](evidence/windows-hosted-install-3914f13f-20261129.json) · [定向升级与回滚](evidence/windows-hosted-maintenance-3914f13f-20261129.json)
- `3914f13f` 的 Win11 与签名 Android 联验从安卓播放混音器测得实际程序音，并验证授权麦克风到达 Windows 目标录音和 Web。撤权后录音端与 Web 停止收到麦克风，Web 程序声继续。[同源音频联验](evidence/windows-android-packaged-audio-3914f13f-20261129.json)
- 同一正式包也通过了 Web 控制者上行、Android 观众收听的验收。Web 麦克风同时到达 Windows 目标录音端和 Android 播放混音器，两端共用一个上游。撤权后两路麦克风降回背景水平，Android 程序声继续。验收使用官方 Android 模拟器和合成输入。[Web 到 Android 音频联验](evidence/web-microphone-android-3914f13f-20261129.json)
- `0.1.2` 的 Win11 换址测试中，两个 HTTPS 入口在 12.237 秒时已通过原 CA 校验，同一观看页在新地址解码 44 帧、接收 100 个音频包。该次卸载前服务归属读取超时，卸载已由同一安装包的独立生命周期验收补齐。该独立首装返回 `3010`，重启并登录渲染桌面后自动启动三个组件，原生录音获取 144,000 帧且目标队列零丢块，卸载保留数据。[Win11 实际换址](evidence/windows11-lan-scope-3914f13f-20261129.json) · [完整安装生命周期](evidence/windows11-release-3914f13f-20261129.json)
- `0.1.2` 签名候选包已通过隔离服务器真实 IPv4 切换。Android 使用普通 DNS，Web 使用 mDNS。原观看入口恢复到新地址，Android 保持同一连接和渲染实例，实收 691 帧视频和 1,878 个音频包。两个 HTTPS 入口沿用原 CA，现场 Windows 与实体平板的换址联验仍待执行。[候选换址证据](evidence/android-server-address-change-f4fee0ed-20261129.json)
- `0.1.2` 签名候选包已通过从 `v0.1.1` 覆盖安装、原书签恢复、Android 与 Web 向实际应用输入、控制权交接与撤销、前后台恢复、系统拒绝麦克风和断网恢复。Windows 与官方 Android 模拟器的同源联验同时验证了程序声、麦克风到目标应用录音及 Web，撤权后麦克风停止转发，程序声持续。[Android 联验](evidence/android-input-f4fee0ed-20261129.json) · [音频专项](evidence/windows-android-packaged-audio-f4fee0ed-20261129.json)
- `0.1.2` 用现场基线 `53c7385a` 在隔离 Windows 实测端口冲突回滚和解除冲突后的升级，保留原配置、CA、永久观看链接及卸载程序。现场本机尚未应用该版本。[定向维护验收](evidence/windows-hosted-maintenance-f4fee0ed-20261129.json)
- 托管 Windows 已用现场旧版 `53c7385a` 的原始安装包和正式版 `8bb57538` 的运行载荷完成定向升级演练。模拟旧版使用 Windows 机器证书库的信任条件后，真实端口冲突触发回滚，旧服务、录音策略和永久观看链接恢复。移除冲突后升级通过，原配置、证书和卸载程序保留，测试 CA 已清除。现场仍运行旧版，待执行实际升级及平板换址联验。[升级和回滚证据](evidence/windows-field-baseline-maintenance-53c7385a-to-8bb57538-20261129.json)
- 最新维护工具会在服务预检前拒绝并发操作。用相同旧版与正式载荷演练时，已验证并发拒绝、真实冲突后恢复及正常升级。较早一轮恢复旧音频策略时收到 `3010`，未取得重启后就绪证据。维护报告已区分文件恢复和服务就绪待确认。[并发和重启边界证据](evidence/windows-maintenance-concurrency-20261129.json)
- Windows 维护工具已用正式发布摘要验证全部载荷，并在受保护的暂存区再次校验后运行候选组件。托管 Windows 用现场旧版和 `v0.1.1` 原始产物通过了错误摘要拒绝、预检保持原进程、真实端口冲突回滚及正式应用。原配置、CA、永久链接和卸载器保留。本机完成了候选载荷和安装目录权限的只读核对。[维护信任验收](evidence/windows-maintenance-release-authentication-20261129.json)
- 正式 0.1.1 已具备同一安装包的独立 Win11 生命周期及换址证据。现场仍需完成 Windows 原位更新和实体平板在该主机换址后的媒体恢复。安装返回 `3010` 时需核对重启后的服务和音频准备。[Win11 安装生命周期](evidence/windows11-release-8bb57538-20261128.json) · [独立换址结果](evidence/windows11-lan-scope-8bb57538-20261128.json) · [旧版 3010 证据](evidence/windows-installer-restart-954a1e6e-20261120.json)
- Win11 主机换 IP 后，远端还需通过可达的固定主机名或新 IP 访问。固定主机名取决于现场 DNS/mDNS 和实际路由。独立 Linux 与本机 Web 的换址证据分别覆盖上述范围。实体设备跨网络恢复还需现场核对。
- 用户已接受原版本 20 客户端四小时稳定性与既有真人语音证据。本轮范围为 Win11 和 Android，Android 模拟器联验和实体平板的证据分别归档。[真人语音证据](evidence/human-voice-installed-20261105.json)
- 7×24 是资源设计目标。当前新版本尚无服务端、Web、Android 的完整 168 小时联合观测。Windows 原位升级的完整整机验收覆盖 `v0.1.3 → v0.1.4`。多应用并行隔离与独立安全评估仍待专项验证。[升级验收](evidence/windows11-upgrade-9e98d98c-20261130.json) · [运行资源与释放](runtime-resources.md)
