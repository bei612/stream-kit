# 发布与部署基线

## Ubuntu 大屏与 Lenovo Pad

2026-12-09 核对。客户工作站和 Lenovo 均已安装 **0.1.24**，源码为 `45637795451ab3780d8d5293a0aba46e7b3fecc3`。Pad 沿用现场签名覆盖安装，设备回读 APK 与交付文件摘要一致。两个交付目录均包含 SHA256SUMS。

| 现场设备 | 已安装 | 本机交付文件及 SHA-256 |
| --- | --- | --- |
| Ubuntu 24.04 amd64 | Debian 包 `stream-kit 0.1.24`，通过 `verify-platform` 和 `dpkg -V stream-kit` | `~/Downloads/Stream-Kit-0.1.24/Ubuntu/stream-kit-0.1.24-45637795451a-ubuntu24.04-amd64-setup.run` · `0f9eb048405e534fcf98af58782ef2f99e69fdeb836cdf0cab8d05c366383434` |
| Lenovo TB335FC | `io.github.bei612.streamkit`，0.1.24，versionCode 1000060，沿用现场签名 | `~/Downloads/Stream-Kit-0.1.24/Android/stream-kit-android-0.1.24-1000060-site.apk` · `8a4c87e27b32a57685ba53f4707615ec9f771000a825066de93a05f9aef176a9` |

平板工具栏显示实际收音状态。关闭麦克风后，展厅数字人头顶提示「平板未开麦」，点击「未开麦 · 开启」后提示消失。现场已核对同一连接上的关闭和重新开启。受管浏览器从仅本席位可读的启动文件取得只读状态权限，控制面保存凭据摘要。`GET /api/v1/managed-input` 根据控制者租约、实际采集状态和网关设备确认返回 `off`、`opening`、`on` 或 `unavailable`。普通浏览器沿用自身的麦克风授权。

现场 GNOME 由其他窗口占焦时，控制者在 Lenovo 上点一次即可调回受管展厅，并在 HDMI 与 Pad 同步打开对应卡片详情。已验证失焦前按住的手势会取消，后续移动、松开以及撤权后的点按均无法带回展厅。目标窗口和代次重新校对后，触摸事件只在应用的私有 seat 上交付。现场复验后恢复了原控制者及产业页，站点证书、应用绑定及服务覆盖均保留。

0.1.17 浏览器客户端在独立网络命名空间通过了两项故障验证。内核丢弃 416 个 UDP 包后，浏览器发出了真实的 WebRTC 断连事件，188 毫秒后同一轨道恢复。另一次只中断第一个心跳请求，客户端暂停控制，505 毫秒后收到服务端授权再恢复，原轨道继续解码。物理 Pad 的现场验证覆盖安装、连接、帧推进和触控，故障注入在隔离浏览器中完成。

12 月 8 日 08:16 通过 USB 复核正在前台运行的实体 Lenovo Pad。0.1.20 的 17 个连续渲染采样窗口累计接收及渲染 3,525 帧，掉帧为 0，采样帧率为 46.2–54.7。同期宿主 Stream Kit 服务的自动重启计数为 0。Sunshine 日志中的约 30 FPS 是最低编码目标，实际 Pad 帧率以播放器和协商出的媒体设置为准。

后续覆盖升级沿用现场证书并递增 versionCode。证书 SHA-256 为 `bb4ef3e190e4b5ce5cfff65cc6788e88792a134eab73fe37237fdbb7f5d08f01`。

### 运行与维护

- 现场展厅账号 `ubuntu` 使用 XDG 用户级 `Hidden=true` 覆盖 `update-notifier.desktop` 和 `ubuntu-advantage-notification.desktop`，并在用户 systemd 屏蔽 `update-notifier-release.path`。管理员仍可手工打开 Software Updater。日历通过 `org.gnome.evolution-data-server.calendar` 关闭声音与显示提醒，打印通知使用 `gnome-printers-panel` 的 GNOME 单应用通知开关。打印队列、系统日志、崩溃采集和钥匙环正常提供服务。
- 管理入口为 `https://ubuntu-server.local:9000`，媒体网关使用 8080 端口。使用 Pad 的原永久书签。两台设备更换同网段地址后须保持主机名可解析、部署 CA 与应用密钥有效。[地址与信任](lan-address-configuration.md)
- 当前客户网络中，主机有线连接使用 Netplan 持久化的静态 IPv4 `10.88.50.113/23`，默认网关与 DNS 均为 `10.88.50.1`，搜索域为 `lan`。此地址原由 DHCP 分配，客户路由器侧的保留或排除记录尚待确认。主机 Wi-Fi 和 Pad 继续使用 DHCP，当次分别为 `10.88.50.114`、`10.88.50.111`。Pad 原书签的主机名实测解析到有线地址。无线 ADB 通过 Pad 广播的 TLS 调试端口单独连接。
- 图形用户登录后由 `stream-kit-hdmi-session.target` 拉起服务。分别用 `systemctl --user is-enabled stream-kit-hdmi-session.target` 和 `systemctl --user is-active stream-kit.service` 核对配置与运行状态。旧的物理输出启动条件已移除。`stream-kit-display-layout.service` 按会话控制物理输出。应用呈现首帧后启用实体屏并复制到维护屏。Pad 确认停止远端应用时，布局服务先核验物理输出已停，再允许展示窗口退出。仅断开 Pad 观看连接会保留展示。
- 系统服务 `stream-kit-vkms.service` 创建两个维护输出。本次客户机重启后，X11 枚举到 Mi Monitor（`HDMI-0`）、`Virtual-1-1`、`Virtual-1-2`，三者均为 1920×1080、原点 (0, 0)，物理屏为主屏。输出名称会随显示器、接线端口和显卡枚举变化。用户已现场确认 ToDesk 连入时大屏弹窗问题解决。换 DP 口的实际热插拔以及 ToDesk 控制端具体列出的屏幕数量仍无单独记录。[维护屏安装与回退](../deploy/linux/README.md#现场-todesk-维护屏)
- 受管显示组件在同一个图形会话呈现应用实例，Pad 接收应用窗口的串流。现场浏览器和数据目录、专用 PulseAudio、应用录音源 `stream_kit_microphone_capture` 均需保留。浏览器配置和音频套接字仍依赖 `~/.local/share/stream-kit-deployment/xorg-trial.yVeCGQGk/`。 专用音频从持久化的用户单元 `stream-kit-field-audio.service` 加载，独立于虚拟显示。HDMI 模式已退出 `:90` 的 Xvfb 和 Openbox。可用 `systemctl --user show stream-kit-field-audio.service -p FragmentPath -p Transient -p BindsTo` 核对其来源，正常应为用户配置目录、`Transient=no` 且 `BindsTo=` 为空。
- 节目声由 `stream-kit-display-audio.service` 从私有节目监听源分一路到物理屏。现场配置 `~/.config/stream-kit/display-audio.json` 省略 `output_sink`，运行时匹配当前主屏 EDID 与 HDMI/DP 音频端口。Pad 继续使用同一节目源的原有串流。可用 `pw-link -l` 核对左右声道，再用双声道测试音验证实际信号。本次重启后已在 Mi Monitor 对应的音频输出测得左右声道信号，现场人耳听感尚未确认。[节目声路由](../deploy/linux/exhibit/display-program-audio.py)
- 应用登记保留原 ID 和观看密钥。登记入口使用 `/usr/bin/env` 传入专用的数据目录、录音源与现有 Chromium 命令。进程生命周期由受管显示组件负责。原 `launch-kiosk` 与依赖旧父进程关系的脚本供旧版本回退使用。回退时应一并恢复旧应用登记。

### 已取得的验收证据

- 12 月 9 日 03:45–03:55，用已装 0.1.24 的现场 Lenovo 打开原书签，取得控制权。实体 HDMI 与两路维护输出镜像显示，节目声链路指向实际 HDMI 音频设备。Pad 和大屏同步打开「入驻企业介绍」并翻至第 2 页。按住数字人显示「正在听」，关闭 Pad 麦克风后提示「平板未开麦」，重新开麦后提示清除。点击「停止并退出」确认后，03:55:14 返回 HTTP 200，03:55:15 收到编码器结束事件。Pad 显示远端应用及串流已停止，HDMI 无活动显示模式，两路维护输出仍保持 1920×1080。语音识别准确率、实际扬声器听感和弱网处恢复时间未在本轮复测。

- 0.1.24 在 Pad 等待远端停止回复期间禁止再次打开会话。入口按钮、应用链接和设置触发的重连共用停止状态。29 项 Android release 单测与停止生命周期回归通过。现场覆盖安装后，管理 HTTPS 回读当前源码，两个媒体进程均运行且崩溃数为零。应用登记、Pad 绑定、已停止会话、运行配置和站点 CA 均已对照核验。停止状态下 HDMI 无活动模式，两路维护显示保持 1920×1080。新版实体 Pad 的弱网恢复时长和实际语音播放尚待现场复验。

- 0.1.23 两端现场完成三次 Android 远端停止，20:01:03、20:01:32、20:05:17 均收到 HTTP 200。「仅退出本设备」保留原展厅。确认远端停止后切到后台再返回，应用保持停止。第三轮在真实弱信号区域，控制心跳超过 15 秒未续，旧媒体被回收，20:04:00 在同一应用会话恢复连接。用户确认停止按钮自动恢复可点，点按后展厅进程退出、物理 HDMI 撤销显示模式、两路虚拟显示继续工作。此轮验证了断线恢复，漫游期间曾中断播放。20:06:13，服务端另收到 Android 的书签打开请求，20:06:19 新串流启动。日志能确认请求来源，尚不能确定由哪次用户操作触发。

- 0.1.22 于 12 月 8 日 18:55 在客户工作站重新开机，启动编号 `2cacbc09-62eb-4f57-b179-eebe0f55c56d`。自动登录后物理口起初无信号。Lenovo 原书签完成唤起、停止和再次唤起。两次均收到解码帧，退出时物理 CRTC 为 0，两个维护屏保留，恢复时 HDMI 为 1920×1080，节目声路由至 HDMI 左右声道。静态有线地址、DNS、安装包校验通过。首轮验收在服务进入 active 前取样，且浏览器工具返回 127。随后在同一启动周期确认服务于 18:55:49 自动启动、重启计数为 0，并用浏览器实测了正式首页板块切换与管理登录表单。当前启动的原始回执与复核分别保存在本机 `~/.cache/stream-kit/acceptance/postboot/<boot_id>/report.json` 和 `recheck.json`。

- 12 月 8 日升级前，Pad 用原书签唤起展厅，HDMI 与两路维护屏均呈现 1920×1080。18:43:50.946 正常停止远端应用后，HDMI 撤销 CRTC，1.30 秒后展示窗口退出，两路维护屏持续工作。18:45:51 再次唤起时画面与 HDMI 音频路由恢复。这组记录的启动编号为 `586572cd-7b62-470d-84af-13aab6896379`。

- 独立 Wayland 和 XWayland 应用均收到两个独立原生触点，并验证了窗口失焦、撤权和旧代次失效。实体 Lenovo 在隔离 Example 的两指按住过程中被撤权，下游 GTK 收到两次取消；旁观者再次操作，事件记录保持不变。[隔离串流运行证据](evidence/ubuntu-private-seat-integration-20261207.json)
- 实际安装后，原书签重新打开同一数字人大屏，Pad 自动获得唯一控制，默认开麦、本地静音。现场点按展开和关闭「入驻企业介绍」，Pad 和 HDMI 同步显示同一弹窗。编码端实际使用 H.264 NVENC。
- 正式 Pad 工具栏显示「直接操作」「原生多点触控」。生产 Web 旁观端协商到原生触控能力；Web 解码由 467 帧增至 1,658 帧，无本地发送轨道。退出 Web 后，Pad 仍是唯一控制者。管理页已用 playwright-cli 核对桌面及移动布局并保存截图。[两端部署与现场输入证据](evidence/ubuntu-lenovo-site-0.1.16.json)
- 独立同负载双订阅短测各采样约 12 秒，旧版和新版两个观看端均无解码掉帧。采样中相关进程的 RSS 加总约 692 → 768 MiB，共享页可能重复计数。这组数据只覆盖当次短测。

## 持续边界

- **Pad 语音问数。** 现场正式数据库与公开大屏的同一发布批次均确认，2026 年 12 月 2 日到访 **337 人次**。0.1.16 使用原音频设置，由独立扬声器经实体 Lenovo 麦克风提问。Pad 按住时目标开麦，松手后关闭。结合现场截图时间，业务侧查到同一会话连续四轮语音提交，四轮均未识别出“到访人次”，均回复“请说明要查询哪个已发布指标”，未产生指标查询结果。独立上行转写曾把“到访人次”识为“百分比”。四次 ASR 请求在相应时刻成功返回；原始音频未留存，不能逐条对齐业务提交文本与上行转写，也无法确定识别偏差发生在哪一环。12 月 7 日 17:03 正式语音轮次 `5c4bc4f7-fdc6-4a0e-a853-4569d2700dd0` 的转写保留了日期和「到访人次」，归档图表含 337。该轮播报只提示查看屏幕，未读出数值。新版在同批数据上已修正单值播报，仍待以实体 Pad 复核实际出声和打断。12 月 7 日 21 时原 Pad 长按、轻移、松开和旋转已在同一 HDMI 应用验证；无声长按两端均显示「正在听」。[本版声学结果](evidence/ubuntu-lenovo-site-0.1.16.json)
- **断电冷启动由现场负责人验证。** 登录自启动配置已核对。新网络环境中的两机冷启动、发现和自动恢复须以实际操作为准。
- 宿主机曾记录 NVMe 读超时。12 月 7 日晚只读 SMART 报告温度 42 °C、寿命已用 3%、主机写入 3.413 TB、介质及数据完整性错误计数为 0。内核在 12 月 6 日 17:56–17:57 报告读超时，随后有两处扇区读取失败。超时根因未定。现有证据也未覆盖本版本在现场连续运行 168 小时。[宿主机记录](evidence/ubuntu-host-nvme-timeout-20261206.json)

## 历史版本

0.1.15 的安装、数字人查询以及当时的专用音频与鼠标兼容模式记录保留在[上一版的现场证据](evidence/ubuntu-lenovo-site-0.1.15.json)。

独立 Example 的实体 Lenovo 声学验证使用 v0.1.13。另一次双端换网、重新发现并恢复 1080p 媒体的验证使用 Ubuntu 候选提交 `579e6d77`。这两项记录保留各自的版本和设备范围。[Example 声学实测](evidence/ubuntu-pad-v0.1.13-example-acoustics-20261206.json) · [换网与媒体恢复](evidence/ubuntu-lan-1080p-media-recovery-579e6d77-20261206.json)

其他设备及公开渠道的验收按对应版本查阅。[历史发布说明](../deploy/releases/) · [Windows 与 Android 0.1.13](../deploy/releases/0.1.13.md) · [按版本归档的现场证据](evidence/)。需要追溯旧排查过程时，使用 `git show 8a71a5fd:docs/release-status.md`。
