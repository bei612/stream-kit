# 发布与部署基线

核对日期 2026-12-05。版本以实际运行进程、GitHub Release 和构建清单各自的源码标识为准。部署方法见 [Windows 安装](../deploy/windows/README.md)、[Ubuntu 安装](../deploy/linux/README.md)和[局域网地址与证书](lan-address-configuration.md)。

## 当前版本

| 对象 | 版本 | 核验结果 |
| --- | --- | --- |
| 公开正式版 | [v0.1.13](https://github.com/bei612/stream-kit/releases/tag/v0.1.13)，`b9251ee2` | 已核对 14 个公开附件的摘要，并匿名下载 Windows、Ubuntu 安装器和 Android APK（`1000052`）逐一验证。[下载核验](evidence/release-0.1.13-20261202.json) · [发布验收](evidence/windows11-android-release-0.1.13.json) |
| 上一正式版 | [v0.1.9](https://github.com/bei612/stream-kit/releases/tag/v0.1.9)，`a830e5da` | [公开下载核验](evidence/release-0.1.9-20261130.json) |
| 0.1.14 公开候选版 | [v0.1.14-rc.1](https://github.com/bei612/stream-kit/releases/tag/v0.1.14-rc.1)，`ce1c7c5b` | 已核对 14 个发布附件的摘要，匿名下载 Windows、Ubuntu 安装器和 Android APK 后逐一比对通过。[候选版验收](evidence/exhibition-candidate-0.1.14-rc.1.json) |
| 本机 Windows | `v0.1.13`，`b9251ee2` | 已原位升级，安装器报告无需重启。管理服务运行且开机自启，Sunshine 和媒体网关均在运行。运行提交号、安装清单摘要与正式版一致。升级前后的三项应用配置及三条永久观看链接摘要逐一匹配。[本机安装核验](evidence/windows11-field-upgrade-0.1.13-20261203.json) |
| 本机 Android 平板 | `0.1.14` 签名候选，`1000053`，`ce1c7c5b` | ERAZER M10 4G 已原位升级，回读 APK 摘要与签名构建一致，UID 和系统录音授权保留。USB 和已配对的无线 TLS 调试均可执行命令。平板打开现场 Example 后，Windows 0.1.13 观测到编码与订阅，已恢复原书签。自动控制、自动开麦需要同版本服务端。[平板安装与兼容核验](evidence/android-field-install-0.1.14-20261205.json) |
| 大屏 Ubuntu 主机 | 已安装 Ubuntu 现场修订候选 `0.1.14`，`78aefaf2` | 同一批已核验的 Sunshine、媒体网关和主控已原位部署。开机自启已启用，原固定观看入口、部署 CA 和 SHARP 投影配置保留。冷启动仍待已确认的维护窗口。 |
| 大屏配套新 Pad | `v0.1.13`，`1000052` | Lenovo TB335FC 已通过 USB 安装并启动正式应用。回读安装 APK 的 SHA-256 为 `8487892dd4d5dfafedf49315b23e38c8c268114a80f236a4c8f9d4fd413605ba`，与 Release 一致。Ubuntu 部署 CA 已在 Android 用户可信凭据中核实，Pad 已通过可信 HTTPS 加入 Ubuntu 的共享串流。 |

`0.1.14` 候选已在签名 Android 客户端与真实渲染运行时验证展厅平板一次绑定。冷启动后打开已保存书签，服务端确认新连接独占控制并发送麦克风，客户端播放静音，第二个 Web 客户端保持观看。此项使用官方模拟器和隔离部署；现场 Windows 仍需升级并绑定实体平板。[展厅平板验收](evidence/exhibition-tablet-0.1.14-20261205.json)

正式 tag 锁定产物的源代码。后续文档或验收工具提交可更新 `main`，安装器与 APK 的源码标识、签名和 SHA-256 取自对应发布清单。

## 设备启动偏好候选

Ubuntu 集成最新 `main` 的展厅平板绑定。管理员可命名已绑定设备，分别保存下次自动获得控制时的开麦、本机静音偏好。隔离部署使用实际主控与 SQLite，已通过 Playwright CLI 核对旧绑定迁移、离线配置、移动布局、保存后刷新和过期草稿保护。该次浏览器核验使用临时设备记录，尚未验证本批 APK 的实体 Android 开麦和静音。公开正式版及上表现场安装版本继续以已核验的发布与设备回读为准。

提交 `3a60ec97` 的 Ubuntu 安装包构建及 Android 调试 APK 构建通过。Ubuntu CI 预览安装包已下载，ZIP、安装器、Debian 负载及三组件清单均通过摘要和源码身份校验。已用旁路目录初始化，并核对现有运行配置。[Ubuntu 构建](https://github.com/bei612/stream-kit/actions/runs/47522265080) · [Android 构建](https://github.com/bei612/stream-kit/actions/runs/47522265169)

使用同一 Ubuntu 预览包的只读程序目录和运行数据副本启动独立 Example。实体 Lenovo Pad 沿用正式 `v0.1.13` APK，与 Web 共享同一串流及各自原连接。Playwright CLI 约 `95 s` 的观察中十二次采样均为 `1920×1080`，首末采样间新增 `2,619` 解码帧，丢帧未增加。已停止预览服务、恢复 Ubuntu 正式版 `b9251ee2`，并确认 Pad 用原书签重连大屏。随后正式版 Sunshine 在同一采音回调地址再次崩溃。预览运行结果覆盖独立 Example 的共享观看。正式版持续观看、Pad 实际语音问答及整机冷启动仍待验收。[预览包实机证据](evidence/ubuntu-preview-3a60ec97-physical-example-20261205.json)

同一 Ubuntu 预览包随后用现有数字人大屏复验。正式版 Pad 与 Web 进入同一串流，Web 实解码 `1920×1080`。正式 Pad 的长按、松手、专用录音输入打开与关闭、麦克风撤权均得到确认。校准问句经 Pad 扬声器和实体麦克风回传，Ubuntu 录音仅约 `−61.94 dBFS`，独立转写为空，大屏与 Pad 均无已验证的播报。处理窗口内，另发的同机 ASR 请求匹配完整问句，TTS 在 `113 ms` 返回首段音频。录音源修订 APK 对照确认选用 `VOICE_RECOGNITION`，该次大屏未打开录音输入。已卸载调试 APK、恢复 Ubuntu 正式服务并重新打开 Pad 的原书签。[大屏语音分段验证](evidence/ubuntu-preview-3a60ec97-exhibit-voice-20261205.json)

## 本机 Windows

| 项目 | 当前部署 |
| --- | --- |
| 管理入口 | 本机 `https://127.0.0.1:9000/login`；现场固定主机名 `https://volcengine.local:9000/login` |
| 服务 | `StreamKitOrchestrator` 由 Windows 开机自动启动。指定渲染用户登录后，主控启动 Sunshine 和媒体网关 |
| 程序 / 数据 | `C:\Program Files\StreamKit` / `C:\ProgramData\StreamKit` |
| 媒体入口 | 媒体网关 HTTPS 8080，内部 Sunshine 48989 和 48990 |

11 月 27 日，现场 Windows 从旧 WLAN 地址切至当前地址，原 CA 下的两路 HTTPS 及同机 Example 恢复。同一轮的浏览器 UDP 使用虚拟网卡，实体平板当时无法直连。平板现已重新加入主机所在的 Wi-Fi，并验证固定主机名和两路 HTTPS。现场新版 Windows 实际换址后的跨设备媒体恢复仍待验收。[历史现场换址](evidence/windows11-reboot-and-lan-53c7385a-20261127.json) · [当前平板直连](evidence/windows11-tablet-current-lan-0.1.6-20261130.json)

旧版现场已用实体平板、真实浏览器和同一 Example 验证共享媒体、控制权交接、目标操作与麦克风。固定主机名在此前的签名 APK 上也实际启动过串流。上述记录保留各自版本。[旧版音视频和控制](evidence/windows11-android-joint-53c7385a.json) · [固定链接真机串流](evidence/windows11-tablet-fixed-origin-8bb57538-20261129.json)

## 大屏 Ubuntu 主机

Ubuntu 24.04 amd64 已安装到 `/opt/stream-kit`，数据目录为渲染用户的 `~/.local/share/stream-kit/runtime`。管理端、网关和 WebRTC UDP 使用独立展厅网络访问规则。临时试运行使用独立的 `1920×1080` Xvfb/Openbox 显示、沙箱 Chromium profile 和本机专用音频服务。原 GDM 留在原会话，宿主 PipeWire 默认端点未改变。NVIDIA 无输出 Xorg 能渲染，但没有 Sunshine 启动所需的 RandR 输出；并行 Xorg 的模拟输出未获驱动显示控制权。试运行使用软件显示和硬件编码。大屏在默认 Chromium 图形模式下未能创建 WebGL 上下文。试运行的大屏应用显式选用 ANGLE SwiftShader 后，3D 地图和数字人角色在 Pad、Web 上均可见，串流继续使用 NVIDIA H.264。

2026-12-04 使用正式版与实体 Lenovo Pad 复验。通过 Playwright CLI 检查实际管理端并保存桌面与移动截图。独立 Example 在 Web 与 Pad 共享，Web 实解码 `1920×1080`，Pad 播放流测得 `997 Hz` 程序音。Pad 点击送达 Example，控制权移交给 Web 后，旧 Pad 点击被拒，Web 的点击和按键送达。直接使用 Pad 应用内「发送按键」发出的 Tab 使 Example 按键计数增加一次，撤权后按钮禁用，计数保持不变。

结束 Example 后，旧会话结束并清空连接，原链接创建新会话，Web 恢复 1080p，Pad 以观看者接入。独立 Example 复验时，关闭 Pad Wi-Fi `24 s` 后旧控制者不在在线连接列表内，重新开启 Wi-Fi 约 `10 s` 后，原客户端恢复实际画面并显示为观看者，连续三次采样均见画面。早前大屏重新接入曾出现媒体重试。另已关闭并恢复 Stream Kit 与专用显示、音频服务，Web 从原链接重新解码 1080p，Pad 实际恢复大屏。演练前后的 GDM 启动时间、宿主默认音频端点和 ASR/TTS 容器启动时间均一致。整机开机恢复另行验收。

Ubuntu 的固定观看入口已设为 `ubuntu-server.local`。沿用原部署 CA 和应用观看密钥，两路 HTTPS 均验证固定名称。实体 Pad 关闭并重新打开 App 后，直接点已保存的应用，约 `13 s` 恢复实际大屏画面，仍为观看者。首次验收使用 WLAN。后续同子网有线切换见下文，更换子网后的名称解析、媒体连通与整机开机仍待现场验收。

大屏串流期间，以一段合成问句并发请求同机 ASR 与 TTS。ASR 在约 `1.68 s` 返回并识别出「共享工位」，TTS 在约 `91 ms` 返回首段有效音频。相关容器均持续运行。后续多轮并载结果见下文。合成问句送入独立的 Ubuntu 录音端点后，实际大屏显示回答并播报。实体 Pad 通过 Android「仅本次」录音许可开启麦克风，自身扬声器播放的两段校准音经物理麦克风回传至同一录音端点。撤权后 Android 投影为观看者，录音端点回到测量底噪，未保留录音。

Pad 在「点击并拖动」模式下静止按住 `2.6 s`，大屏录音只短暂打开。切到「本地光标」后，Pad 触屏能持续按住数字人，并打开大屏的目标录音端点。Pad 扬声器回放合成问句的联验测到麦克风回传，未测到大屏回答。正式版在语音联验及观看期间多次在应用独立采音回调中崩溃。控制服务约 `5 s` 后拉起 Sunshine，旧串流结束。早期重连需要在独立虚拟显示上关闭遗留窗口。启用试运行启动器后，故障中的旧 Chromium 自行退出，原观看链接重新打开后 Web 实解码 1080p，Pad 以观看者恢复大屏。现场于 23:38 再次记录同一 Sunshine 崩溃位置。Pad 随后从已保存的应用重新进入，23:49 的设备截图确认大屏和数字人均可见，麦克风未开启。

`ubuntu` 候选 `5fc5363e` 在断开 PulseAudio 录音流前解绑读取回调。本机以 AddressSanitizer 运行独立 PulseAudio 和 Xvfb，7 项音频与窗口归属测试通过，覆盖采音暂停后重新打开、排除同一音频输出上的其他程序、撤销后的释放。GitHub Actions 已成功构建候选包并通过安装初始化检查。本机从同一提交独立构建了 Ubuntu 现场候选。安装器 SHA-256 为 `7392f1d366ec35fb65e59fcb7fa658427fcf4ecfde27d16700929c30ac2baed0`。通过三组件清单、安装初始化、配置校验和数据保留检查。系统正式安装仍是 `v0.1.13`。候选在隔离挂载和 SQLite 一致快照上启动。清理占用专用显示和浏览器配置目录的遗留试运行窗口后，Web 与实体 Pad 使用原链接加入同一大屏会话，Web 实解码 `1920×1080`，Sunshine 使用 NVIDIA H.264，Pad 以观看者接入。候选再次启动复验时，Pad 恢复连接的请求在提交 SQLite WAL 时长时间停在 `fsync`，会话管理锁及数据库连接被占用，健康和应用注册请求超时。该轮未看到同类 Sunshine 崩溃。已停止候选并恢复已安装的正式版。管理端健康返回 HTTP 200，Web 从原链接解码 `1920×1080`，Pad 的实机截图再次确认大屏和数字人可见。12 月 5 日在磁盘负载回落后再次验证同一候选。独立 Example 的 Web 实解码 `1920×1080`，实体 Pad 加入同一会话。Pad 开麦后在 Ubuntu 专用目标测到 `997 Hz` 分量，撤权后降至测量下限，Pad 恢复观看者。使用保存的固定入口冷启动在候选上再次成功。串流期间的独立 ASR/TTS 并载复测识别出「共享工位」，TTS 约 `128 ms` 返回首段有效音频。在这轮候选运行窗口未检出同类 Sunshine 崩溃。

随后在同一候选的独立 PulseAudio 中观察到单个 Sunshine 客户端遗留超过 200 个应用录音流。PulseAudio 在录音流建立完成前会拒绝断开请求。提交 `884ec67e` 在撤除回调后继续持有该录音流，待其建立后发起断开，并限制活动与待回收流的合计数量。以同一组实测卡顿和恢复执行对照，旧实现留下 5 个应用录音流，修复后通过流数量上限检查和 7 项 AddressSanitizer 原生测试。该提交已完成 Ubuntu 候选构建和安装初始化检查，安装器 SHA-256 为 `99364bfb28258e521006192252423e199c44cde4419c2defed3659a1a82da82c`。Web 与实体 Pad 在隔离现场共享大屏时，对 Sunshine 施加 20 次短暂停顿，应用录音流从开始到恢复均为 2 个，两端保留同一会话，Web 恢复后实解码 `1920×1080`。

大屏专用 Chromium 的麦克风授权已保存。试运行启动器已增加服务停止信号清理，并通过受控进程退出测试。现场能测到 Pad 开麦和按住动作到达 Ubuntu。浏览器诊断确认数字人媒体连接就绪后才启用按住说话控件。在调整录音目标前的候选联验中，Pad 开麦可用，大屏未打开目标录音。

同日继续用 `884ec67e` 追踪大屏语音。新会话以默认的上游麦克风模式建立，前一会话的 Ubuntu 专用目标不会继承。联验在当前会话指定 Ubuntu PulseAudio 虚拟端点，并在大屏专用浏览器选择 `StreamKit-Microphone`。录音权限、按住进入聆听和松开提交均得到浏览器事件确认。实体 Pad 的自身扬声器回放经物理麦克风，Ubuntu 目标端点测得约 `−18 dBFS`。临时提高该会话增益后测得约 `−9 dBFS`，浏览器中也有能量，但大屏没有回复。独立 ASR 对平板自身扬声器回灌的录音未识别出「共享工位」，放慢及重复回放也没有返回有效文本。对照问句直接送进同一 Ubuntu 专用端点时，大屏返回了有效播报，节目声峰值约 `−25 dBFS`。对照结果仅覆盖专用端点至数字人的路径。Pad 回声消除与噪声抑制已恢复，测试录音未保存。临时浏览器诊断已停止，现场恢复已安装的 `v0.1.13`。完整语音问答待实机验收。

补做了 Pad 自身录音与独立声源的声学对照。绕开串流链路，通过 USB 分别获取 Pad 的原始麦克风和通话模式录音。Pad 自身扬声器播放的同一合成问句，在这两种录音中均未被独立 ASR 匹配，即使对照原音可以识别。宿主空闲的 SHARP HDMI 端点成功接收两段校准音，但 Pad 原始录音未可靠检测到这两段音，当前布置下它尚不能作为独立测试声源。测试只使用短时生成的素材，原始录音未保存，宿主默认音频和 Pad 应用配置均未修改。

用校准后的问句复测，独立 Pad 原始录音可以让 ASR 匹配「共享工位」。语音识别源的录音经电平归一化后也能匹配，通话源未匹配。检查锁定的 WebRTC SDK 确认其默认录音源为 Android 通话模式。`0345f4a7` 让 Android 在三项麦克风处理均关闭时，根据系统能力使用原始录音源或语音识别源。GitHub CI 单测和调试包构建通过，旁路安装的 APK 摘要为 `4b025286806873eef47435b9d94a934be320c1339d8983989b4751cda33c76ee`。

实体 Lenovo Pad 的活动录音报告确认该调试版选择 `VOICE_RECOGNITION`，Chromium 同时打开 Ubuntu 专用录音设备。实机经扬声器和 Pad 麦克风播放问句时，目标录音约 `−19.7 dBFS`，独立 ASR 未匹配问句，大屏无播报，撤权后麦克风停止。并行读取 Pad 播放数据的另一次对照证实播放数据可识别，但当次 Ubuntu 麦克风测量落在底噪，不能据此确认录音与播放并行时的语音质量。测试录音未保存，现场已恢复正式版并移除调试 APK。完整 Pad 问答仍待验收。[Android 候选构建](https://github.com/bei612/stream-kit/actions/runs/47484188858)

另用 Ubuntu 内置模拟输出作为独立声源，在原硬件音量下通过 USB 读取 Pad 的物理麦克风。问句录音的最高分段电平约 `−64 dBFS`，比底噪高约 `1.4 dB`，原始和归一化录音均未匹配关键词。该声源在当前摆放下无法提供可识别的问句。宿主和 Pad 的音量及设备设置均保持原值，测试录音仅用于即时分析。

用正式版 `b9251ee2` 和独立 Example 做 Web 麦克风对照。将同一句校准音频通过临时 PulseAudio 输入送入真实 Chromium 录音，经过 WebRTC、网关解码与管理授权后，从 Ubuntu 专用录音端点读取。控制者获权时录音峰值约 `−11.7 dBFS`，实际 ASR 在约 `1.53 s` 匹配「共享工位」。撤权后再次送入同一问句，录音降至测量下限。此证据覆盖 Web 客户端以及 Ubuntu 端共有的录音链路，Pad 的实际问答仍待验证。临时服务、设备和网络已清理，未保存录音。

随后在同一实体 Pad 上使用相同的声学问句和四段标记音做录音源对照。USB 读取原始麦克风时识别到四段标记音，ASR 匹配问句；独立通话录音只确认两段标记音，正式 Pad 客户端到 Ubuntu 只确认一段，两条通话录音均未匹配问句。旁路安装 `0345f4a7` 后关闭三项麦克风处理，Android 活动录音报告选用 `VOICE_RECOGNITION`。独立 USB 对照与候选客户端到正式版 Ubuntu 均保留四段标记音，原始录音均能被 ASR 匹配；Ubuntu 虚拟输出监视端和专用录音端的测量一致。首次大屏复测中，按住说话后未观察到 Chromium 打开目标录音端点。该轮测试已撤权、还原会话音频设置并恢复正式 Pad 观看，仅保留汇总指标。

后续在同一真实大屏定位了录音端点问题。Playwright CLI 使用当前部署 CA 访问，Chromium 使用默认输入报 `NotReadableError`，显式选择 `StreamKit-Microphone` 时录音正常。Stream Kit 私有 PulseAudio 当时把节目声监听端设为默认输入。临时把该私有进程的默认输入设为专用麦克风后，Chromium 默认录音恢复，现有大屏在按住数字人后约 `1.0 s` 打开录音。宿主默认录音源保持原值。

在上述临时配置下，用候选 Pad 的扬声器和实体麦克风播放两段校准问句，测试程序在 Ubuntu 专用屏上按住现有大屏的说话控件。Ubuntu 专用录音端点的两条录音均能被独立 ASR 识别，松开约 `6.53 s` 和 `5.96 s` 后，在大屏节目声中分别测到两次播报，Pad 实际画面也显示了大屏的兜底答复。当前发布布局里的「共享工位数」是静态文字卡，语音查询返回没有可回答的指标。该轮改问绑定数据的「当前在驻企业数」时，首次实机录音未识别出问句，复测未观察到大屏打开录音。测试结束后已还原 Stream Kit 私有音频默认源，卸载旁路调试包，并恢复正式 Pad 和原会话音频设置。

现场已应用并保存私有录音默认源修正。渲染用户的 `stream-kit.service.d/private-voice-source.conf` 在原有 `prepare-audio` 后运行，只有当前私有 PulseAudio 套接字匹配时才选用 `stream_kit_microphone_capture`。用相同的 systemd 启动命令核验了匹配和不匹配两个分支，并在不重启正式服务的情况下应用了私有默认源。现有大屏按住说话约 `4.74 s` 后打开专用输入，松开后关闭。Playwright CLI 在修正后实解码大屏 `1920×1080`，与正式 Pad 同处原串流会话，已保存现场截图。宿主的默认录音和播放、私有节目输出，以及 Stream Kit、虚拟屏和 GDM 的进程均保持原状态。该配置沿用当前现场私有服务，整机开机及登录前恢复仍待维护窗口。

在已应用的配置下，对同一问句同步核对了大屏节目声、Pad 的 Android 播放数据和 Web 实际接收的音轨。候选 Pad `0345f4a7` 的物理麦克风送入可识别问句，松开说话约 `6.3 s` 后，大屏与 Pad 的录音均转写为「此展厅没有可以回答这个问题的指标」。三端回答时间窗内分别测到 `55`、`53`、`54` 个有效 50 毫秒窗，峰值约 `−20.7`、`−20.7`、`−21.5 dBFS`。Pad 播放取证在麦克风撤权后开始，覆盖整个回答时段。正式 Pad `v0.1.13` 的同句测试使用 Android 通话录音源，Ubuntu 端录到信号但 ASR 未识别，大屏和 Pad 均无答复。候选 Pad 的在驻企业数测试中，Ubuntu 目标录音落在测量下限，仍无具体读数的验收结果。已卸载候选包并以原会话恢复正式 Pad 观看，音量和会话音频设置均已还原。仅保留取证摘要和截图。

正式版的数字人大屏已通过数据绑定问句对照。实体 Pad 保持观看，将经 ASR 确认的「当前入驻企业有多少家」直接送入 Ubuntu 专用录音端点。真实大屏打开录音，松开约 `9.9 s` 后开始播报，语音与屏幕均确认查询返回五条记录，表格的在驻企业数与页面指标一致。随后以同一句测试实体 Pad 的正式 APK。Android 仍使用 `VOICE_COMMUNICATION`，大屏打开专用录音输入，但问句期间录音约 `−50 dBFS`，音量归一化后仍未转写，大屏和 Pad 均无答复。已确认麦克风撤权并还原会话音频设置，测试仅保留摘要和截图。正式版 Pad 的实际语音问答仍未通过。

同一正式 Ubuntu 服务、同一实体 Pad 和同一句问话下，旁路安装的 Android 候选 `0345f4a7` 关闭三项麦克风处理后实际选用 `VOICE_RECOGNITION`。合成问句经 Pad 扬声器和物理麦克风送达 Ubuntu 专用录音端点，ASR 转写出完整问句。测试程序在专用虚拟屏触发大屏的按住说话控件。松开约 `7.8 s` 后，大屏播报返回五条记录，Pad 屏幕展示在驻企业数结果表，Pad 实际播放数据与大屏节目声均转写到这句播报。Pad 开麦投影、撤权和音量还原均已核对。已卸载候选 APK，恢复正式 Pad 以观看者进入，现场保留取证摘要和截图。该轮通过的是候选 Android 的物理麦克风、数据查询及回放，正式 APK 的语音验收仍缺项。

随后在同一候选 Pad 的「本地光标」模式，通过 ADB 注入真实设备触摸事件，直接使用 Pad 串流输入按住及松开大屏的说话控件。Ubuntu 确认鼠标按钮保持、专用录音打开、问句经 Pad 物理麦克风回传、松开后录音关闭和麦克风撤权。独立 ASR 能转写 Ubuntu 端捕获的完整问句。在说话期间及松手后各并发发起一轮独立 ASR/TTS，两次转写分别约 `2.76 s`、`2.56 s`，TTS 首段分别为 `153 ms`、`227 ms`。该轮大屏没有查询结果或播报。对应的线上代理日志包含两条 `voice-input` HTTP 200，未出现已成功回答轮次中可见的 `query-access` 请求。这一轮验证了触摸、录音、撤权及独立并载结果，Pad 触摸触发后在并载下稳定返回数据仍需复验。

随后使用同一候选 APK、同一实体 Pad 和同一问句做触摸基线。通过 Pad「本地光标」按住以及松开，且不另发 ASR/TTS 并发请求。Ubuntu 收到完整问句，松手约 `5.3 s` 后大屏开始回答。Pad 实际显示在驻企业数查询结果表，Pad 播放数据与大屏节目声均转写到查询返回五条记录。已记录触摸持续、松手和撤权，保留结果截图，未留存录音。该轮验证了候选 Pad 从触摸到实际回放的完整链路。

沿用基线的长按时长再次并载。独立 ASR 两次均完成转写，TTS 首段分别为 `131 ms`、`225 ms`，该轮 Ubuntu 目标录音的问句采样窗落至测量下限，大屏未回复。系统日志显示松手时刻恰逢现场另一次 `systemctl restart display-manager`。Stream Kit 验收脚本只操作独立虚拟屏、Pad 和项目会话。GDM 与宿主音频默认端点发生切换，Stream Kit 主控、独立 `:90` 显示、私有音频服务、当前 Sunshine 进程和 ASR/TTS 容器均保持原进程或启动时间。随后用原 CA 通过 Playwright CLI 实解码 Web `1920×1080`，并核对正式 Pad 同会话观看且麦克风关闭，两端均保存现场截图。并载复测涉及不同的录音结果和一次现场显示管理器切换，现有证据不足以将没有回答归因于 ASR/TTS 并载。整机冷启动仍待已确认的维护窗口。

随后将两轮独立 ASR/TTS 分别安排在大屏处理问句和播报答案阶段。候选 Pad 走相同的触摸长按、物理麦克风及撤权路径，Ubuntu 收到完整问句。松手约 `7.6 s` 后大屏开始播报，Pad 显示查询结果表，Pad 播放和大屏节目声均识别出查询返回五条记录。两轮独立 ASR 约 `4.25 s` 和 `3.92 s`，TTS 首段约 `4.38 s` 和 `110 ms`。已恢复正式 Pad 观看，保留截图和指标摘要。该轮通过了候选版实际答复处理及播报阶段的同机并载，录音阶段并载的稳定性和正式 APK 的实际问答仍需验收。

GDM 切换后再次校准独立声源。空闲的 SHARP HDMI 恢复可用后，以当前音量通过其 PipeWire 输出播放两个带固定时间间隔的校准音与同一合成问句。宿主 HDMI 监听端测到两个标记，实体 Pad 原始麦克风未测到对应时间间隔或可区分的标记强度。模拟输出空闲后也按相同方法复测，Pad 原始麦克风测到两个标记，峰值约 `−68 dBFS` 和 `−75 dBFS`，ASR 未匹配问句。两次均保留宿主默认输出、端点音量和静音状态，仅留测量摘要。正式版仍需要能被 Pad 可靠拾取的独立声源，才能判断自身扬声器联验结果会否出现在日常说话中。

切回已安装的正式版后，Web 初次解码 `1920×1080`。后续 Pad 再次出现连接弹框，期间先发生过固定名称解析失败。随后在主机无线接口捕获到 Pad 的名称请求及正确的 IPv4 应答，Pad 再次解析成功，并完成管理端的 TLS 握手。此时从 Pad、Ubuntu 局域网地址和本机回环分别请求观看入口仍超时，本机健康检查也超时。运行中的正式版管理进程正在对 `orchestrator.db-wal` 执行 `fsync`，线程阻塞在 XFS 日志提交。该故障也曾出现在候选的持久化提交上。健康检查一度恢复到 HTTP 200，Playwright 再次观察到 Web 实解码 `1920×1080` 且帧持续增长，管理端看到 Pad 以观看者入场，但设备仍显示连接弹框。数分钟后健康检查再次超时。现场稳定重连、固定名称与整机换址仍需验收。

后续采样中，同一块 NVMe 上的其他进程也出现 I/O 等待。高负载采样的写请求平均延迟约为 `0.46–0.86 s`。09:55 随后的七秒进程采样中，`containerd` 平均写入约 `171 MiB/s`，Stream Kit 管理进程约 `8.5 KiB/s`。数字人 `dh-admin-gpu:rev-f8a2c1f1-stage` 在 09:55:56 打标签，相关暂存镜像和容器在 09:56 至 09:57 连续更新，与该次写入峰值时间吻合。未取得逐文件写入证据。负载回落后正式版健康检查再次返回 HTTP 200，Pad 两次实机截图可见变化中的大屏画面，连接弹框已消失。稳定性缺项仍保留。

`ubuntu` 源码提交 `4d41bf4e` 增加应用默认音频目标。Go 全套测试、管理前端构建与 lint 通过。隔离联验以实际管理服务保存目标，核对刷新取回、临时修改和旧连接返回 HTTP 410。GitHub CI 安装器已下载并按 GitHub 公布的 ZIP 摘要、安装器清单和三组件清单核验。安装器 SHA-256 为 `d22f3bc577856e67ed780c8c1e8ee9bcde682440b9989a6358759544765ea211`。

使用同一 CI 安装包的只读程序目录和正式数据的一致 SQLite 副本，现场 Web 与实体 Pad 分别通过独立 Example 和数字人大屏的共享观看。两项 Web 均实解码 `1920×1080`，Sunshine 使用 `h264_nvenc`，Pad 大屏连续截图有内容变化。应用结束后旧连接清空，使用原 `ubuntu-server.local` 链接进入新会话时继承专用目标，Pad 保持观看者。实机开麦时专用端点测到校准分量，撤权后降至测量下限。大屏串流期间并发探测的 ASR 约 `1.53 s` 匹配预期关键词，TTS 约 `90 ms` 返回首段音频。Playwright CLI 保存了大屏实际串流与后台桌面、手机版截图。试运行结束后恢复已安装的 `v0.1.13`。Pad 实际语音问答、持续稳定性及整机重启与真实换网仍待验收。[Ubuntu 候选构建](https://github.com/bei612/stream-kit/actions/runs/47465397036)

同机负载专项核查中，NVMe 的写入延迟已随负载回落，仍有短时尖峰。11:23 采样的宿主内存可用约 `12 GiB`，交换空间占用约 `7.9 / 8 GiB`，随后的采样没有观察到持续换入换出。RTX 3090 显存约 `22.2 / 24 GiB`，GPU 即时利用率为 `3%`。10:41 的内核记录显示数字人大屏 ClickHouse 触发该容器自身约 `1.5 GiB` 的内存上限，容器已自动恢复运行。

正式版之后完成约 `267 s` 的现场并载观察。实体 Pad 与 Web 在同一大屏会话中观看，Web 持续解码 `1920×1080`。12 轮间隔并发的 ASR 均匹配预期关键词，时延 `1.94–2.18 s`，TTS 首段 `108–353 ms`。相关容器的启动时间和重启计数一致。该轮磁盘压力较低。

后续实际宿主负载升高期间，正式版的 Web 与实体 Pad 继续共享观看。连续 `18.23 s` 内，Web 的 `1920×1080` 视频计数增加 `1,062` 帧，丢帧增加 `4`，各采样段均有新增帧。该时段 NVMe 的单秒平均写延迟最高约 `1.17 s`。一轮并发请求中，ASR 在 `1.94 s` 匹配预期关键词，TTS 首段约 `209 ms`。同次自然拥塞中，健康接口曾超过 `7 s` 超时，本机另一次请求在约 `3 ms` 完成 TLS 握手后至 `6.62 s` 才收到响应。另一组并行采样中，登录页和组件状态耗时 `5 ms`、`16 ms`，读取应用数据库的健康和应用列表接口耗时 `365 ms`、`619 ms`。该轮未主动增加磁盘压力，保留了真实部署的 Web 和 Pad 截图。

对正式主控进程的 SQLite 文件描述符做了只读内核跟踪，并用同一单调时钟对齐接口请求。一次 WAL 同步写入持续 `19.76 s`，健康接口和应用列表各自的 `7.5 s` 超时均完全落在该次同步写入内；同组登录页和组件状态仍在约 `1.5–3.2 ms` 返回。随后一次健康请求耗时 `3.14 s`，与另一次 `3.09 s` 的 WAL 同步写入重合。正式版读写共用一个 SQLite 连接，磁盘同步占用连接时，读应用数据库的管理请求会排队。跟踪结束后确认正式服务和 Pad 观看仍在线；这一轮没有修改数据库和存储配置。

另一次在正式版实际大屏上关闭并重新打开 Pad App，直接点击已保存的应用，约 `8.7 s` 恢复同一串流代次的观看。等待期间本机捕获到六次主控 WAL 同步，最长约 `340 ms`，登录页在 `63 ms` 内返回，健康接口仍有一次超过 `6 s` 超时。本轮的时长不足以将该次健康超时归到已捕获的同步写入。此前服务重启的慢轮次里，原生组件就绪至管理服务打开串流入口约 `39 s`，打开后约 `8 s` 提交首帧。

上述快速恢复后同一现场又出现周期性重连。Sunshine 仍在运行，但原生连接多次结束和重建，Orchestrator 同时记录网关连续多次返回 `HTTP 400`。现场同一时段从 Ubuntu 到 Pad 及网关的 ICMP 探测均有回应，局域网管理 HTTPS 正常。Ubuntu 直接访问百度和 GitHub 的公网 HTTPS 一度均超时，随后复测都返回 `200`。在没有其他观看者或控制者时，结束旧会话，Pad 用原书签约 `11.2 s` 恢复画面。持续约 `61.5 s` 的六次采样中，Pad 界面保持观看，媒体上游有两次采样显示未活动，最后两次恢复活动。局域网管理可达与流媒体连续性已分别核对，暂未获得光猫重启时刻与各次媒体中断的精确对齐证据。

源码复现发现，发布器在等待会话快照前就为媒体授权状态开始计算 `10 s` 有效期。会话持久化锁未释放时，等待会消耗这段有效期，网关可能拒绝到达时已过期的状态。`ubuntu` 源码已将签发时间放在取得已提交快照之后，回归测试验证旧实现提前签发以及新实现保留完整的有效期和已提交的会话版本。现场正式包仍为 `b9251ee2`，该修订尚未发布或安装。服务重启慢轮次中的 HTTP 400 与此机制相符，其具体原因缺少网关响应细节，仍待核实。

接入有线后，Ubuntu 默认出口切至 `enp128s31f6`，地址 `192.168.0.143`。UFW 未启用。现场的 `stream-kit-lan-firewall.service` 加载独立的 `inet stream_kit_lan` 规则，只限制管理及信令 TCP `9000`、`8080` 和媒体 UDP `26100–26163`。有线切换时的旧规则将访问范围扩展到两块指定网卡，允许当时的 `192.168.0.0/16` 和本机回环。两路 HTTPS 经原 CA 同时校验了固定主机名和有线 IP，应用观看密钥保持一致。在 Pad 使用原 `ubuntu-server.local` 入口恢复画面后，另一次彻底关闭并打开 App 时直接从加密书签进入。Web 经有线地址实解码 `1920×1080`。Pad 的 TCP 信令和 UDP 媒体采样均捕获在有线口，服务器无线口的同范围采样为零。SSH 和只监听原 WLAN 地址的大屏站点仍依赖无线地址。

Ubuntu 与 Pad 始终处于同一个局域网子网，搬迁时两端一起进入新子网。现场防火墙已将固定 IPv4 前缀改为从两块指定网卡读取当前直连私有子网。开机与 NetworkManager 的连接和 DHCP 事件刷新同一组规则。隔离网络中两端一起由 `10.42.15.0/24` 迁移到 `172.23.47.0/24` 后，新子网恢复访问 Stream Kit 的 TCP 与 UDP 端口，旧子网和经路由接入的其他子网仍受限制，无关端口保持可达。现场原子更新后主控与串流会话保持运行，Pad 与 Web 从原固定入口共享同一会话，Web 经原 CA 实解码 `1920×1080`，收到活动音轨。真实 Ubuntu 与实体 Pad 一起换到另一子网的恢复及整机开机仍待现场确认的维护窗口。[局域网地址说明](lan-address-configuration.md)

12 月 5 日 17:55 和 18:13，现场正式版 `b9251ee2` 两次在 Sunshine 的 `application_audio_t::read` 回调中段错误。现场二进制将两次故障指令都定位到 `application_audio.cpp:261`，主控自动拉起新进程。两次均通过 Pad 已保存的入口点击「连接应用」后恢复为观看者，分别约 `11.4 s` 和 `12.1 s`，未重新填写地址。第一次恢复后，Playwright CLI 用原 CA 打开真实观看页，Web 与 Pad 加入同一新会话，Web 实解码 `1920×1080`，两端截图保存在现场证据目录。`4d41bf4e` 候选包含独立采音回调清理修复，现场此轮仍运行正式版。尚无证据确认该崩溃与先前的磁盘同步写入相关。

独立启动演练使用正式版 `b9251ee2`。系统级临时服务在独立运行目录启动了管理服务、Sunshine、Web 网关、`1920×1080` 虚拟屏、窗口管理器和专用音频。演练隔开桌面会话总线和物理 GPU，使用软件编码和独立网络。补齐临时网络的组播路由后，Playwright CLI 实解码 Example `1920×1080`，`5.04 s` 内新增 `151` 帧，浏览器收到活动音轨，现场证据目录已保存画面截图 `boot-example-web.png`。临时服务和网络均已清理，现场 GDM、正式串流服务的进程和启动时间及宿主默认录音源核对一致。正式安装的用户服务已启用，渲染用户的 `Linger` 关闭，整机开机和登录前自动恢复仍待已确认的维护窗口。ToDesk Ubuntu 桌面版由现场自行安装。[Ubuntu CI 构建](https://github.com/bei612/stream-kit/actions/runs/47311439854)

已将现场虚拟屏、窗口管理器、私有音频服务和 Stream Kit 的依赖配置保存到渲染用户的固定 systemd 配置目录，替代原来只存在于 `/run/user` 的启动依赖。每项依赖就绪后才启动主控。用持久化单元的独立副本演练，冷启动和主控重启均恢复三组件及专用录音默认源。现场加载配置时未重启运行中的服务，随后正式版健康检查显示 Sunshine 与媒体网关均运行，Pad 保持观看。渲染用户登录后的启动配置已保存，未进行真实注销登录或整机重启，登录前自启仍未验收。

GDM 自动登录后，渲染用户获得了 `/dev/uinput` 和 `/dev/uhid` 的写入 ACL，原先的启动前权限检查会拦下下一次启动。已在现场保存 `stream-kit-field-isolated-input` AppArmor 策略及用户服务配置，两项设备拒绝应用到 Stream Kit 主控和原生组件，宿主设备 ACL 保持原值。启动前核对实际进程已进入强制模式。同时将现场 Chromium 当前使用的沙箱策略保存到 `/etc/apparmor.d`，供开机时加载。隔离副本以 `b9251ee2` 运行，已验证打开两项输入设备被拒、GPU 设备仍可打开、独立 Chromium 可在原有沙箱策略下启动。Playwright CLI 实解码独立 Example `1920×1080` 并收到活动音轨，授权时点击与按键各记录一次，撤权后计数保持不变。

19:20 对正式安装执行服务级重启前，核对只有 Pad 观看、无控制者，并完成 SQLite 一致备份。主控启用新策略后，Sunshine 在 XDG Portal 的 `SelectSources` 等待现场桌面授权，原因为自动采集在识别独立 X11 屏幕后仍继续探测 Portal。现场 `/opt` 程序和签名 APK 继续使用 `b9251ee2`，在 Sunshine 运行配置中保存 `capture = x11`，随后通过管理接口单独重启 Sunshine，约 `14.3 s` 就绪。Pad 约 `24.8 s` 从保存的应用恢复观看，无需重新填写地址。自服务重启至 Pad 恢复约五分钟。正式主控、Sunshine 和网关均已确认运行在输入隔离策略下，大屏 Chromium 沿用原沙箱策略。两路 TLS 沿用原部署 CA，固定观看链接一致。Playwright CLI 与正式 Pad 共享同一会话，Web 在 `7.01 s` 内新增 `412` 帧并收到活动音轨，实解码 `1920×1080`，Sunshine 使用 NVIDIA H.264。两端截图已保存，GDM、独立显示和私有音频进程及宿主默认音频保持原状态，同机 ASR/TTS 容器启动时间和重启计数一致。整机冷启动仍待维护窗口。

使用已持久化的 X11 和 AppArmor 配置再做一次正式服务级重启。主控及两组件约 `5.7 s` 就绪，Sunshine 直接选择独立 X11 屏幕和 NVIDIA H.264，无需现场选择屏幕。Pad 约 `56.3 s` 从保存的应用恢复到新会话，同一固定观看链接保留，Pad 仍为观看者且未开麦。Web 随后用原 CA 加入同一会话，约 `6 s` 内新增 `358` 个 `1920×1080` 视频帧，并收到活动音轨。Pad 持续观看时并发发起独立 ASR/TTS 请求，ASR 在约 `2.16 s` 识别预期关键词，TTS 首段约 `132 ms`。重启前后的 GDM、独立虚拟屏、窗口管理器、私有音频、宿主默认输入输出与 ASR/TTS 容器状态均已核对。该轮验证正式安装的服务重启，整机冷启动仍待维护窗口。

现场维持 `1920×1080` 验收口径。核对 `:90` 的实际分辨率后，正式版 Pad 与 Web 共享同一大屏会话。Playwright CLI 在 `24.11 s` 内连续六段都有新增帧，视频计数共增加 `1,440`，丢帧计数增加 `37`。已保存实际 Web 与 Pad 截图。

12 月 5 日晚，大屏网关改用现场数字人 CA 后，Pad 仍能连接 Stream Kit，但收到的是专用 Chromium 渲染的证书错误页。核对网关证书和主机现有 CA 后，只更新 Stream Kit 专用 Chromium 的独立信任库。通过后台结束大屏会话，再在 Pad 使用原书签接入，恢复了真实大屏。Playwright CLI 以可信 HTTPS 验证大屏源页面，并在实际观看端解码到 `1920×1080`。并载请求的独立 ASR 匹配预期关键词，耗时 `3.34 s`，TTS 首段为 `679 ms`。

该轮共享观看中，正式版 Sunshine 再次在应用录音回调 `application_audio.cpp:261` 崩溃，Web 的 `18.43 s` 观测包含七段无新增帧，Pad 也退回入口。主控自动拉起 Sunshine 后，Pad 再次从原书签恢复观看。首轮语音尝试时，独立 Chromium 中的数字人角色不可见，大屏未打开录音输入。

刷新独立 Chromium 后角色恢复。用正式版 Pad 再次长按并播放校准问句，确认大屏打开专用录音输入，问句播放结束时录音仍开启。随后验证松手、录音关闭和麦克风撤权。松手约 `16 s` 后，Sunshine 在同一个应用采音回调地址再次崩溃，回复内容与 Pad 回放未得到证实。主控自动恢复 Sunshine，Pad 用原书签可以重连。随后两轮仅观看均在同一地址崩溃，最后一次发生在新会话确认运行约 `24 s` 后，Pad 回到连接入口。正式版的持续稳定性、Pad 实际语音问答及整机冷启动仍待验收。[本轮现场证据](evidence/ubuntu-pad-v0.1.13-exhibit-tls-and-stream-20261205.json)

从 Ubuntu 预览包恢复到正式版后，以原书签重连的大屏会话另通过一轮实际并载观察。实体 Pad 与 Web 在约 `102.93 s` 内保持同一会话，Web 十八次采样均为 `1920×1080`，每段都有新增帧，合计新增 `5,990` 解码帧，丢帧计数增加 `116`。同机 ASR 在 `2.292 s` 匹配预期关键词，TTS 首段为 `210 ms`。这段通过记录与前述正式版复现的崩溃均保留。[正式版恢复后的并载证据](evidence/ubuntu-preview-3a60ec97-exhibit-voice-20261205.json)

Ubuntu 与 Pad 均使用正式 `v0.1.13` 复测。临时关闭 Pad 的回声消除、噪声抑制和自动增益，录音源仍为 `VOICE_COMMUNICATION`。通过实体 Pad 长按、播放声学校准问句并松手提交后，Pad 实际显示了在驻企业数的一条查询结果，网关也记录到查询访问成功。松手约 `19.23 s` 后，Ubuntu 的程序音监视端检测到音频活动。Sunshine 随后在同一采音回调地址再次崩溃，Pad 播报内容未得到核验。试验麦克风已撤权，三项音频设置已恢复原值。[正式版语音查询证据](evidence/ubuntu-preview-3a60ec97-exhibit-voice-20261205.json)

沿用相同录音设置，正式版再次完成实体 Pad 语音问答并载联验。Pad 物理麦克风收到的校准问句在 Ubuntu 专用输入上约为 `−25.01 dBFS`，独立 ASR 匹配完整问句。Pad 松手约 `6.08 s` 后检测到大屏开始播报，Pad 显示数据查询结果，Ubuntu 节目音与 Pad 播放数据均能转写出同一段播报开头。查询等待阶段与播报阶段分别执行独立 ASR/TTS 并发请求，两轮 ASR 均匹配预期问句，TTS 首段分别为 `2,382 ms` 和 `688 ms`。本轮已验证松手、撤权、回放和三项设置还原，Pad 恢复观看且麦克风关闭。试验不保留录音。继续观看期间，正式版 Sunshine 又在同一采音回调地址崩溃，持续运行与整机冷启动仍需验收。[正式版语音问答成功复测](evidence/ubuntu-preview-3a60ec97-exhibit-voice-20261205.json)

正式版独立 Example 于 12 月 6 日完成两轮 Pad 主动退出及原书签重连，分别用时 `6.14 s`、`5.54 s`。应用保持同一串流代次，Web 连接未更换。约 `125.01 s` 内的 15 次 Playwright CLI 采样均解码 `1920×1080`，首末采样间新增 `3,693` 帧，丢帧计数未增加。显式结束应用后，旧会话进入终态并清空连接，Pad 用原书签约 `7.34 s` 进入新代次，仍为观看者且麦克风关闭。已核对持久化 systemd 用户单元可脱离 `/run` 解析，GDM 自动登录及局域网过滤服务已启用，输入隔离策略在执行。冷启动仍需已确认的维护窗口。[正式版实机重连与启动预检](evidence/ubuntu-pad-v0.1.13-bookmark-reconnect-20261206.json)

在现有数字人大屏上恢复原 Pad 书签后，两位观众共享同一正式版串流。Web 在约 `250.33 s` 内的前 32 次采样持续解码 `1920×1080`，新增 `7,158` 帧，丢帧计数未增加。第 33 次采样时 Web 解码计数由 `7,305` 回落到 `157`，因此本轮未通过计划中的 330 秒连续观察。播放采样期间主控记录 2 次媒体状态同步 HTTP 400，未检出新的 Sunshine 采音段错误，计数重置的原因尚未确认。试验已将大屏应用恢复为试验前的停止状态，Pad 原书签已还原。[正式版大屏连续观看观察](evidence/ubuntu-pad-v0.1.13-exhibit-viewing-observation-20261206.json)

正式版独立 Example 完成 Pad 物理麦克风与撤权声学对照。用 Pad 扬声器播放 `913 Hz`、`1,307 Hz` 两段信号，在 Ubuntu 专用目标录音端测量。保留默认麦克风处理时，开麦测得 `−85.07`、`−88.55 dBFS`，未达到本轮校准门槛。临时关闭回声消除、噪声抑制和自动增益后，开麦测得 `−17.37`、`−14.80 dBFS`，分别比对应背景高 `21.32`、`30.81 dB`。撤权后用同一声源重播，两段均降到分析下限 `−120 dBFS`，Pad 回到观看者。已通过 Pad 设置界面回读三项处理均恢复原值，删除独立 Example，并恢复原大屏书签及停止状态。未保留录音。[正式版 Example 声学与撤权证据](evidence/ubuntu-pad-v0.1.13-example-acoustics-20261206.json)

随后对已安装的正式版大屏做了约 `395.39 s` 的只读跟踪。Web 浏览器在同一页面内结束旧 WebRTC 连接，约 `10.39 s` 后建立新连接并恢复 `1920×1080`。Pad 和 Web 的管理连接、渲染会话均保留。故障前后，连续两次成功的媒体状态确认相隔约 `24.18 s`，其间主控的 SQLite WAL 同步分别耗时 `13.28 s` 和 `10.86 s`。WebRTC 报失败时，前一份已确认的授权已过期约 `13.93 s`。正式版网关会在 WebRTC 发送循环检查媒体授权有效性，现有采样未直接追踪该关闭调用。本轮跟踪的 `263` 次完整发布均返回 `HTTP 200`，表明在没有 HTTP 拒绝时也可能发生续期中断。修订 `83d28aac` 的签发时序回归通过，尚未验证它能应对这次持续超过租约的续期中断。已恢复原 Pad 书签及大屏停止状态。[大屏续期和 WebRTC 重连关联证据](evidence/ubuntu-pad-v0.1.13-exhibit-media-lease-correlation-20261206.json)

修订 `93dfa291` 将已提交会话的读取与 SQLite 写入等待分开。数据库提交成功后才公布新的控制代次，客户端原有过期时间保持不变。用校验过的同源主控包、`3a60ec97` 的原生网关和 Sunshine，以及实体 Lenovo Pad 的正式 APK，在隔离运行副本上打开独立 Example。只锁住副本数据库 `9.27 s` 和 `10.93 s`，两轮分别收到 `7` 次、`8` 次网关确认。两轮策略写入均返回持久化失败，原策略保持，Web 与 Pad 的观看连接未更换。较长一轮超过全局媒体授权的 10 秒有效期，Web 新增 `450` 个 `1920×1080` 解码帧，丢帧计数未增加。单个客户端的剩余连接期限比本次锁等待长，超过该期限的行为未在本轮验证。原位正式版仍为 `b9251ee2`，已核对恢复和 Pad 原书签。[副本数据库锁等待与真机串流证据](evidence/ubuntu-media-publication-write-boundary-20261206.json)

客户端连接期限已在候选环境做超期真机对照。先授予 Pad 控制权和麦克风，再只持有数据库副本的写锁。候选 `93dfa291` 和 `78aefaf2` 两轮分别等待约 `20.45 s` 和 `19.32 s`，超过原 Web 和 Pad 连接的截止时间。网关继续确认媒体状态，但两条原媒体订阅退出、麦克风目标转为空闲。解锁后，实体 Pad 在原会话和原连接 ID 上自动恢复观看，控制代次由 `11` 变为 `16`。两轮的 Pad 界面均确认输入和麦克风禁用。`78aefaf2` 同时修复了一个独立回归中复现的竞争条件。心跳写入跨过旧截止时间时无法续回旧控制权，恢复请求重新按已过期连接处理。SQLite 会保存上一次已接受的连接期限，主控意外重启可能恢复到前一轮期限。源码回归覆盖迟到的心跳、恢复和重新载入数据库。正式安装仍为 `v0.1.13`，原 Pad 书签和现场状态已回读核验。[真机超期与撤权证据](evidence/ubuntu-media-expiry-fence-physical-pad-20261206.json)

已下载 GitHub Actions 构建的 `78aefaf2` Ubuntu 整包，核对 ZIP、安装器、Debian 负载及三个组件的摘要和源码身份。使用该包和现场运行数据副本复验现有数字人大屏。首轮执行会话提前终止，记录约 `366 s` 连续观看；第二轮完整覆盖 `390 s` 目标。首末采样相隔 `391.53 s`，Web 50 次采样均解码 `1920×1080`，新增 `6,235` 帧及 `5` 个丢帧计数，WebRTC 未重建，实体 Lenovo Pad 与 Web 保持原观看连接。独立 ASR/TTS 并载三轮均成功，ASR 为 `2.25–2.39 s`，TTS 首段为 `260–421 ms`。已保存两端起始和结束截图，恢复已安装的 `b9251ee2` 与大屏原停止状态。GDM 及 ASR/TTS 容器的启动状态保持原样。该修订仍为候选，正式版持续运行与整机冷启动仍待验收。[完整复验](evidence/ubuntu-ci-78aefaf2-exhibit-coload-completed-20261206.json) · [首轮观察](evidence/ubuntu-ci-78aefaf2-exhibit-coload-20261206.json) · [Ubuntu 构建](https://github.com/bei612/stream-kit/actions/runs/47545221973)

现场 SHARP HDMI 大屏已作为数字人大屏的本地显示。X11 将其识别为 `DP-1-0`，工作在 `1920×1080 @ 60 Hz`。现场启动器保存输出选择，随受管数字人大屏启动和退出投影，虚拟屏保留同一个应用实例，Pad 沿用原观看入口。独立 Example 的实体 Pad 从观看者获权后点击一次，大屏画面与虚拟屏一起更新，应用点击计数从 `0` 变为 `1`，撤权后计数保持。随后用已安装正式版启动真实数字人大屏，现场物理输出与虚拟源的主要画面采样一致，经过原入口的 Lenovo Pad 为该串流唯一控制者。交付时大屏仍在运行，GDM 和 ASR/TTS 容器启动状态保持。实体屏热插拔和整机冷启动仍待验收。[SHARP 大屏与实体 Pad 联验](evidence/ubuntu-sharp-hdmi-pad-projection-20261206.json)

在已安装的 `v0.1.13` 与已部署的 SHARP 投影上，以现有数字人大屏会话再观察 `394.10 s`。Web 与实体 Pad 保持原管理连接及渲染代次。Web 三次建立新的 WebRTC 对等连接，失败后分别约 `2.00 s`、`0.25 s`、`6.77 s` 恢复连接，连续观看未通过。三个断开事件前 14 秒内，媒体状态读取分别超时 `4`、`3`、`4` 次。本轮未直接追踪磁盘同步调用。Pad 首次中断时失去控制权，随后在原连接上重新授权，麦克风保持关闭。三轮独立同机 ASR/TTS 均通过，ASR 为 `1.83–2.31 s`，TTS 首段为 `120–827 ms`，相关容器没有重启。结束时本地投影失去桌面焦点，后续取像仍确认 SHARP 画面与虚拟源一致。交付时大屏继续运行，原 Pad 为唯一控制者。[正式版 SHARP 大屏并载观察](evidence/ubuntu-v0.1.13-sharp-hdmi-coload-observation-20261206.json)

SHARP 实体屏已连接后，使用空闲 HDMI 音频端点播放两段声学校准信号。端点监视录音检测到两段信号，Lenovo Pad 的独立原始麦克风录音未检测到符合预期间隔的信号。音频路由、音量、静音和 Pad 串流状态保持原样，未留存录音。此前通过的 Pad 实体麦克风问答使用已校准的 Pad 扬声器和临时关闭的三项麦克风处理。另在 `2a053ca9` 上用 Go 竞态检测重复运行数据库写等待、过期续租与撤权、设备偏好四项回归，合计 12 次通过。现场联验用的 `78aefaf2` Ubuntu 安装器是 `0.1.0~preview`，Debian 版本低于已安装的 `0.1.13`，仍用于隔离联验。[SHARP 语音校准与候选预检](evidence/ubuntu-sharp-hdmi-audio-and-candidate-preflight-20261206.json)

用 Playwright CLI 在当前正式部署复验串流管理页。实体 Lenovo Pad 显示为唯一控制者，麦克风关闭；临时加入的 Web 客户端显示为观众并解码 `1920×1080`。保存桌面和移动截图，核对 `800 px`、`390 px` 布局及原控制代次，随后只关闭临时观众。另在仅有回环网卡的隔离环境中，用现场一致性 SQLite 副本依次启动候选 `78aefaf2` 和正式 `b9251ee2` 的管理服务，原部署 CA、管理员登录、应用采集方式和固定观看链接均保留。已回读备份包含现场投影配置和持久 systemd 单元；两次启动只验证管理和数据，原大屏与 Pad 继续运行，整机冷启动仍待现场验收。[正式管理页与迁移预检](evidence/ubuntu-v0.1.13-live-management-and-migration-preflight-20261206.json)

正式版于 02:22 再次记录 Sunshine 异常退出，主控约 `5 s` 后拉起新进程。此时 Pad 停在连接入口；通过原固定书签重入后，约 `11.9 s` 恢复播放，重新授权后成为唯一控制者且麦克风关闭。将现场投影窗口恢复到前台后，取像确认 SHARP 实体屏与虚拟源均为 `1920×1080` 且画面一致。此次退出未取得对应的新转储，原因待查。重启前盘点发现同机 40 个运行中容器，其中数字人现场栈的 15 个容器未设置 Docker 自启策略；直接 ASR/TTS 容器均为 `unless-stopped`。已记录当前运行清单，整机冷启动须在能协调恢复同机栈的维护窗口验收。[正式版异常退出恢复与维护盘点](evidence/ubuntu-v0.1.13-hdmi-crash-recovery-and-maintenance-20261206.json)

02:38 和 02:40 的正式版 Sunshine 退出均定位到 `application_audio_t::read`（`application_audio.cpp:261`，ELF `0x3e28ef`），与此前采音回调崩溃相同。有线地址变化还使展厅启动器保存的旧 LAN 地址无法访问；现场已保存本机 HTTPS 入口，校验证书并为该入口保存原有专用麦克风许可。Pad 沿用原固定观看书签，SHARP 继续显示同一管理应用。

02:50 以 GitHub CI 已核验的 `78aefaf2` 三个原生组件组装 `0.1.14` Ubuntu 现场候选安装器并原位升级。安装器 SHA-256 为 `8b2ebfe2bd299e9bc6b4e6d1d8fa2905f1971b032b5dbfce5f4a09ff93151d25`。安装预检、旧版回退包和数据一致备份均已完成。只重启 Stream Kit，GDM 进程与同机 40 个容器的启动时间及重启计数保持一致。当前签名 Lenovo Pad 仍为 `v0.1.13`，该 APK 尚不提供设备身份或启动偏好握手。

升级后在实际 SHARP 大屏与实体 Pad 上完成 `396.08 s` 连续并载观察。Web 持续解码 `1920×1080`，期间没有 WebRTC 重建、帧计数复位、媒体状态读取超时或新的 Sunshine 崩溃，新增 `18,779` 帧及 `190` 个丢帧计数。三轮同机 ASR/TTS 成功。原 Pad 麦克风处理设置下，同机扬声器校准问句未识别。临时关闭三项处理后，Pad 实体麦克风送入完整问句，大屏与 Pad 回放均转写到「查询得到五条结果」，等待及播报时的两轮独立 ASR/TTS 成功。已核对三项设置恢复、麦克风关闭和 Pad 唯一控制权恢复。整机冷启动及同批正式发布仍待交付。[Ubuntu 现场升级与实机复测](evidence/ubuntu-78aefaf2-installed-field-hotfix-20261206.json)

同一现场版本随后完成 `906.82 s` 观察。71 次 Web 采样均为 `1920×1080`，SHARP 始终保持投影，实体 Pad 和 Web 保留原观看连接，同机 ASR/TTS 三轮均成功。约第 12 分钟，主控对本机网关出现 3 次媒体状态请求响应头超时，管理端 226 次轮询中有 4 次读取失败。Web 重建一次 WebRTC，Pad 失去控制权后保持观看。未发现 Sunshine 进程退出或新的采音崩溃。观察结束后已恢复原 Pad 的唯一控制权，麦克风关闭。此轮未通过连续播放及控制权稳定性验收，网关超时的起因仍在排查。[大屏长时实机观察](evidence/ubuntu-78aefaf2-field-endurance-20261206.json)

设备绑定修订 `31771cba` 和媒体状态读取修订 `260a55fd` 已推送 `ubuntu`。本地回归验证了解绑撤权、事务失败回滚和旧客户端兼容，也验证了网关请求阻塞时管理端能够读取最后一次已确认的媒体状态。两项修订尚待新版整包验收与部署。已核对当前 Android 源码构建的调试 APK 摘要及独立应用 ID，Lenovo Pad 仍保留上表的正式签名版本。默认录音处理下的人声问答、实体 Pad 的启动偏好与 Ubuntu 冷启动仍待现场验收。

同日上午下一轮本机采样复现主控和网关同时超时。278 组回环请求中，主控失败 49 次，网关失败 8 次。最慢一组分别耗时 `9.54 s`、`10.24 s`，主机同期 I/O 全局阻塞压力达 `76.18%`。03:46–03:47，内核又记录系统盘 `nvme0n1` 的 6 条 NVMe 读命令超时及 6 条块设备读失败，未记录 Sunshine 段错误。盘本身的 SMART 健康日志仍报告通过，系统盘、控制器或连接故障的具体机制未确认，也未取得可归因到具体进程的记录。已恢复实体 Pad 为唯一控制者，麦克风关闭，服务未重启。含两项修订的 Ubuntu CI 安装包已构建成功，本机升级和稳定性签收待存储健康确认。[主机 I/O 证据](evidence/ubuntu-host-nvme-timeout-20261206.json) · [Ubuntu 构建](https://github.com/bei612/stream-kit/actions/runs/47559723381)

对六个报错起始扇区按 XFS 当前映射做只读核对，涉及系统文件一处、containerd 存储三处、Codex 状态一处及其他数据一处。块归属无法确定故障发生时的请求进程或 I/O 阻塞起因。现存磁盘回退副本及新备的 29 项私有内存快照均通过 SQLite 完整性检查，部署 CA 一致，服务端证书链校验通过。内存副本仅在当前开机期间有效。已在内存中下载并验证 `260a55fd` 预览包的 ZIP、安装器、Debian 负载及三个原生组件，共比对 158 项平台文件。CI 包的 Debian 预览版本低于现场 `0.1.14`，仍保留现场版本。[恢复预检及包核验](evidence/ubuntu-host-nvme-timeout-20261206.json)

04:09，现场版本再次记录一次对本机媒体网关的续租超时，上游在约 `5.49 s` 内重连。该时间段的内核日志没有新增 NVMe 读失败，超时起因尚待确认。实体 Pad 恢复为观众后已由管理端重新授予独占控制，麦克风保持关闭。已开始分别采集回环 TLS、主控路由、应用列表读取及网关响应耗时。[追加重连证据](evidence/ubuntu-host-nvme-timeout-20261206.json)

`260a55fd` 预览包已在仅回环的隔离部署完成独立 Example 权限验收。使用实际固定观看入口、主控、SQLite 和媒体网关，验证旧协议客户端即使持有同一设备证明也不能替换支持启动偏好的控制者，Web 观众无法打开麦克风。用 Playwright CLI 从管理页解除绑定，控制权和麦克风授权随新控制代次撤销，原观看连接保留，网关确认新状态。本项使用测试客户端验证协议权限。隔离环境还使用实际现场备份确认原管理员、固定 HTTPS 主机名、观看链接及应用配置均保留，现场版本 `78aefaf2` 可重新打开经候选版读取的数据库副本。检查结束后确认现场 Stream Kit、GDM 和宿主默认录音设备未改变。后续 `95757775` 同源预览包已核对安装器、Debian 负载及三个原生组件，并用 Playwright CLI 实际验证了中英文解绑动作与提示、桌面和 `390 px` 布局、解绑后刷新和撤权回读。[隔离验收](evidence/ubuntu-260a55fd-isolated-tablet-unbind-20261206.json) · [新版解绑前桌面](evidence/ubuntu-95757775-unbind-desktop.png) · [新版解绑后移动](evidence/ubuntu-95757775-unbind-mobile.png) · [文案修订构建](https://github.com/bei612/stream-kit/actions/runs/47564250704)

04:27–04:28，现场应用列表和健康检查在两组采样中同时变慢，分别耗时约 `0.58` 和 `0.72 s`，同组独立 SQLite 只读查询最多 `1 ms`。另外 15 分钟的 450 组回环采样中，健康检查超时两次，TLS 均在 `4 ms` 内完成；网关探测最长 `14 ms`，主控未记录媒体状态发布失败。用拷贝的现场数据库和真实管理 API 在隔离部署复现写锁等待。写操作阻塞 `1.25 s` 时，修复前应用列表和健康检查各耗时约 `1.29 s`，修订 `ec9d6bcd` 中两个查询通过独立的只读 WAL 连接均在 `4 ms` 返回，写入保持原来的串行逻辑。已验证未提交的改动不可见、提交后可见，媒体重连是否由同一瓶颈触发仍需排查。当前现场为 `78aefaf2`。[SQLite 现场及隔离对照](evidence/ubuntu-ec9d6bcd-sqlite-inventory-20261206.json) · [读写隔离修订构建](https://github.com/bei612/stream-kit/actions/runs/47565787770)

已核对 `ec9d6bcd` 的 CI ZIP、安装器、Debian 负载和三个组件并用包内主控复测。写锁保持 `1.25 s` 时，应用列表和健康检查各在 `6 ms` 内返回。后续修订 `840c5f25` 让已取消的请求退出媒体发布等待，回归确认这种取消保留最近一次网关确认状态，实际网关失败仍会反映在状态中。已核验 `840c5f25` 的 CI 预览包及三个原生组件；包内主控在同一写锁场景下两个查询均在 `5 ms` 返回。现场应用版本待后续部署。[包内复测和取消回归](evidence/ubuntu-ec9d6bcd-sqlite-inventory-20261206.json) · [媒体发布修订构建](https://github.com/bei612/stream-kit/actions/runs/47566935882)

04:44–04:59，存储读错误后的第二轮现场长测完成。已安装 `78aefaf2` 与签名 Pad `v0.1.13` 在真实数字人大屏上保持原会话，76 次 Web 采样均为 `1920×1080`，连续观察 `906.13 s`，新增 `53,311` 帧及 `1,115` 个浏览器丢帧计数。WebRTC 无重建或帧计数复位，SHARP 投影持续存在，Pad 保持唯一控制权。229 次媒体状态读取无超时、无失效租约；本轮没有新的 Sunshine 或 NVMe 内核错误。同机 ASR/TTS 三轮成功，相关容器启动时间和重启计数一致。专用验收浏览器使用现有部署 CA 验证 HTTPS，SHARP、Pad 与 Web 的六张截图已归档。本轮未执行实体麦克风问答，签名 APK 启动偏好和冷启动仍待现场验收。[复测证据](evidence/ubuntu-78aefaf2-repeat-hdmi-endurance-20261206.json)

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

- `v0.1.9` 指定程序串流曾在 Windows 能打开下拉框、Pad 看不到选项。`0.1.10` Windows 候选已在原生采集、双浏览器串流和实体 Pad 上验证列表可见。Windows 原生测试也验证了系统菜单可见、无关测试窗口被排除。下拉选择和拖动使用 Example，实际 UE5 窗口及应用内界面需按各自交互验收。[Windows 原生采集及浏览器串流](evidence/windows11-wgc-secondary-windows-20261201.json) · [现场覆盖安装与 Pad 原生触摸](evidence/windows11-android-dropdown-0.1.10-20261201.json)
- Windows 与实体平板均使用 `v0.1.9` 时，同一 Wi-Fi 上通过两路可信 HTTPS，Pad 从固定链接启动 Example 并播放画面和程序音。授予控制权后，Pad 的按键和「点击并拖动」操作均到达 Windows Example，撤权后两项计数保持不变。Pad 成为控制者并开麦后，Windows 原生录音端点和另一 Web 观看端均收到测试音，撤权后回落至接近基线。[v0.1.9 本机升级记录](evidence/windows11-field-upgrade-0.1.9-20261130.json) · [Pad 实机播放](evidence/android-field-playback-0.1.9-20261201.json) · [Pad 实机麦克风](evidence/android-field-audio-0.1.9-20261201.json) · [Pad 实机输入](evidence/android-field-input-0.1.9-20261201.json) · [输入计数截图](evidence/android-field-input-0.1.9-20261201.png)
- 现场 Windows v0.1.9 已使用独立 Example 和两个实际 Web 观看端验证应用启动、同源画面、程序音、受权按键送达目标、控制权交接及撤销。两个 Web 观看端的临时测试应用已停止并移除。后续 Pad 在同一 Wi-Fi 上从既有固定链接打开已登记的 Example，实际解码及播放，现场验收未执行换网恢复测试。[Windows 实机功能记录](evidence/windows11-field-web-function-0.1.9-20261201.json) · [Pad 实机播放](evidence/android-field-playback-0.1.9-20261201.json)
- 隔离 Windows 11 与独立 Chromium 同时更换子网后，`0.1.9` 的原观看页在新地址恢复画面和声音，保留原部署 CA 与原链接。实测从页面开始追踪到媒体票据恢复约 162 秒，取得票据后 349 毫秒收到新的 WebRTC 答复。旧版和首次修订版的未通过记录保留。[0.1.9 双端跨网段](evidence/windows11-startup-and-lan-a830e5da-20261130.json) · [此前 Windows 11 验收](evidence/windows11-qualification-attempts-0.1.9-20261130.json)
- 隔离 Linux 的 WebKit 原页面在两端跨网段后未恢复到控制入口。重新启动 WebKit 后，同一永久链接在新网段恢复音视频。实体 iPad Safari 的原页恢复待联验。[WebKit 串流证据](evidence/webkit-site-relocation-0.1.9-20261130.json)
- 现场固定主机名依赖可达的网络路径与 DNS/mDNS。旧数字 IP 书签在地址变更后须更新地址，永久应用密钥可沿用。平板当前固定入口与 TLS 验证已通过。[现场平板证据](evidence/windows11-tablet-current-lan-0.1.6-20261130.json)
- 本轮实体设备范围为 Windows 11 与 Android。Ubuntu `v0.1.8` 的托管验收已实测 Web 控制者声音到达原生录音和签名 Android App。撤权后原生录音的麦克风测试频率回到 0，Android 同一频率下降 44.47 dB，程序音持续播放。Android 旁观和撤权阶段的该频率读数仍高于独立静音门槛，完整验收未通过。该环境的 Android 独立录音校准仍缺有效注入信号。[Android 播放观察](evidence/android-ubuntu-web-audio-66915e4b-20261130.json) · [Android 录音校准](evidence/android-ubuntu-audio-66915e4b-20261130.json) · [Ubuntu Web 音频](evidence/ubuntu-candidate-0.1.8-66915e4b-20261130.json)
- 已接受 20 客户端四小时和已有真人语音的原版本证据。完整 168 小时服务端、Web、Android 联合观测和独立安全评估仍是后续验证项。[四小时稳定性](evidence/goal-delivery-audit-20261101.json) · [真人语音](evidence/human-voice-installed-20261105.json) · [资源与释放](runtime-resources.md)
